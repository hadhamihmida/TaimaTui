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

router.use(authenticate, requireRole('manager'));

// -----------------------------------------------------------
// GET /api/v1/manager/dashboard (KPI par projet & période calculés en SQL)
// -----------------------------------------------------------
router.get('/dashboard', async (req, res) => {
  const { projectId, from, to } = req.query;

  let whereClauses = ['1=1'];
  const params = [];

  if (projectId) {
    whereClauses.push('(vr.project_id = ? OR p.code = ?)');
    params.push(projectId, projectId);
  }

  if (from) {
    whereClauses.push('vr.created_at >= ?');
    params.push(from);
  }

  if (to) {
    whereClauses.push('vr.created_at <= ?');
    params.push(to);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  // 1. Volumes par statut
  const [statusCounts] = await pool.query(
    `SELECT vr.status, COUNT(*) as count
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     ${whereSql}
     GROUP BY vr.status`,
    params
  );

  const counts = {
    DRAFT: 0,
    PENDING: 0,
    UNDER_REVIEW: 0,
    MISSING_INFORMATION: 0,
    APPROVED: 0,
    REJECTED: 0,
  };
  for (const row of statusCounts) {
    counts[row.status] = Number(row.count);
  }

  const totalDossiers = Object.values(counts).reduce((a, b) => a + b, 0);
  const totalDecided = counts.APPROVED + counts.REJECTED;

  const approvalRate = totalDecided > 0 ? Number(((counts.APPROVED / totalDecided) * 100).toFixed(1)) : 0;
  const rejectionRate = totalDecided > 0 ? Number(((counts.REJECTED / totalDecided) * 100).toFixed(1)) : 0;

  // 2. Dossiers en attente > 2 jours (overdue)
  const [overdueRows] = await pool.query(
    `SELECT COUNT(*) as count
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     ${whereSql}
     AND vr.status IN ('PENDING', 'UNDER_REVIEW')
     AND (
       (vr.submitted_at IS NOT NULL AND vr.submitted_at < DATE_SUB(NOW(), INTERVAL 2 DAY))
       OR (vr.submitted_at IS NULL AND vr.created_at < DATE_SUB(NOW(), INTERVAL 2 DAY))
     )`,
    params
  );
  const overdueCount = Number(overdueRows[0]?.count || 0);

  // 3. Délai moyen de traitement (soumission -> décision finale) en heures
  const [timingRows] = await pool.query(
    `SELECT AVG(TIMESTAMPDIFF(HOUR, vr.submitted_at, vr.updated_at)) as avg_hours
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     ${whereSql}
     AND vr.status IN ('APPROVED', 'REJECTED')
     AND vr.submitted_at IS NOT NULL`,
    params
  );
  const avgProcessingHours = timingRows[0]?.avg_hours != null ? Number(Number(timingRows[0].avg_hours).toFixed(1)) : 0;

  // 4. Évolution hebdomadaire (4 dernières semaines)
  const [weeklyRows] = await pool.query(
    `SELECT
       YEARWEEK(vr.created_at, 1) as year_week,
       DATE_FORMAT(MIN(vr.created_at), '%d/%m') as week_label,
       COUNT(*) as total,
       SUM(CASE WHEN vr.status = 'APPROVED' THEN 1 ELSE 0 END) as approved,
       SUM(CASE WHEN vr.status = 'REJECTED' THEN 1 ELSE 0 END) as rejected
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     ${whereSql}
     GROUP BY year_week
     ORDER BY year_week DESC
     LIMIT 6`,
    params
  );

  // 5. Répartition par projet
  const [projectBreakdown] = await pool.query(
    `SELECT p.code, p.name,
            COUNT(vr.id) as total,
            SUM(CASE WHEN vr.status = 'APPROVED' THEN 1 ELSE 0 END) as approved,
            SUM(CASE WHEN vr.status = 'REJECTED' THEN 1 ELSE 0 END) as rejected,
            SUM(CASE WHEN vr.status IN ('PENDING', 'UNDER_REVIEW') THEN 1 ELSE 0 END) as in_progress
     FROM projects p
     LEFT JOIN vendorrequest vr ON p.id = vr.project_id
     GROUP BY p.id
     ORDER BY p.code ASC`
  );

  return res.json({
    kpis: {
      totalDossiers,
      inProgress: counts.PENDING + counts.UNDER_REVIEW,
      approved: counts.APPROVED,
      rejected: counts.REJECTED,
      missingInfo: counts.MISSING_INFORMATION,
      approvalRate,
      rejectionRate,
      overdueCount,
      avgProcessingHours,
    },
    weeklyEvolution: weeklyRows.reverse(),
    projectBreakdown,
  });
});

// -----------------------------------------------------------
// GET /api/v1/manager/requests (Dossiers à approuver, étape 6)
// -----------------------------------------------------------
router.get('/requests', async (req, res) => {
  const { stage = 6, risk, projectId, page = 1, pageSize = 10 } = req.query;

  let whereSql = ` WHERE 1=1`;
  const params = [];

  if (stage) {
    whereSql += ` AND vr.current_step = ?`;
    params.push(Number(stage));
  }

  if (projectId) {
    whereSql += ` AND (vr.project_id = ? OR p.code = ?)`;
    params.push(projectId, projectId);
  }

  const [countRows] = await pool.query(
    `SELECT COUNT(DISTINCT vr.id) as total
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     LEFT JOIN vendor_profiles vp ON vr.id = vp.vendor_request_id
     ${whereSql}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);

  const numPage = Math.max(1, parseInt(page, 10) || 1);
  const numPageSize = Math.max(1, Math.min(100, parseInt(pageSize, 10) || 10));
  const offset = (numPage - 1) * numPageSize;

  const [rows] = await pool.query(
    `SELECT vr.id, vr.status, vr.current_step, vr.submitted_at, vr.agent_verified_at, vr.version,
            vr.sap_sync_status, vr.sap_reference,
            p.id as project_id, p.code as project_code, p.name as project_name,
            vp.company_name, vp.legal_form, vp.vat_number, vp.iban, vp.country,
            agent.full_name as agent_name,
            inviter.id as inviter_id, inviter.full_name as inviter_name, inviter.email as inviter_email
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     LEFT JOIN vendor_profiles vp ON vr.id = vp.vendor_request_id
     LEFT JOIN users agent ON vr.agent_verified_by = agent.id
     LEFT JOIN users inviter ON vr.invited_by_user_id = inviter.id
     ${whereSql}
     ORDER BY vr.agent_verified_at DESC, vr.submitted_at DESC
     LIMIT ${numPageSize} OFFSET ${offset}`,
    params
  );

  const now = Date.now();
  const items = [];

  for (const row of rows) {
    const riskData = await computeRisk({ id: row.id }, row);
    if (risk && riskData.level !== risk) {
      continue;
    }

    const submittedTime = row.submitted_at ? new Date(row.submitted_at).getTime() : now;
    const ageDays = (now - submittedTime) / (1000 * 60 * 60 * 24);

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
      submittedAt: row.submitted_at,
      agentVerifiedAt: row.agent_verified_at,
      agentName: row.agent_name || null,
      invitedBy: row.inviter_id ? {
        id: row.inviter_id,
        fullName: row.inviter_name,
        email: row.inviter_email,
      } : null,
      ageDays: Number(ageDays.toFixed(1)),
      risk: {
        level: riskData.level,
        score: riskData.scorePercent,
      },
      sapSyncStatus: row.sap_sync_status,
      sapReference: row.sap_reference,
      version: row.version,
    });
  }

  // Tri par niveau de risque (HIGH d'abord) puis ancienneté
  const riskWeight = { HIGH: 3, MEDIUM: 2, LOW: 1 };
  items.sort((a, b) => {
    const diff = (riskWeight[b.risk.level] || 0) - (riskWeight[a.risk.level] || 0);
    if (diff !== 0) return diff;
    return (b.ageDays || 0) - (a.ageDays || 0);
  });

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
// GET /api/v1/manager/requests/:id (Fiche de décision 360°)
// -----------------------------------------------------------
router.get('/requests/:id', async (req, res) => {
  const { id } = req.params;

  const [rows] = await pool.query(
    `SELECT vr.*, p.code as project_code, p.name as project_name,
            agent.full_name as agent_name, agent.email as agent_email
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     LEFT JOIN users agent ON vr.agent_verified_by = agent.id
     WHERE vr.id = ?`,
    [id]
  );

  if (rows.length === 0) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' } });
  }

  const request = rows[0];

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

  // Demandeur / Interlocuteur TUI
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

  // Revues d'agent et manager
  const [reviews] = await pool.query(
    `SELECT rr.*, u.full_name as reviewer_name
     FROM request_reviews rr
     JOIN users u ON rr.reviewer_id = u.id
     WHERE rr.vendor_request_id = ?
     ORDER BY rr.created_at DESC`,
    [id]
  );

  // Exports ERP associés
  const [exports] = await pool.query(
    `SELECT * FROM erp_exports WHERE vendor_request_id = ? ORDER BY created_at DESC`,
    [id]
  );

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
      agentName: request.agent_name,
      managerDecisionBy: request.manager_decision_by,
      managerDecisionAt: request.manager_decision_at,
      decisionComment: request.decision_comment,
      sapSyncStatus: request.sap_sync_status,
      sapReference: request.sap_reference,
      sapSyncedAt: request.sap_synced_at,
      sapLastError: request.sap_last_error,
      version: request.version,
      submittedAt: request.submitted_at,
      createdAt: request.created_at,
      updatedAt: request.updated_at,
    },
    profile,
    documents: docRows,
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
    exports,
  });
});

// -----------------------------------------------------------
// GET /api/v1/manager/requests/:id/documents/:docId/file (Visionneuse)
// -----------------------------------------------------------
router.get('/requests/:id/documents/:docId/file', async (req, res) => {
  const { id, docId } = req.params;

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
// GET /api/v1/manager/requests/:id/audit (Diff view)
// -----------------------------------------------------------
router.get('/requests/:id/audit', async (req, res) => {
  const { id } = req.params;

  const [logs] = await pool.query(
    `SELECT al.id, al.action, al.old_data, al.new_data, al.timestamp,
            u.full_name as author_name, u.role as author_role
     FROM audit_logs al
     LEFT JOIN users u ON al.performed_by = u.id
     WHERE al.vendor_request_id = ?
     ORDER BY al.timestamp ASC`,
    [id]
  );

  return res.json({ logs });
});

// -----------------------------------------------------------
// POST /api/v1/manager/requests/:id/approve (M9-01 : Validation finale en 1 clic)
// -----------------------------------------------------------
router.post('/requests/:id/approve', async (req, res) => {
  const { id } = req.params;
  const { version, comment } = req.body;

  try {
    const result = await executeTransition({
      requestId: id,
      action: 'APPROVE',
      user: req.user,
      comment: comment || 'Validation finale approuvée par le Manager.',
      version,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.json({
      success: true,
      message: 'Dossier approuvé avec succès et transmis à l\'ERP.',
      result,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: { code: err.code || 'TRANSITION_ERROR', message: err.message },
    });
  }
});

// -----------------------------------------------------------
// POST /api/v1/manager/requests/:id/reject (M9-01 : Rejet avec motif)
// -----------------------------------------------------------
router.post('/requests/:id/reject', async (req, res) => {
  const { id } = req.params;
  const { version, comment } = req.body;

  try {
    const result = await executeTransition({
      requestId: id,
      action: 'REJECT',
      user: req.user,
      comment,
      version,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.json({
      success: true,
      message: 'Dossier rejeté.',
      result,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: { code: err.code || 'TRANSITION_ERROR', message: err.message },
    });
  }
});

// -----------------------------------------------------------
// POST /api/v1/manager/requests/:id/return (Renvoi à l'Agent avec motif)
// -----------------------------------------------------------
router.post('/requests/:id/return', async (req, res) => {
  const { id } = req.params;
  const { version, comment } = req.body;

  try {
    const result = await executeTransition({
      requestId: id,
      action: 'RETURN',
      user: req.user,
      comment,
      version,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.json({
      success: true,
      message: 'Dossier renvoyé à l\'Agent pour vérification complémentaire.',
      result,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: { code: err.code || 'TRANSITION_ERROR', message: err.message },
    });
  }
});

// -----------------------------------------------------------
// POST /api/v1/manager/requests/:id/erp-retry (Relance export ERP)
// -----------------------------------------------------------
router.post('/requests/:id/erp-retry', async (req, res) => {
  const { id } = req.params;
  const { version } = req.body;

  try {
    const result = await executeTransition({
      requestId: id,
      action: 'ERP_RETRY',
      user: req.user,
      version,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.json({
      success: true,
      message: 'Export ERP relancé avec succès.',
      result,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: { code: err.code || 'TRANSITION_ERROR', message: err.message },
    });
  }
});

// -----------------------------------------------------------
// GET /api/v1/manager/audit (Journal d'audit global filtrable)
// -----------------------------------------------------------
router.get('/audit', async (req, res) => {
  const { requestId, action, page = 1, pageSize = 25 } = req.query;

  let whereSql = ` WHERE 1=1`;
  const params = [];

  if (requestId) {
    whereSql += ` AND al.vendor_request_id = ?`;
    params.push(requestId);
  }
  if (action) {
    whereSql += ` AND al.action LIKE ?`;
    params.push(`%${action}%`);
  }

  const [countRows] = await pool.query(
    `SELECT COUNT(*) as total FROM audit_logs al ${whereSql}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);

  const numPage = Math.max(1, parseInt(page, 10) || 1);
  const numPageSize = Math.max(1, Math.min(100, parseInt(pageSize, 10) || 25));
  const offset = (numPage - 1) * numPageSize;

  const [logs] = await pool.query(
    `SELECT al.id, al.action, al.old_data, al.new_data, al.vendor_request_id, al.timestamp, al.ip,
            u.full_name as author_name, u.email as author_email, u.role as author_role
     FROM audit_logs al
     LEFT JOIN users u ON al.performed_by = u.id
     ${whereSql}
     ORDER BY al.timestamp DESC
     LIMIT ${numPageSize} OFFSET ${offset}`,
    params
  );

  return res.json({
    logs,
    pagination: {
      page: numPage,
      pageSize: numPageSize,
      total,
      totalPages: Math.ceil(total / numPageSize),
    },
  });
});

export default router;
