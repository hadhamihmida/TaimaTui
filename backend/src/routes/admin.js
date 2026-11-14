import express from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import { pool, findUserById, updateUser, createAuditLog } from '../db/mysql.js';
import { sendRequesterApprovedEmail } from '../services/mailer.js';

const router = express.Router();

router.use(authenticate, requireRole('admin'));

// -----------------------------------------------------------
// GET /api/v1/admin/users?status=PENDING_APPROVAL
// -----------------------------------------------------------
router.get('/users', async (req, res) => {
  const status = req.query.status || 'PENDING_APPROVAL';

  const [rows] = await pool.query(
    `SELECT u.id, u.email, u.full_name, u.role, u.status, u.phone, u.locale, u.created_at,
            GROUP_CONCAT(p.code) as project_codes
     FROM users u
     LEFT JOIN user_projects up ON u.id = up.user_id
     LEFT JOIN projects p ON up.project_id = p.id
     WHERE u.status = ?
     GROUP BY u.id
     ORDER BY u.created_at DESC`,
    [status]
  );

  const users = rows.map((u) => ({
    id: u.id,
    email: u.email,
    fullName: u.full_name,
    role: u.role.toLowerCase(),
    status: u.status,
    phone: u.phone,
    locale: u.locale,
    createdAt: u.created_at,
    projects: u.project_codes ? u.project_codes.split(',') : [],
  }));

  return res.json({ users });
});

// -----------------------------------------------------------
// POST /api/v1/admin/users/:id/approve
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

  await createAuditLog({
    action: 'REQUESTER_APPROVED',
    performedBy: req.user.id,
    newData: { approvedUserId: id, email: user.email },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  // Notification par e-mail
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
// POST /api/v1/admin/users/:id/reject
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

