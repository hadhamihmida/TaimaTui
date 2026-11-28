import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { authenticate, requireRole } from '../middleware/auth.js';
import { pool, createAuditLog } from '../db/mysql.js';
import config from '../config.js';
import { executeTransition } from '../services/workflow.js';
import { computeChecklist, getMissingProfileFields } from '../services/checklist.js';
import { computeRisk } from '../services/riskScoring.js';
import { evaluateConsistency } from '../services/docAnalysis.js';
import { maskIban } from '../utils/tokens.js';
import {
  emitToRooms,
  emitToManagers,
  setViewer,
  removeViewer,
  getActiveViewers,
} from '../realtime.js';

const router = express.Router();

router.use(authenticate, requireRole('manager'));

// -----------------------------------------------------------
// 1. LISTE D'APPROBATION : GET /api/v1/manager/requests
// -----------------------------------------------------------
router.get('/requests', async (req, res) => {
  const {
    stage,
    status,
    project,
    projectId,
    risk,
    riskLevel,
    invitedBy,
    requesterId,
    agent,
    agentId,
    agentVerifiedBy,
    q,
    search,
    sortBy = 'date',
    sort,
    sortOrder = 'DESC',
    order,
    page = 1,
    limit,
    pageSize,
  } = req.query;

  let whereClauses = ['1=1'];
  const params = [];

  // Filtre statut / étape
  if (status && status !== 'all' && status !== 'TOUS') {
    whereClauses.push('vr.status = ?');
    params.push(status);
  } else if (stage) {
    whereClauses.push('vr.current_step = ?');
    params.push(Number(stage));
  }

  // Filtre projet (WESTERN, NORDIC, TGBST ou tous)
  const targetProject = project || projectId;
  if (targetProject && targetProject !== 'all' && targetProject !== 'TOUS') {
    whereClauses.push('(vr.project_id = ? OR p.code = ?)');
    params.push(targetProject, targetProject);
  }

  // Filtre demandeur invitant
  const targetInviter = invitedBy || requesterId;
  if (targetInviter) {
    whereClauses.push('(vr.invited_by_user_id = ? OR vr.created_by = ? OR inviter.full_name LIKE ? OR inviter.email LIKE ?)');
    params.push(targetInviter, targetInviter, `%${targetInviter}%`, `%${targetInviter}%`);
  }

  // Filtre agent vérificateur
  const targetAgent = agent || agentId || agentVerifiedBy;
  if (targetAgent) {
    whereClauses.push('(vr.agent_verified_by = ? OR vr.assigned_agent_id = ? OR agent.full_name LIKE ? OR agent.email LIKE ?)');
    params.push(targetAgent, targetAgent, `%${targetAgent}%`, `%${targetAgent}%`);
  }

  // Recherche texte (raison sociale, e-mail)
  const textQuery = q || search;
  if (textQuery && String(textQuery).trim()) {
    const term = `%${String(textQuery).trim()}%`;
    whereClauses.push('(vp.company_name LIKE ? OR vp.contact_email LIKE ? OR u_vnd.email LIKE ? OR inviter.email LIKE ?)');
    params.push(term, term, term, term);
  }

  const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

  const [countRows] = await pool.query(
    `SELECT COUNT(DISTINCT vr.id) as total
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     LEFT JOIN vendor_profiles vp ON vr.id = vp.vendor_request_id
     LEFT JOIN users agent ON vr.agent_verified_by = agent.id
     LEFT JOIN users inviter ON vr.invited_by_user_id = inviter.id
     LEFT JOIN users u_vnd ON vr.vendor_user_id = u_vnd.id
     ${whereSql}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);

  const numPage = Math.max(1, parseInt(page, 10) || 1);
  const effectivePageSize = Math.max(1, Math.min(100, parseInt(limit || pageSize, 10) || 10));
  const offset = (numPage - 1) * effectivePageSize;

  const [rows] = await pool.query(
    `SELECT vr.id, vr.status, vr.current_step, vr.submitted_at, vr.agent_verified_at, vr.version,
            vr.sap_sync_status, vr.sap_reference, vr.created_at, vr.updated_at,
            p.id as project_id, p.code as project_code, p.name as project_name,
            vp.company_name, vp.legal_form, vp.vat_number, vp.registration_number,
            vp.address_line, vp.postal_code, vp.city, vp.country,
            vp.iban, vp.swift_bic, vp.account_holder, vp.bank_name,
            vp.contact_first_name, vp.contact_last_name, vp.contact_email, vp.contact_phone,
            agent.id as agent_id, agent.full_name as agent_name, agent.email as agent_email,
            inviter.id as inviter_id, inviter.full_name as inviter_name, inviter.email as inviter_email,
            u_vnd.email as vendor_email
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     LEFT JOIN vendor_profiles vp ON vr.id = vp.vendor_request_id
     LEFT JOIN users agent ON vr.agent_verified_by = agent.id
     LEFT JOIN users inviter ON vr.invited_by_user_id = inviter.id
     LEFT JOIN users u_vnd ON vr.vendor_user_id = u_vnd.id
     ${whereSql}
     ORDER BY vr.agent_verified_at DESC, vr.submitted_at DESC
     LIMIT ${effectivePageSize} OFFSET ${offset}`,
    params
  );

  const now = Date.now();
  const items = [];

  for (const row of rows) {
    // Documents pour checklist et risque
    const [docRows] = await pool.query(
      `SELECT id, type, file_name, mime_type, size_bytes, version, is_current, format_status, content_status, content_details, extracted_data
       FROM documents
       WHERE vendor_request_id = ? AND is_current = TRUE`,
      [row.id]
    );

    const profileData = {
      company_name: row.company_name,
      legal_form: row.legal_form,
      vat_number: row.vat_number,
      registration_number: row.registration_number,
      address_line: row.address_line,
      postal_code: row.postal_code,
      city: row.city,
      country: row.country,
      iban: row.iban,
      swift_bic: row.swift_bic,
      account_holder: row.account_holder,
      bank_name: row.bank_name,
      contact_first_name: row.contact_first_name,
      contact_last_name: row.contact_last_name,
      contact_email: row.contact_email,
      contact_phone: row.contact_phone,
    };

    const riskData = await computeRisk({ id: row.id }, profileData, docRows);
    const targetRisk = risk || riskLevel;
    if (targetRisk && riskData.level !== targetRisk) {
      continue;
    }

    const checklistItems = await computeChecklist({ id: row.id }, profileData, docRows);
    const anomaliesCount = checklistItems.filter((c) => c.status === 'WARNING' || c.status === 'ERROR').length;

    const missingFields = getMissingProfileFields(profileData);
    const completenessPercent = Math.round(((7 - missingFields.length) / 7) * 100);

    const submittedTime = row.submitted_at ? new Date(row.submitted_at).getTime() : (row.created_at ? new Date(row.created_at).getTime() : now);
    const ageDays = (now - submittedTime) / (1000 * 60 * 60 * 24);

    items.push({
      id: row.id,
      vendor: row.company_name || 'En cours de saisie',
      companyName: row.company_name || 'En cours de saisie',
      legalForm: row.legal_form,
      vatNumber: row.vat_number,
      iban: row.iban ? maskIban(row.iban) : null,
      project: {
        id: row.project_id,
        code: row.project_code,
        name: row.project_name,
      },
      status: row.status,
      currentStep: row.current_step,
      submittedAt: row.submitted_at,
      agentVerifiedAt: row.agent_verified_at,
      agentVerifiedBy: row.agent_id ? {
        id: row.agent_id,
        fullName: row.agent_name,
        email: row.agent_email,
      } : null,
      agent: row.agent_id ? {
        id: row.agent_id,
        fullName: row.agent_name,
        email: row.agent_email,
      } : null,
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
        calculatedBy: riskData.calculatedBy,
      },
      anomaliesCount,
      completeness: {
        percentage: completenessPercent,
        missingFields,
      },
      completenessPercent,
      sapSyncStatus: row.sap_sync_status,
      sapReference: row.sap_reference,
      version: row.version,
    });
  }

  // Tri demandé (date, risque, ancienneté)
  const effectiveSort = sort || sortBy;
  const isAsc = (order || sortOrder).toUpperCase() === 'ASC';

  items.sort((a, b) => {
    if (effectiveSort === 'risk') {
      const riskWeight = { HIGH: 3, MEDIUM: 2, LOW: 1 };
      const diff = (riskWeight[b.risk.level] || 0) - (riskWeight[a.risk.level] || 0);
      if (diff !== 0) return isAsc ? -diff : diff;
      return isAsc ? (a.risk.score || 0) - (b.risk.score || 0) : (b.risk.score || 0) - (a.risk.score || 0);
    }
    if (effectiveSort === 'age' || effectiveSort === 'anciennete' || effectiveSort === 'ancienneté') {
      return isAsc ? (a.ageDays || 0) - (b.ageDays || 0) : (b.ageDays || 0) - (a.ageDays || 0);
    }
    // Tri par date par défaut
    const timeA = a.submittedAt ? new Date(a.submittedAt).getTime() : 0;
    const timeB = b.submittedAt ? new Date(b.submittedAt).getTime() : 0;
    return isAsc ? timeA - timeB : timeB - timeA;
  });

  return res.json({
    items,
    pagination: {
      page: numPage,
      pageSize: effectivePageSize,
      total,
      totalPages: Math.ceil(total / effectivePageSize),
    },
  });
});

// -----------------------------------------------------------
// 2. TABLEAU DE BORD : GET /api/v1/manager/kpis & GET /dashboard
// -----------------------------------------------------------
async function computeManagerKpis(project, days = 30) {
  const numDays = Math.max(1, parseInt(days, 10) || 30);
  let whereClauses = ['1=1'];
  const params = [];

  if (project && project !== 'all' && project !== 'TOUS') {
    whereClauses.push('(vr.project_id = ? OR p.code = ?)');
    params.push(project, project);
  }

  const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

  // 1. En attente d'approbation (étape 6)
  const [pendingRows] = await pool.query(
    `SELECT COUNT(*) as count
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     ${whereSql} AND vr.current_step = 6 AND vr.status = 'UNDER_REVIEW'`,
    params
  );
  const pendingApproval = Number(pendingRows[0]?.count || 0);

  // 2. Volumes par statut
  const [statusCounts] = await pool.query(
    `SELECT vr.status, COUNT(*) as count
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     ${whereSql}
     GROUP BY vr.status`,
    params
  );
  const counts = { DRAFT: 0, PENDING: 0, UNDER_REVIEW: 0, MISSING_INFORMATION: 0, APPROVED: 0, REJECTED: 0 };
  for (const row of statusCounts) {
    counts[row.status] = Number(row.count);
  }
  const totalDossiers = Object.values(counts).reduce((a, b) => a + b, 0);
  const totalDecided = counts.APPROVED + counts.REJECTED;
  const approvalRate = totalDecided > 0 ? Number(((counts.APPROVED / totalDecided) * 100).toFixed(1)) : 0;
  const rejectionRate = totalDecided > 0 ? Number(((counts.REJECTED / totalDecided) * 100).toFixed(1)) : 0;

  // 3. Délai moyen de traitement (soumission -> décision finale)
  const [timingRows] = await pool.query(
    `SELECT AVG(TIMESTAMPDIFF(HOUR, vr.submitted_at, vr.updated_at)) as avg_hours,
            AVG(TIMESTAMPDIFF(DAY, vr.submitted_at, vr.updated_at)) as avg_days
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     ${whereSql}
     AND vr.status IN ('APPROVED', 'REJECTED')
     AND vr.submitted_at IS NOT NULL`,
    params
  );
  const avgProcessingHours = timingRows[0]?.avg_hours != null ? Number(Number(timingRows[0].avg_hours).toFixed(1)) : 0;
  const avgProcessingDays = timingRows[0]?.avg_days != null ? Number(Number(timingRows[0].avg_days).toFixed(1)) : 0;

  // 4. Dossiers à risque élevé (calculé sur dossiers en cours)
  const [inProgressRows] = await pool.query(
    `SELECT vr.id, vp.*
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     LEFT JOIN vendor_profiles vp ON vr.id = vp.vendor_request_id
     ${whereSql}
     AND vr.status IN ('PENDING', 'UNDER_REVIEW')`,
    params
  );
  let highRiskCount = 0;
  for (const row of inProgressRows) {
    const r = await computeRisk({ id: row.id }, row, []);
    if (r.level === 'HIGH') {
      highRiskCount++;
    }
  }

  // 5. Évolution quotidienne sur la période
  const [dailyRows] = await pool.query(
    `SELECT
       DATE(vr.created_at) as date,
       COUNT(*) as submitted,
       SUM(CASE WHEN vr.status = 'APPROVED' THEN 1 ELSE 0 END) as approved,
       SUM(CASE WHEN vr.status = 'REJECTED' THEN 1 ELSE 0 END) as rejected
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     ${whereSql}
     AND vr.created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
     GROUP BY DATE(vr.created_at)
     ORDER BY date ASC`,
    [...params, numDays]
  );
  const dailyTrend = dailyRows.map((r) => ({
    date: r.date instanceof Date ? r.date.toISOString().slice(0, 10) : String(r.date).slice(0, 10),
    submitted: Number(r.submitted || 0),
    approved: Number(r.approved || 0),
    rejected: Number(r.rejected || 0),
  }));

  // 6. Répartition par projet
  const [projectBreakdown] = await pool.query(
    `SELECT p.id, p.code, p.name,
            COUNT(vr.id) as total,
            SUM(CASE WHEN vr.current_step = 6 AND vr.status = 'UNDER_REVIEW' THEN 1 ELSE 0 END) as pendingApproval,
            SUM(CASE WHEN vr.status = 'APPROVED' THEN 1 ELSE 0 END) as approved,
            SUM(CASE WHEN vr.status = 'REJECTED' THEN 1 ELSE 0 END) as rejected,
            SUM(CASE WHEN vr.status IN ('PENDING', 'UNDER_REVIEW') THEN 1 ELSE 0 END) as inProgress
     FROM projects p
     LEFT JOIN vendorrequest vr ON p.id = vr.project_id
     GROUP BY p.id, p.code, p.name
     ORDER BY p.code ASC`
  );

  return {
    kpis: {
      totalDossiers,
      pendingApproval,
      inProgress: counts.PENDING + counts.UNDER_REVIEW,
      approved: counts.APPROVED,
      rejected: counts.REJECTED,
      missingInfo: counts.MISSING_INFORMATION,
      approvalRate,
      rejectionRate,
      avgProcessingHours,
      avgProcessingDays,
      highRiskCount,
      overdueCount: 0,
    },
    dailyTrend,
    projectBreakdown: projectBreakdown.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      total: Number(p.total || 0),
      pendingApproval: Number(p.pendingApproval || 0),
      approved: Number(p.approved || 0),
      rejected: Number(p.rejected || 0),
      inProgress: Number(p.inProgress || 0),
    })),
  };
}

router.get('/kpis', async (req, res) => {
  const { project, projectId, days = 30 } = req.query;
  const result = await computeManagerKpis(project || projectId, days);
  return res.json(result);
});

router.get('/dashboard', async (req, res) => {
  const { projectId, from, to } = req.query;
  const result = await computeManagerKpis(projectId, 30);
  return res.json({
    kpis: result.kpis,
    weeklyEvolution: result.dailyTrend,
    projectBreakdown: result.projectBreakdown,
  });
});

// -----------------------------------------------------------
// 3. FICHE 360° : GET /api/v1/manager/requests/:id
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
  const rawProfile = profileRows[0] || null;

  // Masquage strict de l'IBAN dans le profil
  const profile = rawProfile
    ? {
        ...rawProfile,
        iban: rawProfile.iban ? maskIban(rawProfile.iban) : null,
        maskedIban: rawProfile.iban ? maskIban(rawProfile.iban) : null,
      }
    : null;

  // Documents
  const [docRows] = await pool.query(
    `SELECT id, type, file_name, mime_type, size_bytes, version, is_current,
            format_status, content_status, content_details, extracted_data, uploaded_at
     FROM documents
     WHERE vendor_request_id = ? AND is_current = TRUE
     ORDER BY type ASC`,
    [id]
  );

  const safeDocs = docRows.map((doc) => {
    let safeExtracted = doc.extracted_data;
    if (typeof safeExtracted === 'string') {
      try {
        safeExtracted = JSON.parse(safeExtracted);
      } catch (_) {}
    }
    if (safeExtracted?.iban) {
      safeExtracted.iban = maskIban(safeExtracted.iban);
    }
    return {
      ...doc,
      extracted_data: safeExtracted,
    };
  });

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
  const consistency = evaluateConsistency(rawProfile, docRows);

  // Checklist
  const checklist = await computeChecklist(request, rawProfile, docRows);

  // Doublons & Risque avec masquage systématique des IBANs
  const risk = await computeRisk(request, rawProfile, docRows);
  const safeDuplicates = (risk.duplicates || []).map((d) => {
    if (d.field === 'IBAN' || (d.matchValue && /^[A-Z]{2}\d{2}/i.test(d.matchValue))) {
      return {
        ...d,
        matchValue: maskIban(d.matchValue),
      };
    }
    return d;
  });

  const safeFactors = (risk.factors || []).map((f) => {
    if (typeof f === 'string' && rawProfile?.iban && f.includes(rawProfile.iban)) {
      return f.replace(rawProfile.iban, maskIban(rawProfile.iban));
    }
    return f;
  });

  const safeRisk = {
    ...risk,
    factors: safeFactors,
    duplicates: safeDuplicates,
  };

  // Avis de l'Agent (dernière revue de l'agent)
  const [agentReviews] = await pool.query(
    `SELECT rr.*, u.full_name as reviewer_name, u.email as reviewer_email
     FROM request_reviews rr
     JOIN users u ON rr.reviewer_id = u.id
     WHERE rr.vendor_request_id = ? AND rr.role = 'agent'
     ORDER BY rr.created_at DESC
     LIMIT 1`,
    [id]
  );
  const agentReview = agentReviews[0] || null;

  // Commentaires
  const [comments] = await pool.query(
    `SELECT rc.*, u.full_name as author_name, u.role as author_role
     FROM request_comments rc
     JOIN users u ON rc.author_id = u.id
     WHERE rc.vendor_request_id = ?
     ORDER BY rc.created_at ASC`,
    [id]
  );

  // Différences avant/après sur IBAN et titulaire
  let ibanDifferences = {
    hasDifference: false,
    details: 'Aucune modification bancaire suspecte détectée.',
    previousIban: null,
    currentIban: profile?.iban || null,
    previousHolder: null,
    currentHolder: rawProfile?.account_holder || null,
  };

  if (rawProfile?.vat_number || rawProfile?.registration_number) {
    const [existingVendors] = await pool.query(
      `SELECT id, vendor_name, iban
       FROM vendor
       WHERE (vat_number IS NOT NULL AND vat_number = ?)
          OR (registration_number IS NOT NULL AND registration_number = ?)
       LIMIT 1`,
      [rawProfile.vat_number || '', rawProfile.registration_number || '']
    );

    if (existingVendors.length > 0 && existingVendors[0].iban) {
      const cleanExisting = String(existingVendors[0].iban).replace(/\s+/g, '').toUpperCase();
      const cleanCurrent = String(rawProfile.iban || '').replace(/\s+/g, '').toUpperCase();
      if (cleanExisting && cleanCurrent && cleanExisting !== cleanCurrent) {
        ibanDifferences = {
          hasDifference: true,
          details: `Modification d'IBAN détectée par rapport au compte '${existingVendors[0].vendor_name}'.`,
          previousIban: maskIban(existingVendors[0].iban),
          currentIban: maskIban(rawProfile.iban),
          previousHolder: null,
          currentHolder: rawProfile.account_holder || null,
        };
      }
    }
  }

  // Historique d'audit résumé avec masquage systématique des IBANs
  const [auditLogs] = await pool.query(
    `SELECT al.id, al.action, al.old_data, al.new_data, al.timestamp, al.ip,
            u.full_name as author_name, u.role as author_role
     FROM audit_logs al
     LEFT JOIN users u ON al.performed_by = u.id
     WHERE al.vendor_request_id = ?
     ORDER BY al.timestamp ASC`,
    [id]
  );
  const auditSummary = auditLogs.map((l) => {
    let safeOld = l.old_data;
    let safeNew = l.new_data;
    if (typeof safeOld === 'string') {
      try { safeOld = JSON.parse(safeOld); } catch (_) {}
    }
    if (typeof safeNew === 'string') {
      try { safeNew = JSON.parse(safeNew); } catch (_) {}
    }
    if (safeOld?.iban) safeOld.iban = maskIban(safeOld.iban);
    if (safeNew?.iban) safeNew.iban = maskIban(safeNew.iban);
    return {
      id: l.id,
      action: l.action,
      timestamp: l.timestamp,
      author: l.author_name ? `${l.author_name} (${l.author_role})` : 'Système',
      oldData: safeOld,
      newData: safeNew,
    };
  });

  // Complétude et champs manquants
  const missingFields = getMissingProfileFields(rawProfile);
  const completeness = {
    percentage: Math.round(((7 - missingFields.length) / 7) * 100),
    missingFields,
    isComplete: missingFields.length === 0,
  };

  // Revues globales
  const [reviews] = await pool.query(
    `SELECT rr.*, u.full_name as reviewer_name
     FROM request_reviews rr
     JOIN users u ON rr.reviewer_id = u.id
     WHERE rr.vendor_request_id = ?
     ORDER BY rr.created_at DESC`,
    [id]
  );

  // Exports ERP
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
    documents: safeDocs,
    requester,
    invitedBy: requester ? {
      id: requester.id,
      fullName: requester.full_name,
      email: requester.email,
    } : null,
    consistency,
    checklist,
    risk: safeRisk,
    duplicates: safeDuplicates,
    ibanDifferences,
    agentReview,
    comments,
    auditSummary,
    completeness,
    activeViewers: getActiveViewers(id),
    reviews,
    exports,
  });
});

// -----------------------------------------------------------
// 4. DÉCISIONS
// -----------------------------------------------------------

// POST /api/v1/manager/requests/:id/approve (Approuver)
router.post('/requests/:id/approve', async (req, res) => {
  const { id } = req.params;
  const {
    version,
    comment,
    confirmIncomplete,
    approveIncomplete,
    approveWithIncompleteData,
    incompleteReason,
    reason,
  } = req.body;

  try {
    // A. Récupération et vérification de la demande
    const [requestRows] = await pool.query('SELECT * FROM vendorrequest WHERE id = ?', [id]);
    if (requestRows.length === 0) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' } });
    }
    const currentRequest = requestRows[0];

    // B. Séparation des tâches : un Manager ne peut pas approuver un dossier qu'il a créé ou vérifié
    const isAgentVerifier = currentRequest.agent_verified_by && currentRequest.agent_verified_by === req.user.id;
    const isCreator = (currentRequest.created_by && currentRequest.created_by === req.user.id) ||
                      (currentRequest.invited_by_user_id && currentRequest.invited_by_user_id === req.user.id);
    if (isAgentVerifier || isCreator) {
      return res.status(409).json({
        error: {
          code: 'DUTY_SEPARATION_VIOLATION',
          message: "Séparation des tâches : un Manager ne peut pas approuver un dossier qu'il a créé ou vérifié.",
        },
      });
    }

    // C. Verrou optimiste (version)
    if (version !== undefined && version !== null) {
      if (Number(currentRequest.version) !== Number(version)) {
        return res.status(409).json({
          error: {
            code: 'DOSSIER_MODIFIED',
            message: 'Ce dossier a été modifié par un autre utilisateur entre-temps. Veuillez recharger la page.',
            currentVersion: currentRequest.version,
          },
        });
      }
    }

    // D. Contrôle de complétude du profil
    const [profileRows] = await pool.query(
      'SELECT * FROM vendor_profiles WHERE vendor_request_id = ?',
      [id]
    );
    const profile = profileRows[0] || null;
    const missingFields = getMissingProfileFields(profile);

    const hasIncompleteConfirmation = Boolean(
      confirmIncomplete || approveIncomplete || approveWithIncompleteData
    );
    const providedMotif = (incompleteReason || reason || comment || '').trim();

    if (missingFields.length > 0) {
      if (!hasIncompleteConfirmation) {
        return res.status(400).json({
          error: {
            code: 'PROFILE_INCOMPLETE',
            message: 'Le profil comporte des champs obligatoires manquants. Veuillez confirmer explicitement « Approuver avec données incomplètes ».',
            missingFields,
          },
        });
      }

      if (!providedMotif || providedMotif.length < 5) {
        return res.status(400).json({
          error: {
            code: 'INCOMPLETE_REASON_REQUIRED',
            message: 'Un motif explicite est obligatoire pour approuver un profil avec des données incomplètes.',
            missingFields,
          },
        });
      }
    }

    const effectiveComment = missingFields.length > 0 && providedMotif
      ? `[Approbation données incomplètes: ${missingFields.join(', ')}] ${providedMotif}`
      : (comment || 'Validation finale approuvée par le Manager.');

    const result = await executeTransition({
      requestId: id,
      action: 'APPROVE',
      user: req.user,
      comment: effectiveComment,
      version,
      ip: req.ip,
      userAgent: req.get('user-agent'),
      extraAuditData: missingFields.length > 0 ? {
        approvedWithIncompleteData: true,
        missingFields,
        incompleteReason: providedMotif,
      } : null,
    });

    // Écriture de la décision dans audit_logs
    if (missingFields.length > 0) {
      await createAuditLog({
        action: 'MANAGER_APPROVE_INCOMPLETE_PROFILE',
        performedBy: req.user.id,
        vendorRequestId: id,
        oldData: { missingFields },
        newData: {
          approvedWithIncompleteData: true,
          missingFields,
          reason: providedMotif,
          comment: effectiveComment,
        },
        ip: req.ip,
        userAgent: req.get('user-agent'),
      });
    }

    emitToManagers('manager:queue_updated', {
      action: 'APPROVED',
      requestId: id,
      currentStep: 7,
      status: 'APPROVED',
      timestamp: new Date().toISOString(),
    });
    emitToManagers('manager:kpis_updated', {
      action: 'REFRESH_KPIS',
      requestId: id,
      timestamp: new Date().toISOString(),
    });

    return res.json({
      success: true,
      message: 'Dossier approuvé avec succès et transmis à l\'ERP.',
      result,
      incompleteDataApproved: missingFields.length > 0,
      missingFields,
    });
  } catch (err) {
    if (err.code === 'CONFLICT' || err.code === 'DOSSIER_MODIFIED') {
      return res.status(409).json({
        error: {
          code: 'DOSSIER_MODIFIED',
          message: err.message || 'Ce dossier a été modifié par un autre utilisateur.',
          currentVersion: err.currentVersion,
        },
      });
    }
    return res.status(err.statusCode || 500).json({
      error: { code: err.code || 'TRANSITION_ERROR', message: err.message },
    });
  }
});

// POST /api/v1/manager/requests/:id/reject (Rejeter avec motif obligatoire)
router.post('/requests/:id/reject', async (req, res) => {
  const { id } = req.params;
  const { version, comment, reason } = req.body;
  const motif = (reason || comment || '').trim();

  try {
    // Verrou optimiste
    const [rows] = await pool.query('SELECT version FROM vendorrequest WHERE id = ?', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' } });
    }
    if (version !== undefined && version !== null && Number(rows[0].version) !== Number(version)) {
      return res.status(409).json({
        error: {
          code: 'DOSSIER_MODIFIED',
          message: 'Ce dossier a été modifié par un autre utilisateur.',
          currentVersion: rows[0].version,
        },
      });
    }

    // Motif obligatoire (400 REJECTION_REASON_REQUIRED)
    if (!motif || motif.length < 5) {
      return res.status(400).json({
        error: {
          code: 'REJECTION_REASON_REQUIRED',
          message: 'Le motif de rejet est obligatoire (au moins 5 caractères).',
        },
      });
    }

    const result = await executeTransition({
      requestId: id,
      action: 'REJECT',
      user: req.user,
      comment: motif,
      version,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    emitToManagers('manager:queue_updated', {
      action: 'REJECTED',
      requestId: id,
      currentStep: 7,
      status: 'REJECTED',
      timestamp: new Date().toISOString(),
    });
    emitToManagers('manager:kpis_updated', {
      action: 'REFRESH_KPIS',
      requestId: id,
      timestamp: new Date().toISOString(),
    });

    return res.json({
      success: true,
      message: 'Dossier rejeté.',
      result,
    });
  } catch (err) {
    if (err.code === 'CONFLICT' || err.code === 'DOSSIER_MODIFIED') {
      return res.status(409).json({
        error: {
          code: 'DOSSIER_MODIFIED',
          message: err.message || 'Ce dossier a été modifié par un autre utilisateur.',
          currentVersion: err.currentVersion,
        },
      });
    }
    return res.status(err.statusCode || 500).json({
      error: { code: err.code || 'TRANSITION_ERROR', message: err.message },
    });
  }
});

// POST /api/v1/manager/requests/:id/request-info (Demander des informations, statut MISSING_INFORMATION)
router.post('/requests/:id/request-info', async (req, res) => {
  const { id } = req.params;
  const { version, comment, reason } = req.body;
  const motif = (comment || reason || '').trim();

  try {
    const [rows] = await pool.query('SELECT version FROM vendorrequest WHERE id = ?', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' } });
    }
    if (version !== undefined && version !== null && Number(rows[0].version) !== Number(version)) {
      return res.status(409).json({
        error: {
          code: 'DOSSIER_MODIFIED',
          message: 'Ce dossier a été modifié par un autre utilisateur.',
          currentVersion: rows[0].version,
        },
      });
    }

    if (!motif || motif.length < 5) {
      return res.status(400).json({
        error: {
          code: 'COMMENT_REQUIRED',
          message: 'Le commentaire est obligatoire pour demander des informations complémentaires.',
        },
      });
    }

    const result = await executeTransition({
      requestId: id,
      action: 'REQUEST_INFO',
      user: req.user,
      comment: motif,
      version,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    emitToManagers('manager:queue_updated', {
      action: 'REQUEST_INFO',
      requestId: id,
      currentStep: 3,
      status: 'MISSING_INFORMATION',
      timestamp: new Date().toISOString(),
    });
    emitToManagers('manager:kpis_updated', {
      action: 'REFRESH_KPIS',
      requestId: id,
      timestamp: new Date().toISOString(),
    });

    return res.json({
      success: true,
      message: 'Demande de complément transmise au fournisseur.',
      result,
    });
  } catch (err) {
    if (err.code === 'CONFLICT' || err.code === 'DOSSIER_MODIFIED') {
      return res.status(409).json({
        error: {
          code: 'DOSSIER_MODIFIED',
          message: err.message || 'Ce dossier a été modifié par un autre utilisateur.',
          currentVersion: err.currentVersion,
        },
      });
    }
    return res.status(err.statusCode || 500).json({
      error: { code: err.code || 'TRANSITION_ERROR', message: err.message },
    });
  }
});

// POST /api/v1/manager/requests/:id/return (Renvoi à l'Agent)
router.post('/requests/:id/return', async (req, res) => {
  const { id } = req.params;
  const { version, comment } = req.body;

  try {
    const [rows] = await pool.query('SELECT version FROM vendorrequest WHERE id = ?', [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' } });
    }
    if (version !== undefined && version !== null && Number(rows[0].version) !== Number(version)) {
      return res.status(409).json({
        error: {
          code: 'DOSSIER_MODIFIED',
          message: 'Ce dossier a été modifié par un autre utilisateur.',
          currentVersion: rows[0].version,
        },
      });
    }

    const result = await executeTransition({
      requestId: id,
      action: 'RETURN',
      user: req.user,
      comment,
      version,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    emitToManagers('manager:queue_updated', {
      action: 'RETURNED',
      requestId: id,
      currentStep: 5,
      status: 'UNDER_REVIEW',
      timestamp: new Date().toISOString(),
    });

    return res.json({
      success: true,
      message: 'Dossier renvoyé à l\'Agent pour vérification complémentaire.',
      result,
    });
  } catch (err) {
    if (err.code === 'CONFLICT' || err.code === 'DOSSIER_MODIFIED') {
      return res.status(409).json({
        error: {
          code: 'DOSSIER_MODIFIED',
          message: err.message || 'Ce dossier a été modifié par un autre utilisateur.',
          currentVersion: err.currentVersion,
        },
      });
    }
    return res.status(err.statusCode || 500).json({
      error: { code: err.code || 'TRANSITION_ERROR', message: err.message },
    });
  }
});

// POST /api/v1/manager/requests/:id/erp-retry (Relance export ERP)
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
// 5. TEMPS RÉEL : VIEWING & SYNCHRONISATION
// -----------------------------------------------------------

// POST /api/v1/manager/requests/:id/viewing (Présence « Consulté par X » avec TTL)
router.post('/requests/:id/viewing', (req, res) => {
  const { id } = req.params;
  const { action = 'START', ttlSeconds = 30 } = req.body;

  if (action === 'STOP') {
    const viewers = removeViewer(id, req.user.id);
    return res.json({ success: true, viewing: false, viewers });
  }

  const viewers = setViewer(id, req.user, Math.min(120, Math.max(10, ttlSeconds)));
  return res.json({ success: true, viewing: true, viewers });
});

// GET /api/v1/manager/sync?since= (Reconnexion et resynchronisation)
router.get('/sync', async (req, res) => {
  const { since } = req.query;
  let sinceDate = new Date(0);
  if (since) {
    const parsed = new Date(since);
    if (!isNaN(parsed.getTime())) {
      sinceDate = parsed;
    }
  }

  // 1. Dossiers mis à jour depuis sinceDate
  const [updatedRequests] = await pool.query(
    `SELECT vr.id, vr.status, vr.current_step, vr.version, vr.updated_at,
            p.code as project_code, vp.company_name
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     LEFT JOIN vendor_profiles vp ON vr.id = vp.vendor_request_id
     WHERE vr.updated_at >= ?
     ORDER BY vr.updated_at DESC
     LIMIT 100`,
    [sinceDate]
  );

  // 2. Logs d'audit récents depuis sinceDate (IBAN masqué)
  const [recentAuditLogs] = await pool.query(
    `SELECT al.id, al.action, al.old_data, al.new_data, al.vendor_request_id, al.timestamp,
            u.full_name as author_name, u.role as author_role
     FROM audit_logs al
     LEFT JOIN users u ON al.performed_by = u.id
     WHERE al.timestamp >= ?
     ORDER BY al.timestamp DESC
     LIMIT 100`,
    [sinceDate]
  );

  const safeLogs = recentAuditLogs.map((l) => {
    let safeOld = l.old_data;
    let safeNew = l.new_data;
    if (typeof safeOld === 'string') {
      try { safeOld = JSON.parse(safeOld); } catch (_) {}
    }
    if (typeof safeNew === 'string') {
      try { safeNew = JSON.parse(safeNew); } catch (_) {}
    }
    if (safeOld?.iban) safeOld.iban = maskIban(safeOld.iban);
    if (safeNew?.iban) safeNew.iban = maskIban(safeNew.iban);
    return { ...l, old_data: safeOld, new_data: safeNew };
  });

  // 3. Commentaires récents depuis sinceDate
  const [recentComments] = await pool.query(
    `SELECT rc.id, rc.vendor_request_id, rc.author_role, rc.visibility, rc.created_at,
            u.full_name as author_name
     FROM request_comments rc
     LEFT JOIN users u ON rc.author_id = u.id
     WHERE rc.created_at >= ?
     ORDER BY rc.created_at DESC
     LIMIT 100`,
    [sinceDate]
  );

  return res.json({
    timestamp: new Date().toISOString(),
    updatedRequests,
    recentAuditLogs: safeLogs,
    recentComments,
  });
});

// -----------------------------------------------------------
// 6. AUDIT GLOBAL : GET /api/v1/manager/audit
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

  const safeLogs = logs.map((l) => {
    let safeOld = l.old_data;
    let safeNew = l.new_data;
    if (typeof safeOld === 'string') {
      try { safeOld = JSON.parse(safeOld); } catch (_) {}
    }
    if (typeof safeNew === 'string') {
      try { safeNew = JSON.parse(safeNew); } catch (_) {}
    }
    if (safeOld?.iban) safeOld.iban = maskIban(safeOld.iban);
    if (safeNew?.iban) safeNew.iban = maskIban(safeNew.iban);
    return {
      ...l,
      old_data: safeOld,
      new_data: safeNew,
    };
  });

  return res.json({
    logs: safeLogs,
    pagination: {
      page: numPage,
      pageSize: numPageSize,
      total,
      totalPages: Math.ceil(total / numPageSize),
    },
  });
});

// GET /api/v1/manager/requests/:id/documents/:docId/file (Visionneuse)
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

export default router;
