import express from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import { pool, createAuditLog } from '../db/mysql.js';
import { maskIban } from '../utils/tokens.js';

const router = express.Router();

router.use(authenticate, requireRole('requester'));

const STEP_LABELS = {
  1: 'Invitation envoyée',
  2: 'Profil en cours',
  3: 'Documents déposés',
  4: 'Soumis',
  5: 'En revue Agent',
  6: 'Approbation Manager',
  7: 'Clôturé',
};

// -----------------------------------------------------------
// GET /api/v1/requester/dashboard (Métriques par statut et par projet)
// -----------------------------------------------------------
router.get('/dashboard', async (req, res) => {
  const userScope = req.user.projectScope || [];
  if (userScope.length === 0) {
    return res.json({
      byStatus: {},
      byProject: {},
      totalRequests: 0,
      totalInvitations: 0,
      requester: {
        id: req.user.id,
        fullName: req.user.full_name,
        email: req.user.email,
        projectScope: [],
      },
    });
  }

  // Obtenir les IDs des projets autorisés
  const [allowedProjects] = await pool.query(
    'SELECT id, code, name FROM projects WHERE id IN (?) OR code IN (?)',
    [userScope, userScope]
  );

  const projectIds = allowedProjects.map((p) => p.id);
  if (projectIds.length === 0) {
    return res.json({
      byStatus: {},
      byProject: {},
      totalRequests: 0,
      totalInvitations: 0,
      requester: {
        id: req.user.id,
        fullName: req.user.full_name,
        email: req.user.email,
        projectScope: userScope,
      },
    });
  }

  // 1. Compteurs par statut pour les dossiers des projets autorisés
  const [statusRows] = await pool.query(
    `SELECT status, COUNT(*) as count
     FROM vendorrequest
     WHERE project_id IN (?)
     GROUP BY status`,
    [projectIds]
  );

  const byStatus = {
    DRAFT: 0,
    PENDING: 0,
    UNDER_REVIEW: 0,
    MISSING_INFORMATION: 0,
    APPROVED: 0,
    REJECTED: 0,
  };
  for (const row of statusRows) {
    byStatus[row.status] = Number(row.count);
  }

  // 2. Compteurs par projet
  const [projectRows] = await pool.query(
    `SELECT p.name, p.code, COUNT(vr.id) as count
     FROM projects p
     LEFT JOIN vendorrequest vr ON p.id = vr.project_id
     WHERE p.id IN (?)
     GROUP BY p.id`,
    [projectIds]
  );

  const byProject = {};
  for (const row of projectRows) {
    byProject[row.code] = {
      name: row.name,
      count: Number(row.count),
    };
  }

  // 3. Total invitations actives
  const [invRows] = await pool.query(
    `SELECT COUNT(*) as count FROM vendor_invitations WHERE invited_by = ?`,
    [req.user.id]
  );

  const totalRequests = Object.values(byStatus).reduce((a, b) => a + b, 0);

  return res.json({
    byStatus,
    byProject,
    totalRequests,
    totalInvitations: Number(invRows[0]?.count || 0),
    requester: {
      id: req.user.id,
      fullName: req.user.full_name,
      email: req.user.email,
      projectScope: userScope,
    },
  });
});

// -----------------------------------------------------------
// GET /api/v1/requester/requests (Liste filtrable & paginée)
// -----------------------------------------------------------
router.get('/requests', async (req, res) => {
  const userScope = req.user.projectScope || [];
  if (userScope.length === 0) {
    return res.json({ requests: [], pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 } });
  }

  const [allowedProjects] = await pool.query(
    'SELECT id, code, name FROM projects WHERE id IN (?) OR code IN (?)',
    [userScope, userScope]
  );
  const projectIds = allowedProjects.map((p) => p.id);

  if (projectIds.length === 0) {
    return res.json({ requests: [], pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 } });
  }

  // Vérification de filtre projet
  const requestedProject = req.query.projectId;
  let targetProjectIds = projectIds;

  if (requestedProject) {
    const matchedProject = allowedProjects.find(
      (p) => p.id === requestedProject || p.code === requestedProject
    );
    if (!matchedProject) {
      await createAuditLog({
        action: 'OUT_OF_SCOPE_REQUESTS_ACCESS_ATTEMPT',
        performedBy: req.user.id,
        newData: { attemptedProjectId: requestedProject, userScope },
        ip: req.ip,
        userAgent: req.get('user-agent'),
      });
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Projet introuvable dans votre périmètre.' },
      });
    }
    targetProjectIds = [matchedProject.id];
  }

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 10));
  const offset = (page - 1) * pageSize;

  let whereSql = 'WHERE vr.project_id IN (?)';
  const params = [targetProjectIds];

  if (req.query.status) {
    whereSql += ' AND vr.status = ?';
    params.push(req.query.status);
  }

  if (req.query.q) {
    whereSql += ' AND (u.full_name LIKE ? OR u.email LIKE ? OR vp.company_name LIKE ?)';
    const search = `%${req.query.q.trim()}%`;
    params.push(search, search, search);
  }

  // Filtrage par Demandeur ayant invité (Pillar B : Moi / Tous / un collègue)
  if (req.query.invitedBy === 'me') {
    whereSql += ' AND vr.invited_by_user_id = ?';
    params.push(req.user.id);
  } else if (req.query.invitedBy && req.query.invitedBy !== 'all') {
    whereSql += ' AND vr.invited_by_user_id = ?';
    params.push(req.query.invitedBy);
  }

  // Comptage total
  const [countRows] = await pool.query(
    `SELECT COUNT(DISTINCT vr.id) as total
     FROM vendorrequest vr
     JOIN users u ON vr.vendor_user_id = u.id
     LEFT JOIN vendor_profiles vp ON vr.id = vp.vendor_request_id
     ${whereSql}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);

  // Tri
  let orderSql = 'ORDER BY vr.updated_at DESC, vr.created_at DESC';
  if (req.query.sort === 'createdAt:asc') orderSql = 'ORDER BY vr.created_at ASC';
  if (req.query.sort === 'createdAt:desc') orderSql = 'ORDER BY vr.created_at DESC';
  if (req.query.sort === 'status:asc') orderSql = 'ORDER BY vr.status ASC';
  if (req.query.sort === 'companyName:asc') orderSql = 'ORDER BY vp.company_name ASC';

  const [rows] = await pool.query(
    `SELECT vr.id, vr.project_id, p.name as project_name, p.code as project_code,
            vr.status, vr.current_step, vr.submitted_at, vr.created_at, vr.updated_at,
            vr.invited_by_user_id, inv_u.full_name as invited_by_name, inv_u.email as invited_by_email,
            u.id as vendor_user_id, u.full_name as vendor_name, u.email as vendor_email,
            vp.company_name, vp.vat_number, vp.country, vp.iban
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     JOIN users u ON vr.vendor_user_id = u.id
     LEFT JOIN users inv_u ON vr.invited_by_user_id = inv_u.id
     LEFT JOIN vendor_profiles vp ON vr.id = vp.vendor_request_id
     ${whereSql}
     ${orderSql}
     LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );

  const requests = rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    projectName: r.project_name,
    projectCode: r.project_code,
    status: r.status,
    currentStep: r.current_step,
    stepLabel: STEP_LABELS[r.current_step] || 'Étape inconnue',
    submittedAt: r.submitted_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    invitedBy: r.invited_by_user_id
      ? {
          id: r.invited_by_user_id,
          name: r.invited_by_name || 'Non spécifié',
          fullName: r.invited_by_name || 'Non spécifié',
          email: r.invited_by_email || '',
          isMe: r.invited_by_user_id === req.user.id,
        }
      : null,
    vendor: {
      id: r.vendor_user_id,
      fullName: r.vendor_name,
      email: r.vendor_email,
      companyName: r.company_name || 'Non renseigné',
      vatNumber: r.vat_number || 'Non renseigné',
      country: r.country || null,
      ibanMasked: maskIban(r.iban),
    },
  }));

  return res.json({
    requests,
    pagination: {
      page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    },
  });
});

// -----------------------------------------------------------
// GET /api/v1/requester/requests/:id (Détail en lecture seule)
// -----------------------------------------------------------
router.get('/requests/:id', async (req, res) => {
  const { id } = req.params;
  const userScope = req.user.projectScope || [];

  if (userScope.length === 0) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Dossier introuvable dans votre périmètre.' },
    });
  }

  const [allowedProjects] = await pool.query(
    'SELECT id, code FROM projects WHERE id IN (?) OR code IN (?)',
    [userScope, userScope]
  );
  const projectIds = allowedProjects.map((p) => p.id);

  const [rows] = await pool.query(
    `SELECT vr.*, p.name as project_name, p.code as project_code,
            inv_u.full_name as invited_by_name, inv_u.email as invited_by_email,
            u.full_name as vendor_name, u.email as vendor_email, u.phone as vendor_phone
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     JOIN users u ON vr.vendor_user_id = u.id
     LEFT JOIN users inv_u ON vr.invited_by_user_id = inv_u.id
     WHERE vr.id = ? LIMIT 1`,
    [id]
  );

  if (!rows[0]) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' },
    });
  }

  const request = rows[0];

  // Contrôle strict de périmètre
  if (!projectIds.includes(request.project_id)) {
    await createAuditLog({
      action: 'OUT_OF_SCOPE_REQUEST_DETAIL_ATTEMPT',
      performedBy: req.user.id,
      newData: { attemptedRequestId: id, requestProjectId: request.project_id, userScope },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Dossier introuvable dans votre périmètre.' },
    });
  }

  // Profil
  const [profiles] = await pool.query(
    'SELECT * FROM vendor_profiles WHERE vendor_request_id = ? LIMIT 1',
    [request.id]
  );
  const profile = profiles[0] || null;
  if (profile && profile.iban) {
    profile.iban_masked = maskIban(profile.iban);
  }

  // Documents
  const [documents] = await pool.query(
    'SELECT id, type, file_name, mime_type, size_bytes, version, is_current, uploaded_at FROM documents WHERE vendor_request_id = ? ORDER BY uploaded_at DESC',
    [request.id]
  );

  // Timeline
  const [timeline] = await pool.query(
    `SELECT al.id, al.action, al.old_data, al.new_data, al.timestamp, u.full_name as actor_name, u.role as actor_role
     FROM audit_logs al
     LEFT JOIN users u ON al.performed_by = u.id
     WHERE al.vendor_request_id = ?
     ORDER BY al.timestamp ASC`,
    [request.id]
  );

  return res.json({
    request: {
      id: request.id,
      projectId: request.project_id,
      projectName: request.project_name,
      projectCode: request.project_code,
      status: request.status,
      currentStep: request.current_step,
      stepLabel: STEP_LABELS[request.current_step] || 'Étape inconnue',
      reviewComment: request.review_comment,
      missingInfoComment: request.missing_info_comment,
      submittedAt: request.submitted_at,
      createdAt: request.created_at,
      updatedAt: request.updated_at,
      invitedBy: {
        id: request.invited_by_user_id,
        name: request.invited_by_name || 'Non spécifié',
        email: request.invited_by_email || '',
        isMe: request.invited_by_user_id === req.user.id,
      },
      vendor: {
        id: request.vendor_user_id,
        fullName: request.vendor_name,
        email: request.vendor_email,
        phone: request.vendor_phone,
      },
    },
    profile,
    documents,
    timeline,
  });
});

// -----------------------------------------------------------
// GET /api/v1/requester/colleagues (Liste des collègues du même projet)
// -----------------------------------------------------------
router.get('/colleagues', async (req, res) => {
  const userScope = req.user.projectScope || [];
  if (userScope.length === 0) return res.json({ colleagues: [] });

  const [allowedProjects] = await pool.query(
    'SELECT id FROM projects WHERE id IN (?) OR code IN (?)',
    [userScope, userScope]
  );
  const projectIds = allowedProjects.map((p) => p.id);
  if (projectIds.length === 0) return res.json({ colleagues: [] });

  const [colleagues] = await pool.query(
    `SELECT DISTINCT u.id, u.full_name, u.email
     FROM users u
     JOIN user_projects up ON u.id = up.user_id
     WHERE up.project_id IN (?) AND u.id != ? AND u.role = 'requester'
     ORDER BY u.full_name ASC`,
    [projectIds, req.user.id]
  );

  return res.json({ colleagues });
});

export default router;
