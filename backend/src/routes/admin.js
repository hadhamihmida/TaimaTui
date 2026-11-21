import express from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth.js';
import { pool, findUserById, updateUser, createAuditLog, revokeAllUserRefreshTokens } from '../db/mysql.js';
import { sendRequesterApprovedEmail } from '../services/mailer.js';
import { emitToUser } from '../realtime.js';

const router = express.Router();

router.use(authenticate, requireRole('admin'));

// -----------------------------------------------------------
// GET /api/v1/admin/projects (Liste des projets configurés)
// -----------------------------------------------------------
router.get('/projects', async (req, res) => {
  const [rows] = await pool.query('SELECT id, code, name, countries, is_active FROM projects ORDER BY code ASC');
  return res.json({ projects: rows });
});

// -----------------------------------------------------------
// GET /api/v1/admin/users (Tous les utilisateurs ou filtrés par statut/rôle)
// -----------------------------------------------------------
router.get('/users', async (req, res) => {
  const { status, role } = req.query;

  let sql = `
    SELECT u.id, u.email, u.full_name, u.role, u.status, u.phone, u.locale, u.created_at,
           u.must_change_password,
           GROUP_CONCAT(p.code) as project_codes,
           GROUP_CONCAT(p.id) as project_ids
    FROM users u
    LEFT JOIN user_projects up ON u.id = up.user_id
    LEFT JOIN projects p ON up.project_id = p.id
    WHERE 1=1
  `;
  const params = [];

  if (status) {
    sql += ` AND u.status = ?`;
    params.push(status);
  }
  if (role) {
    sql += ` AND LOWER(u.role) = ?`;
    params.push(String(role).toLowerCase());
  }

  sql += `
    GROUP BY u.id
    ORDER BY u.created_at DESC
  `;

  const [rows] = await pool.query(sql, params);

  const users = rows.map((u) => ({
    id: u.id,
    email: u.email,
    fullName: u.full_name,
    role: u.role.toLowerCase(),
    status: u.status,
    phone: u.phone,
    locale: u.locale,
    createdAt: u.created_at,
    mustChangePassword: Boolean(u.must_change_password),
    projects: u.project_codes ? u.project_codes.split(',') : [],
    projectIds: u.project_ids ? u.project_ids.split(',') : [],
  }));

  return res.json({ users });
});

// -----------------------------------------------------------
// POST /api/v1/admin/users (Création d'un compte interne Agent, Manager, Requester)
// -----------------------------------------------------------
const createUserSchema = z.object({
  fullName: z.string().min(2, 'Le nom complet est obligatoire.'),
  email: z.string().email('Adresse e-mail invalide.'),
  role: z.enum(['agent', 'manager', 'requester'], {
    errorMap: () => ({ message: 'Le rôle doit être agent, manager ou requester.' }),
  }),
  projects: z.array(z.string()).min(1, 'Au moins un projet doit être assigné.'),
  temporaryPassword: z.string().min(12, 'Le mot de passe provisoire doit comporter au moins 12 caractères.'),
});

router.post('/users', async (req, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Données utilisateur invalides.',
        fields: parsed.error.flatten().fieldErrors,
      },
    });
  }

  const { fullName, email, role, projects: projectIdentifiers, temporaryPassword } = parsed.data;
  const cleanEmail = email.trim().toLowerCase();

  const [existing] = await pool.query('SELECT id FROM users WHERE LOWER(email) = ?', [cleanEmail]);
  if (existing.length > 0) {
    return res.status(409).json({
      error: { code: 'USER_EXISTS', message: 'Un utilisateur avec cette adresse e-mail existe déjà.' },
    });
  }

  // Résoudre les projets (par code ou id)
  const [resolvedProjects] = await pool.query(
    'SELECT id, code FROM projects WHERE id IN (?) OR code IN (?)',
    [projectIdentifiers, projectIdentifiers]
  );

  if (resolvedProjects.length === 0) {
    return res.status(400).json({
      error: { code: 'INVALID_PROJECTS', message: 'Aucun des projets spécifiés n\'est valide.' },
    });
  }

  const userId = `usr_${crypto.randomUUID()}`;
  const passwordHash = await bcrypt.hash(temporaryPassword, 12);

  // Transaction de création
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    await conn.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status, locale, must_change_password, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'ACTIVE', 'fr', TRUE, ?, NOW())`,
      [userId, cleanEmail, passwordHash, role.toLowerCase(), fullName.trim(), req.user.id]
    );

    for (const proj of resolvedProjects) {
      await conn.query(
        `INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)`,
        [userId, proj.id]
      );
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  emitToUser(userId, 'auth:updated', {
    action: 'AUTH_UPDATED',
    projectIds: resolvedProjects.map((p) => p.code),
  });

  await createAuditLog({
    action: 'INTERNAL_USER_CREATED',
    performedBy: req.user.id,
    newData: {
      userId,
      email: cleanEmail,
      role,
      projects: resolvedProjects.map((p) => p.code),
    },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.status(201).json({
    success: true,
    message: `Compte ${role} créé avec succès.`,
    user: {
      id: userId,
      email: cleanEmail,
      fullName: fullName.trim(),
      role,
      status: 'ACTIVE',
      projects: resolvedProjects.map((p) => p.code),
      mustChangePassword: true,
    },
  });
});

// -----------------------------------------------------------
// PATCH /api/v1/admin/users/:id/role
// -----------------------------------------------------------
router.patch('/users/:id/role', async (req, res) => {
  const { id } = req.params;
  const { role } = req.body;

  const validRoles = ['agent', 'manager', 'requester', 'admin'];
  if (!role || !validRoles.includes(role.toLowerCase())) {
    return res.status(400).json({
      error: { code: 'INVALID_ROLE', message: 'Rôle non reconnu.' },
    });
  }

  const user = await findUserById(id);
  if (!user) {
    return res.status(404).json({
      error: { code: 'USER_NOT_FOUND', message: 'Utilisateur introuvable.' },
    });
  }

  await updateUser(id, { role: role.toLowerCase() });

  emitToUser(id, 'auth:updated', { action: 'AUTH_UPDATED', role: role.toLowerCase() });

  await createAuditLog({
    action: 'USER_ROLE_CHANGED',
    performedBy: req.user.id,
    oldData: { role: user.role },
    newData: { role: role.toLowerCase(), targetUserId: id },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.json({ success: true, message: `Rôle mis à jour : ${role.toLowerCase()}` });
});

// -----------------------------------------------------------
// PATCH /api/v1/admin/users/:id/status
// -----------------------------------------------------------
router.patch('/users/:id/status', async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  const validStatuses = ['ACTIVE', 'DISABLED', 'LOCKED', 'PENDING_APPROVAL'];
  if (!status || !validStatuses.includes(status)) {
    return res.status(400).json({
      error: { code: 'INVALID_STATUS', message: 'Statut utilisateur invalide.' },
    });
  }

  const user = await findUserById(id);
  if (!user) {
    return res.status(404).json({
      error: { code: 'USER_NOT_FOUND', message: 'Utilisateur introuvable.' },
    });
  }

  await updateUser(id, { status });

  if (status !== 'ACTIVE') {
    await revokeAllUserRefreshTokens(id);
    emitToUser(id, 'auth:revoked', { action: 'AUTH_REVOKED', reason: 'ACCOUNT_DEACTIVATED', status });
  } else {
    emitToUser(id, 'auth:updated', { action: 'AUTH_UPDATED', status });
  }

  await createAuditLog({
    action: 'USER_STATUS_CHANGED',
    performedBy: req.user.id,
    oldData: { status: user.status },
    newData: { status, targetUserId: id },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.json({ success: true, message: `Statut mis à jour : ${status}` });
});

// -----------------------------------------------------------
// PUT /api/v1/admin/users/:id/projects
// -----------------------------------------------------------
router.put('/users/:id/projects', async (req, res) => {
  const { id } = req.params;
  const { projects: projectIdentifiers } = req.body;

  if (!Array.isArray(projectIdentifiers)) {
    return res.status(400).json({
      error: { code: 'INVALID_INPUT', message: 'La liste des projets doit être un tableau.' },
    });
  }

  const user = await findUserById(id);
  if (!user) {
    return res.status(404).json({
      error: { code: 'USER_NOT_FOUND', message: 'Utilisateur introuvable.' },
    });
  }

  let resolvedProjects = [];
  if (projectIdentifiers.length > 0) {
    const [rows] = await pool.query(
      'SELECT id, code FROM projects WHERE id IN (?) OR code IN (?)',
      [projectIdentifiers, projectIdentifiers]
    );
    resolvedProjects = rows;
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM user_projects WHERE user_id = ?', [id]);
    for (const proj of resolvedProjects) {
      await conn.query('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [id, proj.id]);
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  emitToUser(id, 'auth:updated', {
    action: 'AUTH_UPDATED',
    projectIds: resolvedProjects.map((p) => p.code),
  });

  await createAuditLog({
    action: 'USER_PROJECTS_UPDATED',
    performedBy: req.user.id,
    newData: { targetUserId: id, projects: resolvedProjects.map((p) => p.code) },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.json({
    success: true,
    message: 'Projets rattachés mis à jour.',
    projects: resolvedProjects.map((p) => p.code),
  });
});

// -----------------------------------------------------------
// POST /api/v1/admin/users/:id/approve (Requester approbation)
// -----------------------------------------------------------
router.post('/users/:id/approve', async (req, res) => {
  const { id } = req.params;
  const user = await findUserById(id);

  if (!user) {
    return res.status(404).json({
      error: { code: 'USER_NOT_FOUND', message: 'Utilisateur introuvable.' },
    });
  }

  await updateUser(id, { status: 'ACTIVE' });

  emitToUser(id, 'auth:updated', { action: 'AUTH_UPDATED', status: 'ACTIVE' });

  await createAuditLog({
    action: 'REQUESTER_APPROVED',
    performedBy: req.user.id,
    newData: { approvedUserId: id, email: user.email },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  try {
    await sendRequesterApprovedEmail({
      to: user.email,
      fullName: user.full_name,
      locale: user.locale || 'fr',
    });
  } catch (err) {
    console.error('Erreur envoi notification email:', err.message);
  }

  return res.json({ success: true, message: 'Le compte a été activé avec succès.' });
});

// -----------------------------------------------------------
// POST /api/v1/admin/users/:id/reject (Requester rejet)
// -----------------------------------------------------------
router.post('/users/:id/reject', async (req, res) => {
  const { id } = req.params;
  const user = await findUserById(id);

  if (!user) {
    return res.status(404).json({
      error: { code: 'USER_NOT_FOUND', message: 'Utilisateur introuvable.' },
    });
  }

  await updateUser(id, { status: 'DISABLED' });

  await createAuditLog({
    action: 'REQUESTER_REJECTED',
    performedBy: req.user.id,
    newData: { rejectedUserId: id, email: user.email },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.json({ success: true, message: 'La demande a été rejetée.' });
});

export default router;
