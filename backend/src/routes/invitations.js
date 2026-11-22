import crypto from 'node:crypto';
import express from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import config from '../config.js';
import {
  pool,
  withTransaction,
  findUserByEmail,
  createAuditLog,
  getProjectByIdOrCode,
  saveRefreshToken,
} from '../db/mysql.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import {
  createAccessToken,
  createRefreshToken,
  generateInvitationToken,
  hashToken,
  getTokenDetails,
} from '../utils/tokens.js';
import { isStrongPassword } from '../utils/validators.js';
import { sendVendorInvitationEmail } from '../services/mailer.js';
import { emitToRooms } from '../realtime.js';

const router = express.Router();

const verifyRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { error: { code: 'TOO_MANY_REQUESTS', message: 'Trop de requêtes de vérification.' } },
});

const createInvitationSchema = z.object({
  email: z.string().email('Format d\'email invalide.'),
  projectId: z.string().min(1, 'Le projet est obligatoire.'),
  companyHint: z.string().optional(),
});

const acceptInvitationSchema = z.object({
  token: z.string().min(10, 'Jeton d\'invitation invalide.'),
  fullName: z.string().min(2, 'Le nom complet doit comporter au moins 2 caractères.'),
  password: z.string().min(12, 'Le mot de passe doit comporter au moins 12 caractères.'),
});

// -----------------------------------------------------------
// GET /api/v1/invitations/verify?token= (Public)
// -----------------------------------------------------------
router.get('/verify', verifyRateLimiter, async (req, res) => {
  const token = String(req.query.token || '').trim();
  if (!token) {
    return res.json({ valid: false, email: null, projectName: null, companyHint: null });
  }

  const tokenHash = hashToken(token);
  const [rows] = await pool.query(
    `SELECT vi.*, p.name as project_name, p.code as project_code
     FROM vendor_invitations vi
     JOIN projects p ON vi.project_id = p.id
     WHERE vi.token_hash = ? LIMIT 1`,
    [tokenHash]
  );

  if (!rows[0]) {
    return res.json({ valid: false, email: null, projectName: null, companyHint: null });
  }

  const invitation = rows[0];
  const isExpired = new Date(invitation.expires_at).getTime() < Date.now();
  if (invitation.status !== 'SENT' || isExpired) {
    return res.json({
      valid: false,
      status: invitation.status === 'SENT' && isExpired ? 'EXPIRED' : invitation.status,
      email: null,
      projectName: null,
      companyHint: null,
    });
  }

  return res.json({
    valid: true,
    email: invitation.email,
    projectName: invitation.project_name,
    companyHint: invitation.company_hint || '',
  });
});

// -----------------------------------------------------------
// POST /api/v1/invitations/accept (Public - Transaction atomique)
// -----------------------------------------------------------
router.post('/accept', async (req, res) => {
  const parsed = acceptInvitationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Données d\'acceptation invalides.',
        fields: parsed.error.flatten().fieldErrors,
      },
    });
  }

  const { token, fullName, password } = parsed.data;

  if (!isStrongPassword(password)) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Le mot de passe ne respecte pas les critères de sécurité.',
        fields: {
          password: 'Au moins 12 caractères avec majuscule, minuscule, chiffre et symbole.',
        },
      },
    });
  }

  const tokenHash = hashToken(token);

  try {
    const result = await withTransaction(async (conn) => {
      // 1. Verrouiller la ligne d'invitation pour éviter tout usage concurrent
      const [invitations] = await conn.query(
        `SELECT vi.*, p.name as project_name
         FROM vendor_invitations vi
         JOIN projects p ON vi.project_id = p.id
         WHERE vi.token_hash = ? FOR UPDATE`,
        [tokenHash]
      );

      if (!invitations[0]) {
        throw { statusCode: 400, code: 'INVITATION_INVALID', message: 'Lien d\'invitation invalide ou inconnu.' };
      }

      const inv = invitations[0];
      if (inv.status !== 'SENT' || new Date(inv.expires_at).getTime() < Date.now()) {
        throw {
          statusCode: 400,
          code: 'INVITATION_INVALID',
          message: 'Ce lien d\'invitation a expiré ou a déjà été utilisé. Veuillez contacter votre demandeur.',
        };
      }

      // 2. Vérifier si un compte existe déjà pour cet email
      const [existingUsers] = await conn.query('SELECT id FROM users WHERE LOWER(email) = ?', [inv.email.toLowerCase()]);
      if (existingUsers.length > 0) {
        throw { statusCode: 409, code: 'EMAIL_IN_USE', message: 'Un compte existe déjà avec cette adresse email.' };
      }

      // 3. Créer le compte utilisateur Vendor (statut ACTIVE immédiat)
      const userId = `usr_${crypto.randomUUID()}`;
      const passwordHash = await bcrypt.hash(password, 12);

      await conn.query(
        `INSERT INTO users (id, email, password_hash, role, full_name, status, locale, failed_attempts, created_at)
         VALUES (?, ?, ?, 'vendor', ?, 'ACTIVE', 'fr', 0, NOW())`,
        [userId, inv.email.toLowerCase(), passwordHash, fullName]
      );

      // Rattachement projet
      await conn.query(
        `INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)`,
        [userId, inv.project_id]
      );

      // 4. Marquer l'invitation comme USED
      await conn.query(
        `UPDATE vendor_invitations SET status = 'USED', used_at = NOW() WHERE id = ?`,
        [inv.id]
      );

      // 5. Créer la demande VendorRequest en DRAFT
      const requestId = `vreq_${crypto.randomUUID()}`;
      await conn.query(
        `INSERT INTO vendorrequest (
          id, project_id, invitation_id, vendor_user_id, invited_by_user_id, created_by,
          status, current_step, draft_data, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'DRAFT', 1, '{}', NOW())`,
        [requestId, inv.project_id, inv.id, userId, inv.invited_by, inv.invited_by]
      );

      // 6. Initialiser le profil fournisseur
      const profileId = `prof_${crypto.randomUUID()}`;
      const nameParts = fullName.trim().split(' ');
      const firstName = nameParts[0] || '';
      const lastName = nameParts.slice(1).join(' ') || '';

      await conn.query(
        `INSERT INTO vendor_profiles (
          id, vendor_request_id, company_name, contact_first_name, contact_last_name,
          contact_email, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, NOW())`,
        [profileId, requestId, inv.company_hint || null, firstName, lastName, inv.email.toLowerCase()]
      );

      // 7. Piste d'audit
      await createAuditLog(
        {
          action: 'INVITATION_ACCEPTED',
          performedBy: userId,
          vendorRequestId: requestId,
          newData: { userId, invitationId: inv.id, email: inv.email, projectId: inv.project_id },
          ip: req.ip,
          userAgent: req.get('user-agent'),
        },
        conn
      );

      return {
        user: {
          id: userId,
          email: inv.email.toLowerCase(),
          fullName,
          role: 'vendor',
          status: 'ACTIVE',
          locale: 'fr',
          projectScope: [inv.project_id],
        },
        request: {
          id: requestId,
          projectId: inv.project_id,
          projectName: inv.project_name,
          status: 'DRAFT',
          currentStep: 1,
        },
      };
    });

    // 8. Émettre les jetons de session
    const accessToken = createAccessToken(result.user);
    const refreshToken = createRefreshToken(result.user);
    const rtHash = hashToken(refreshToken);

    await saveRefreshToken({
      userId: result.user.id,
      tokenHash: rtHash,
      expiresAt: new Date(Date.now() + (config.jwt.refreshTtlDays || 7) * 24 * 60 * 60 * 1000),
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      secure: config.nodeEnv === 'production',
      sameSite: 'strict',
      maxAge: (config.jwt.refreshTtlDays || 7) * 24 * 60 * 60 * 1000,
    });

    const { exp, expiresIn } = getTokenDetails(accessToken);

    emitToRooms(
      [`project:${result.request.projectId}`, 'role:agent', 'role:manager', 'role:requester'],
      'invitation:accepted',
      {
        action: 'INVITATION_ACCEPTED',
        entityType: 'request',
        requestId: result.request.id,
        projectId: result.request.projectId,
      }
    );

    return res.status(201).json({
      accessToken,
      refreshToken,
      expiresIn,
      exp,
      user: result.user,
      request: result.request,
      message: 'Compte Fournisseur créé et initialisé avec succès.',
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        error: { code: err.code, message: err.message },
      });
    }
    console.error('Erreur acceptation invitation:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_SERVER_ERROR', message: 'Erreur lors de l\'acceptation de l\'invitation.' },
    });
  }
});

// -----------------------------------------------------------
// ROUTES PROTÉGÉES POUR LE DEMANDEUR
// -----------------------------------------------------------
router.use(authenticate, requireRole('requester'));

// -----------------------------------------------------------
// GET /api/v1/invitations (Mes invitations)
// -----------------------------------------------------------
router.get('/', async (req, res) => {
  const { projectId, status } = req.query;

  let sql = `
    SELECT vi.*, p.name as project_name, p.code as project_code
    FROM vendor_invitations vi
    JOIN projects p ON vi.project_id = p.id
    WHERE vi.invited_by = ?
  `;
  const params = [req.user.id];

  if (projectId) {
    sql += ' AND vi.project_id = ?';
    params.push(projectId);
  }

  if (status) {
    sql += ' AND vi.status = ?';
    params.push(status);
  }

  sql += ' ORDER BY vi.created_at DESC';
  const [rows] = await pool.query(sql, params);

  const invitations = rows.map((inv) => ({
    id: inv.id,
    email: inv.email,
    companyHint: inv.company_hint,
    projectId: inv.project_id,
    projectName: inv.project_name,
    projectCode: inv.project_code,
    status: inv.status,
    expiresAt: inv.expires_at,
    usedAt: inv.used_at,
    revokedAt: inv.revoked_at,
    createdAt: inv.created_at,
  }));

  return res.json({ invitations });
});

// -----------------------------------------------------------
// POST /api/v1/invitations (Créer une invitation)
// -----------------------------------------------------------
router.post('/', async (req, res) => {
  const parsed = createInvitationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Données d\'invitation invalides.',
        fields: parsed.error.flatten().fieldErrors,
      },
    });
  }

  const { email, projectId, companyHint } = parsed.data;

  // Vérifier que le projet existe et est dans le périmètre du demandeur
  const project = await getProjectByIdOrCode(projectId);
  if (!project) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Projet introuvable.' },
    });
  }

  const userCanAccessProject =
    (req.user.projectScope || []).includes(project.id) ||
    (req.user.projectScope || []).includes(project.code);

  if (!userCanAccessProject) {
    await createAuditLog({
      action: 'OUT_OF_SCOPE_INVITATION_ATTEMPT',
      performedBy: req.user.id,
      newData: { attemptedProjectId: projectId, userScope: req.user.projectScope },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Ce projet n\'est pas accessible dans votre périmètre.' },
    });
  }

  // Refuser si une invitation active existe déjà pour cet email et ce projet
  const [existingActive] = await pool.query(
    `SELECT id FROM vendor_invitations
     WHERE LOWER(email) = ? AND project_id = ? AND status = 'SENT' AND expires_at > NOW() LIMIT 1`,
    [email.toLowerCase(), project.id]
  );

  if (existingActive.length > 0) {
    return res.status(409).json({
      error: {
        code: 'INVITATION_EXISTS',
        message: 'Une invitation active est déjà en cours pour ce fournisseur sur ce projet.',
      },
    });
  }

  const rawToken = generateInvitationToken();
  const tokenHash = hashToken(rawToken);
  const invitationId = `inv_${crypto.randomUUID()}`;
  const expiresAt = new Date(Date.now() + (config.invitationTtlDays || 7) * 24 * 60 * 60 * 1000);

  await pool.query(
    `INSERT INTO vendor_invitations (id, token_hash, email, company_hint, project_id, invited_by, expires_at, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'SENT', NOW())`,
    [invitationId, tokenHash, email.toLowerCase(), companyHint || null, project.id, req.user.id, expiresAt]
  );

  const acceptUrl = `${config.appUrl}/onboarding/accept?token=${rawToken}`;

  // Envoi de l'email
  try {
    await sendVendorInvitationEmail({
      to: email,
      inviterName: req.user.full_name,
      projectName: project.name,
      acceptUrl,
      locale: req.user.locale || 'fr',
    });
  } catch (err) {
    console.error('Erreur envoi email invitation:', err.message);
  }

  await createAuditLog({
    action: 'INVITATION_SENT',
    performedBy: req.user.id,
    newData: { invitationId, email, projectId: project.id, expiresAt },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  emitToRooms([`project:${project.id}`, 'role:agent', 'role:manager'], 'invitation:new', {
    action: 'INVITATION_NEW',
    entityType: 'invitation',
    invitationId,
    projectId: project.id,
  });

  return res.status(201).json({
    invitation: {
      id: invitationId,
      email: email.toLowerCase(),
      companyHint: companyHint || '',
      projectId: project.id,
      projectName: project.name,
      status: 'SENT',
      expiresAt,
      token: rawToken,
      acceptUrl,
    },
    message: 'Invitation envoyée au fournisseur avec succès.',
  });
});

// -----------------------------------------------------------
// POST /api/v1/invitations/:id/resend (Renvoyer)
// -----------------------------------------------------------
router.post('/:id/resend', async (req, res) => {
  const { id } = req.params;

  const [invRows] = await pool.query(
    `SELECT vi.*, p.name as project_name
     FROM vendor_invitations vi
     JOIN projects p ON vi.project_id = p.id
     WHERE vi.id = ? AND vi.invited_by = ?`,
    [id, req.user.id]
  );

  if (!invRows[0]) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Invitation introuvable.' },
    });
  }

  const inv = invRows[0];
  if (inv.status === 'USED') {
    return res.status(400).json({
      error: { code: 'INVITATION_ALREADY_USED', message: 'Cette invitation a déjà été acceptée.' },
    });
  }

  const rawToken = generateInvitationToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + (config.invitationTtlDays || 7) * 24 * 60 * 60 * 1000);

  await pool.query(
    `UPDATE vendor_invitations
     SET token_hash = ?, expires_at = ?, status = 'SENT', revoked_at = NULL
     WHERE id = ?`,
    [tokenHash, expiresAt, id]
  );

  const acceptUrl = `${config.appUrl}/onboarding/accept?token=${rawToken}`;

  try {
    await sendVendorInvitationEmail({
      to: inv.email,
      inviterName: req.user.full_name,
      projectName: inv.project_name,
      acceptUrl,
      locale: req.user.locale || 'fr',
    });
  } catch (err) {
    console.error('Erreur relance invitation email:', err.message);
  }

  await createAuditLog({
    action: 'INVITATION_RESENT',
    performedBy: req.user.id,
    newData: { invitationId: id, email: inv.email },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.json({
    message: 'Invitation renvoyée avec succès.',
    token: rawToken,
    acceptUrl,
  });
});

// -----------------------------------------------------------
// POST /api/v1/invitations/:id/revoke (Révoquer)
// -----------------------------------------------------------
router.post('/:id/revoke', async (req, res) => {
  const { id } = req.params;

  const [invRows] = await pool.query(
    'SELECT * FROM vendor_invitations WHERE id = ? AND invited_by = ?',
    [id, req.user.id]
  );

  if (!invRows[0]) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Invitation introuvable.' },
    });
  }

  const inv = invRows[0];
  if (inv.status === 'USED') {
    return res.status(400).json({
      error: { code: 'INVITATION_ALREADY_USED', message: 'Impossible de révoquer une invitation déjà acceptée.' },
    });
  }

  await pool.query(
    `UPDATE vendor_invitations SET status = 'REVOKED', revoked_at = NOW() WHERE id = ?`,
    [id]
  );

  await createAuditLog({
    action: 'INVITATION_REVOKED',
    performedBy: req.user.id,
    newData: { invitationId: id, email: inv.email },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.json({ success: true, message: 'Invitation révoquée avec succès.' });
});

export default router;
