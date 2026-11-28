import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth.js';
import { pool, createAuditLog } from '../db/mysql.js';
import config from '../config.js';
import { executeTransition } from '../services/workflow.js';
import { computeChecklist } from '../services/checklist.js';
import { computeRisk } from '../services/riskScoring.js';
import { evaluateConsistency } from '../services/docAnalysis.js';

const router = express.Router();

router.use(authenticate, requireRole('agent'));

/**
 * Vérifie que la demande appartient au périmètre de l'Agent.
 * En cas de non-concordance : 404 (non-divulgation) + audit log.
 */
async function checkAgentScope(req, res, requestId) {
  const userScope = req.user.projectScope || [];

  const [rows] = await pool.query(
    `SELECT vr.*, p.code as project_code, p.name as project_name
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     WHERE vr.id = ?`,
    [requestId]
  );

  if (rows.length === 0) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' } });
    return null;
  }

  const request = rows[0];

  if (!userScope.includes(request.project_code) && !userScope.includes(request.project_id)) {
    await createAuditLog({
      action: 'UNAUTHORIZED_PROJECT_SCOPE_ACCESS',
      performedBy: req.user.id,
      vendorRequestId: requestId,
      newData: { userScope, targetProject: request.project_code, path: req.originalUrl },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' } });
    return null;
  }

  return request;
}

// -----------------------------------------------------------
// GET /api/v1/agent/dashboard (Compteurs par statut / étape)
// -----------------------------------------------------------
router.get('/dashboard', async (req, res) => {
  const userScope = req.user.projectScope || [];
  if (userScope.length === 0) {
    return res.json({
      toProcessCount: 0,
      underReviewCount: 0,
      missingInfoCount: 0,
      verifiedL1Count: 0,
    });
  }

  const [projects] = await pool.query(
    'SELECT id FROM projects WHERE id IN (?) OR code IN (?)',
    [userScope, userScope]
  );
  const projectIds = projects.map((p) => p.id);
  if (projectIds.length === 0) {
    return res.json({
      toProcessCount: 0,
      underReviewCount: 0,
      missingInfoCount: 0,
      verifiedL1Count: 0,
    });
  }

  // À traiter : PENDING (étape 4)
  const [toProcess] = await pool.query(
    `SELECT COUNT(*) as count FROM vendorrequest WHERE project_id IN (?) AND status = 'PENDING'`,
    [projectIds]
  );

  // En cours : UNDER_REVIEW (étape 5)
  const [underReview] = await pool.query(
    `SELECT COUNT(*) as count FROM vendorrequest WHERE project_id IN (?) AND status = 'UNDER_REVIEW' AND current_step = 5`,
    [projectIds]
  );

  // Complément demandé : MISSING_INFORMATION
  const [missingInfo] = await pool.query(
    `SELECT COUNT(*) as count FROM vendorrequest WHERE project_id IN (?) AND status = 'MISSING_INFORMATION'`,
    [projectIds]
  );

  // Validés niveau 1 : UNDER_REVIEW (étape 6)
  const [verifiedL1] = await pool.query(
    `SELECT COUNT(*) as count FROM vendorrequest WHERE project_id IN (?) AND status = 'UNDER_REVIEW' AND current_step = 6`,
    [projectIds]
  );

  return res.json({
    toProcessCount: Number(toProcess[0]?.count || 0),
    underReviewCount: Number(underReview[0]?.count || 0),
    missingInfoCount: Number(missingInfo[0]?.count || 0),
    verifiedL1Count: Number(verifiedL1[0]?.count || 0),
  });
});

// -----------------------------------------------------------
// GET /api/v1/agent/queue (M4-01 : File paginée, triée, filtrée)
// -----------------------------------------------------------
router.get('/queue', async (req, res) => {
  const userScope = req.user.projectScope || [];
  if (userScope.length === 0) {
    return res.json({ items: [], pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 } });
  }

  const [allowedProjects] = await pool.query(
    'SELECT id, code, name FROM projects WHERE id IN (?) OR code IN (?)',
    [userScope, userScope]
  );
  const projectIds = allowedProjects.map((p) => p.id);
  if (projectIds.length === 0) {
    return res.json({ items: [], pagination: { page: 1, pageSize: 10, total: 0, totalPages: 0 } });
  }

  const {
    projectId,
    status,
    risk,
    q,
    sort = 'submitted_at:asc',
    page = 1,
    pageSize = 10,
  } = req.query;

  let targetProjectIds = projectIds;
  if (projectId) {
    const matched = allowedProjects.find((p) => p.id === projectId || p.code === projectId);
    if (!matched) {
      return res.status(404).json({ error: { code: 'PROJECT_NOT_FOUND', message: 'Projet hors périmètre.' } });
    }
    targetProjectIds = [matched.id];
  }

  let whereSql = ` WHERE vr.project_id IN (?)`;
  const params = [targetProjectIds];

  if (status) {
    if (status === 'VERIFIED_L1') {
      whereSql += ` AND vr.status = 'UNDER_REVIEW' AND vr.current_step = 6`;
    } else if (status === 'UNDER_REVIEW') {
      whereSql += ` AND vr.status = 'UNDER_REVIEW' AND vr.current_step = 5`;
    } else {
      whereSql += ` AND vr.status = ?`;
      params.push(status);
    }
  }

  if (q && String(q).trim().length > 0) {
    const queryTerm = `%${String(q).trim()}%`;
    whereSql += ` AND (vp.company_name LIKE ? OR vp.vat_number LIKE ? OR vp.iban LIKE ? OR u.email LIKE ?)`;
    params.push(queryTerm, queryTerm, queryTerm, queryTerm);
  }

  // Tri
  let orderClause = ' ORDER BY vr.submitted_at ASC';
  if (sort === 'submitted_at:desc') {
    orderClause = ' ORDER BY vr.submitted_at DESC';
  } else if (sort === 'company_name:asc') {
    orderClause = ' ORDER BY vp.company_name ASC';
  } else if (sort === 'company_name:desc') {
    orderClause = ' ORDER BY vp.company_name DESC';
  }

  // Comptage total
  const [countRows] = await pool.query(
    `SELECT COUNT(DISTINCT vr.id) as total
     FROM vendorrequest vr
     LEFT JOIN vendor_profiles vp ON vr.id = vp.vendor_request_id
     LEFT JOIN users u ON vr.vendor_user_id = u.id
     ${whereSql}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);

  const numPage = Math.max(1, parseInt(page, 10) || 1);
  const numPageSize = Math.max(1, Math.min(100, parseInt(pageSize, 10) || 10));
  const offset = (numPage - 1) * numPageSize;

  const [rows] = await pool.query(
    `SELECT vr.id, vr.status, vr.current_step, vr.submitted_at, vr.created_at, vr.version,
            vr.assigned_agent_id, vr.agent_verified_by, vr.agent_verified_at,
            p.id as project_id, p.code as project_code, p.name as project_name,
            vp.company_name, vp.legal_form, vp.vat_number, vp.iban, vp.country,
            u.email as vendor_email,
            agent.full_name as assigned_agent_name,
            inviter.id as inviter_id, inviter.full_name as inviter_name, inviter.email as inviter_email
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     LEFT JOIN vendor_profiles vp ON vr.id = vp.vendor_request_id
     JOIN users u ON vr.vendor_user_id = u.id
     LEFT JOIN users agent ON vr.assigned_agent_id = agent.id
     LEFT JOIN users inviter ON vr.invited_by_user_id = inviter.id
     ${whereSql}
     ${orderClause}
     LIMIT ${numPageSize} OFFSET ${offset}`,
    params
  );

  // Enrichir chaque ligne avec le calcul de risque et l'ancienneté
  const now = Date.now();
  const items = [];

  for (const row of rows) {
    const submittedTime = row.submitted_at ? new Date(row.submitted_at).getTime() : new Date(row.created_at).getTime();
    const ageDays = (now - submittedTime) / (1000 * 60 * 60 * 24);
    const isOverdue = ageDays > 2; // Alerte ambre au-delà de 2 jours

    // Calcul rapide de risque
    const riskData = await computeRisk({ id: row.id }, row);

    if (risk && riskData.level !== risk) {
      continue;
    }

    items.push({
      id: row.id,
      companyName: row.company_name || 'En cours de saisie',
      legalForm: row.legal_form,
      vatNumber: row.vat_number,
      iban: row.iban,
      project: {
        id: row.project_id,
        code: row.project_code,
        name: row.project_name,
      },
      status: row.status,
      currentStep: row.current_step,
      submittedAt: row.submitted_at || row.created_at,
      ageDays: Number(ageDays.toFixed(1)),
      isOverdue,
      risk: {
        level: riskData.level,
        score: riskData.scorePercent,
      },
      assignedAgent: row.assigned_agent_name || null,
      invitedBy: row.inviter_id ? {
        id: row.inviter_id,
        fullName: row.inviter_name,
        email: row.inviter_email,
      } : null,
      version: row.version,
    });
  }

  return res.json({
    items,
    pagination: {
      page: numPage,
      pageSize: numPageSize,
      total,
      totalPages: Math.ceil(total / numPageSize),
    },
  });
});

// -----------------------------------------------------------
// GET /api/v1/agent/requests/:id (M4-02 : Fiche complète dossier)
// -----------------------------------------------------------
router.get('/requests/:id', async (req, res) => {
  const { id } = req.params;
  const request = await checkAgentScope(req, res, id);
  if (!request) return;

  // Profil
  const [profileRows] = await pool.query(
    'SELECT * FROM vendor_profiles WHERE vendor_request_id = ?',
    [id]
  );
  const profile = profileRows[0] || null;

  // Documents
  const [docRows] = await pool.query(
    `SELECT id, type, file_name, mime_type, size_bytes, version, is_current, uploaded_at
     FROM documents
     WHERE vendor_request_id = ? AND is_current = TRUE
     ORDER BY type ASC`,
    [id]
  );

  // Demandeur initial / Interlocuteur TUI
  let requester = null;
  if (request.invited_by_user_id || request.created_by) {
    const inviterId = request.invited_by_user_id || request.created_by;
    const [reqUsers] = await pool.query(
      'SELECT id, full_name, email FROM users WHERE id = ?',
      [inviterId]
    );
    requester = reqUsers[0] || null;
  }

  // Analyse de cohérence documentaire (Pillar D)
  const consistency = evaluateConsistency(profile, docRows);

  // Checklist
  const checklist = await computeChecklist(request, profile, docRows);

  // Doublons & Risque
  const risk = await computeRisk(request, profile, docRows);

  // Historique des revues
  const [reviews] = await pool.query(
    `SELECT rr.*, u.full_name as reviewer_name
     FROM request_reviews rr
     JOIN users u ON rr.reviewer_id = u.id
     WHERE rr.vendor_request_id = ?
     ORDER BY rr.created_at DESC`,
    [id]
  );

  // Commentaires & Justifications
  const [comments] = await pool.query(
    `SELECT c.id, c.vendor_request_id, c.author_id, c.author_role, c.content,
            c.visibility, c.parent_id, c.document_id, c.created_at,
            u.full_name as author_name, u.email as author_email
     FROM request_comments c
     JOIN users u ON c.author_id = u.id
     WHERE c.vendor_request_id = ?
     ORDER BY c.created_at ASC`,
    [id]
  );

  const enrichedDocs = docRows.map((doc) => {
    const docComments = comments.filter((c) => c.document_id === doc.id);
    return {
      ...doc,
      comments: docComments,
      justificationComment: docComments.find((c) => c.visibility === 'EXTERNAL')?.content || null,
    };
  });

  return res.json({
    request: {
      id: request.id,
      projectId: request.project_id,
      projectCode: request.project_code,
      projectName: request.project_name,
      status: request.status,
      currentStep: request.current_step,
      assignedAgentId: request.assigned_agent_id,
      agentVerifiedBy: request.agent_verified_by,
      agentVerifiedAt: request.agent_verified_at,
      decisionComment: request.decision_comment,
      missingInfoComment: request.missing_info_comment,
      version: request.version,
      submittedAt: request.submitted_at,
      createdAt: request.created_at,
      updatedAt: request.updated_at,
    },
    profile,
    documents: enrichedDocs,
    comments,
    requester,
    invitedBy: requester ? {
      id: requester.id,
      fullName: requester.full_name,
      email: requester.email,
    } : null,
    consistency,
    checklist,
    risk,
    duplicates: risk.duplicates || [],
    reviews,
  });
});

// -----------------------------------------------------------
// GET /api/v1/agent/requests/:id/documents/:docId/file (Visionneuse PDF / Image)
// -----------------------------------------------------------
router.get('/requests/:id/documents/:docId/file', async (req, res) => {
  const { id, docId } = req.params;
  const request = await checkAgentScope(req, res, id);
  if (!request) return;

  const [docRows] = await pool.query(
    'SELECT * FROM documents WHERE id = ? AND vendor_request_id = ?',
    [docId, id]
  );

  if (docRows.length === 0) {
    return res.status(404).json({ error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' } });
  }

  const doc = docRows[0];
  const filePath = path.join(config.upload.dir, doc.stored_name);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: { code: 'FILE_NOT_FOUND', message: 'Fichier physique absent du stockage.' } });
  }

  res.setHeader('Content-Type', doc.mime_type);
  res.setHeader('Content-Disposition', `inline; filename="${doc.file_name}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const stream = fs.createReadStream(filePath);
  stream.pipe(res);
});

// -----------------------------------------------------------
// POST /api/v1/agent/requests/:id/take (Prise en charge)
// -----------------------------------------------------------
router.post('/requests/:id/take', async (req, res) => {
  const { id } = req.params;
  const request = await checkAgentScope(req, res, id);
  if (!request) return;

  const { version } = req.body;

  try {
    const result = await executeTransition({
      requestId: id,
      action: 'TAKE',
      user: req.user,
      version: version !== undefined ? version : request.version,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.json({
      success: true,
      message: 'Dossier pris en charge avec succès.',
      result,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: { code: err.code || 'TRANSITION_ERROR', message: err.message },
    });
  }
});

// -----------------------------------------------------------
// POST /api/v1/agent/requests/:id/status (M4-03 : Actions de décision)
// -----------------------------------------------------------
const statusActionSchema = z.object({
  action: z.enum(['APPROVE_L1', 'REJECT', 'REQUEST_INFO']),
  comment: z.string().optional().nullable(),
  version: z.number().int().optional(),
});

router.post('/requests/:id/status', async (req, res) => {
  const { id } = req.params;
  const request = await checkAgentScope(req, res, id);
  if (!request) return;

  const parsed = statusActionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Action ou données invalides.',
        fields: parsed.error.flatten().fieldErrors,
      },
    });
  }

  const { action, comment, version } = parsed.data;

  try {
    const result = await executeTransition({
      requestId: id,
      action,
      user: req.user,
      comment,
      version: version !== undefined ? version : request.version,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.json({
      success: true,
      message: action === 'APPROVE_L1'
        ? 'Dossier validé au niveau 1 et transmis au Manager.'
        : action === 'REQUEST_INFO'
          ? 'Complément d\'information demandé au Fournisseur.'
          : 'Dossier refusé.',
      result,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: { code: err.code || 'TRANSITION_ERROR', message: err.message },
    });
  }
});

// -----------------------------------------------------------
// GET /api/v1/agent/requests/:id/history (Chronologie)
// -----------------------------------------------------------
router.get('/requests/:id/history', async (req, res) => {
  const { id } = req.params;
  const request = await checkAgentScope(req, res, id);
  if (!request) return;

  const [reviews] = await pool.query(
    `SELECT rr.id, rr.decision, rr.comment, rr.created_at, u.full_name as author_name, rr.role
     FROM request_reviews rr
     JOIN users u ON rr.reviewer_id = u.id
     WHERE rr.vendor_request_id = ?
     ORDER BY rr.created_at ASC`,
    [id]
  );

  const [logs] = await pool.query(
    `SELECT al.id, al.action, al.old_data, al.new_data, al.timestamp, u.full_name as author_name, u.role
     FROM audit_logs al
     LEFT JOIN users u ON al.performed_by = u.id
     WHERE al.vendor_request_id = ?
     ORDER BY al.timestamp ASC`,
    [id]
  );

  return res.json({ reviews, logs });
});

export default router;
