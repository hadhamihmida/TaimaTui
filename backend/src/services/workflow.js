import crypto from 'node:crypto';
import { withTransaction, pool } from '../db/mysql.js';
import erpAdapter from './erpAdapter.js';
import {
  notifyVendorStatusChange,
  notifyRequesterStatusChange,
  notifyAgentsNewRequest,
  notifyManagersRequestReady,
} from './notificationService.js';
import { emitToRooms } from '../realtime.js';

/**
 * Transitions d'état autorisées par rôle (§5.1)
 */
export const ALLOWED_TRANSITIONS = {
  agent: {
    TAKE: {
      fromStatus: 'PENDING',
      fromStep: 4,
      toStatus: 'UNDER_REVIEW',
      toStep: 5,
      reviewDecision: 'TAKEN',
      requireComment: false,
    },
    APPROVE_L1: {
      fromStatus: 'UNDER_REVIEW',
      fromStep: 5,
      toStatus: 'UNDER_REVIEW',
      toStep: 6,
      reviewDecision: 'VERIFIED',
      requireComment: false,
    },
    REQUEST_INFO: {
      fromStatus: 'UNDER_REVIEW',
      fromStep: 5,
      toStatus: 'MISSING_INFORMATION',
      toStep: 3,
      reviewDecision: 'INFO_REQUESTED',
      requireComment: true,
    },
    REJECT: {
      fromStatus: 'UNDER_REVIEW',
      fromStep: 5,
      toStatus: 'REJECTED',
      toStep: 7,
      reviewDecision: 'REJECTED',
      requireComment: true,
    },
  },
  manager: {
    APPROVE: {
      fromStatus: 'UNDER_REVIEW',
      fromStep: 6,
      toStatus: 'APPROVED',
      toStep: 7,
      reviewDecision: 'APPROVED',
      requireComment: false,
    },
    REJECT: {
      fromStatus: 'UNDER_REVIEW',
      fromStep: 6,
      toStatus: 'REJECTED',
      toStep: 7,
      reviewDecision: 'REJECTED',
      requireComment: true,
    },
    REQUEST_INFO: {
      fromStatus: 'UNDER_REVIEW',
      fromStep: 6,
      toStatus: 'MISSING_INFORMATION',
      toStep: 3,
      reviewDecision: 'REQUEST_INFO',
      requireComment: true,
    },
    RETURN: {
      fromStatus: 'UNDER_REVIEW',
      fromStep: 6,
      toStatus: 'UNDER_REVIEW',
      toStep: 5,
      reviewDecision: 'RETURNED',
      requireComment: true,
    },
    ERP_RETRY: {
      fromStatus: 'UNDER_REVIEW',
      fromStep: 6,
      toStatus: 'APPROVED',
      toStep: 7,
      reviewDecision: 'APPROVED',
      requireComment: false,
    },
  },
};

/**
 * Exécute une transition d'état sur un dossier fournisseur dans une transaction MySQL.
 */
export async function executeTransition({
  requestId,
  action,
  user,
  comment = null,
  version = null,
  ip = null,
  userAgent = null,
  extraAuditData = null,
}) {
  const role = (user.role || '').toLowerCase();
  const roleTransitions = ALLOWED_TRANSITIONS[role];

  if (!roleTransitions || !roleTransitions[action]) {
    const error = new Error(`Action non autorisée pour le rôle ${role}: ${action}`);
    error.statusCode = 409;
    error.code = 'INVALID_TRANSITION';
    throw error;
  }

  const transition = roleTransitions[action];

  if (transition.requireComment) {
    const trimmed = (comment || '').trim();
    if (trimmed.length < 10) {
      const error = new Error('Le commentaire / motif doit comporter au moins 10 caractères.');
      error.statusCode = 400;
      error.code = 'COMMENT_TOO_SHORT';
      throw error;
    }
  }

  return await withTransaction(async (conn) => {
    // 1. Verrouillage du dossier pour lecture (FOR UPDATE)
    const [rows] = await conn.query(
      `SELECT vr.*, p.name as project_name, p.code as project_code, u.email as vendor_email, u.locale as vendor_locale
       FROM vendorrequest vr
       JOIN projects p ON vr.project_id = p.id
       JOIN users u ON vr.vendor_user_id = u.id
       WHERE vr.id = ? FOR UPDATE`,
      [requestId]
    );

    if (rows.length === 0) {
      const error = new Error('Dossier introuvable.');
      error.statusCode = 404;
      error.code = 'REQUEST_NOT_FOUND';
      throw error;
    }

    const request = rows[0];

    // Contrôle d'état clos
    if (request.status === 'APPROVED' || request.status === 'REJECTED') {
      const error = new Error('Ce dossier est définitivement clôturé et ne peut plus être modifié.');
      error.statusCode = 409;
      error.code = 'DOSSIER_CLOSED';
      throw error;
    }

    // Verrouillage optimiste
    if (version !== undefined && version !== null) {
      if (Number(request.version) !== Number(version)) {
        const error = new Error('Ce dossier a été modifié par un autre utilisateur entre-temps. Veuillez recharger la page.');
        error.statusCode = 409;
        error.code = 'CONFLICT';
        error.currentVersion = request.version;
        throw error;
      }
    }

    // Vérification de l'état d'origine
    if (
      request.status !== transition.fromStatus ||
      Number(request.current_step) !== Number(transition.fromStep)
    ) {
      const error = new Error(
        `Transition invalide depuis ${request.status} (étape ${request.current_step}) avec l'action ${action}.`
      );
      error.statusCode = 409;
      error.code = 'INVALID_TRANSITION';
      throw error;
    }

    // Séparation des tâches (§5.1 & M9-01) : un Manager ne peut pas approuver un dossier qu'il a créé ou vérifié
    if (action === 'APPROVE' && role === 'manager') {
      const isAgentVerifier = request.agent_verified_by && request.agent_verified_by === user.id;
      const isCreator = (request.created_by && request.created_by === user.id) ||
                        (request.invited_by_user_id && request.invited_by_user_id === user.id);
      if (isAgentVerifier || isCreator) {
        const error = new Error(
          'Séparation des tâches : un Manager ne peut pas approuver un dossier qu\'il a créé ou vérifié.'
        );
        error.statusCode = 409;
        error.code = 'DUTY_SEPARATION_VIOLATION';
        throw error;
      }
    }

    // 2. Traitement spécifique selon l'action
    const newVersion = Number(request.version || 0) + 1;
    let targetStatus = transition.toStatus;
    let targetStep = transition.toStep;
    let sapSyncStatus = request.sap_sync_status || 'NOT_SENT';
    let sapReference = request.sap_reference || null;
    let sapLastError = null;
    let sapSyncedAt = request.sap_synced_at || null;
    let erpAck = null;

    // Récupérer le profil pour export ERP et création vendor
    const [profileRows] = await conn.query(
      `SELECT * FROM vendor_profiles WHERE vendor_request_id = ?`,
      [requestId]
    );
    const profile = profileRows[0] || {};

    if (action === 'TAKE') {
      await conn.query(
        `UPDATE vendorrequest SET
          status = ?,
          current_step = ?,
          assigned_agent_id = ?,
          version = ?,
          last_status_change_at = NOW(),
          updated_at = NOW()
         WHERE id = ?`,
        [targetStatus, targetStep, user.id, newVersion, requestId]
      );
    } else if (action === 'APPROVE_L1') {
      await conn.query(
        `UPDATE vendorrequest SET
          status = ?,
          current_step = ?,
          agent_verified_by = ?,
          agent_verified_at = NOW(),
          decision_comment = ?,
          version = ?,
          last_status_change_at = NOW(),
          updated_at = NOW()
         WHERE id = ?`,
        [targetStatus, targetStep, user.id, comment, newVersion, requestId]
      );
    } else if (action === 'REQUEST_INFO') {
      await conn.query(
        `UPDATE vendorrequest SET
          status = ?,
          current_step = ?,
          missing_info_comment = ?,
          version = ?,
          last_status_change_at = NOW(),
          updated_at = NOW()
         WHERE id = ?`,
        [targetStatus, targetStep, comment, newVersion, requestId]
      );
    } else if (action === 'REJECT') {
      const isAgent = role === 'agent';
      await conn.query(
        `UPDATE vendorrequest SET
          status = ?,
          current_step = ?,
          review_comment = ?,
          decision_comment = ?,
          ${isAgent ? 'agent_verified_by = ?' : 'manager_decision_by = ?'},
          ${isAgent ? 'agent_verified_at = NOW()' : 'manager_decision_at = NOW()'},
          version = ?,
          last_status_change_at = NOW(),
          updated_at = NOW()
         WHERE id = ?`,
        [targetStatus, targetStep, comment, comment, user.id, newVersion, requestId]
      );
    } else if (action === 'RETURN') {
      await conn.query(
        `UPDATE vendorrequest SET
          status = ?,
          current_step = ?,
          decision_comment = ?,
          version = ?,
          last_status_change_at = NOW(),
          updated_at = NOW()
         WHERE id = ?`,
        [targetStatus, targetStep, comment, newVersion, requestId]
      );
    } else if (action === 'APPROVE' || action === 'ERP_RETRY') {
      // Vérification que le profil n'a pas été modifié depuis la validation de l'Agent
      if (action === 'APPROVE' && request.agent_verified_at && profile?.updated_at) {
        if (new Date(profile.updated_at).getTime() > new Date(request.agent_verified_at).getTime() + 1000) {
          throw {
            statusCode: 409,
            code: 'PROFILE_MODIFIED_SINCE_VERIFICATION',
            message: 'Le profil fournisseur a été modifié après la validation de l\'Agent. Un nouvel examen est requis.',
          };
        }
      }

      // 2.a Export ERP simulé / réel (§5.3 & §6.4)
      // Dérivation du pays si absent à partir des 2 premières lettres de l'IBAN
      let country = (profile.country && String(profile.country).trim()) ? String(profile.country).trim() : null;
      if (!country && profile.iban) {
        const cleanIban = String(profile.iban).replace(/[\s-]+/g, '').toUpperCase();
        if (cleanIban.length >= 2 && /^[A-Z]{2}/.test(cleanIban)) {
          country = cleanIban.slice(0, 2);
        }
      }
      if (!country) {
        country = 'FR';
      }

      const erpPayload = {
        requestId,
        projectCode: request.project_code,
        companyName: profile.company_name,
        legalForm: profile.legal_form,
        vatNumber: profile.vat_number,
        registrationNumber: profile.registration_number,
        address: `${profile.address_line || ''}, ${profile.postal_code || ''} ${profile.city || ''}`.trim(),
        country,
        iban: profile.iban,
        swiftBic: profile.swift_bic,
        accountHolder: profile.account_holder,
        bankName: profile.bank_name,
        contactName: `${profile.contact_first_name || ''} ${profile.contact_last_name || ''}`.trim(),
        contactEmail: profile.contact_email,
        contactPhone: profile.contact_phone,
      };

      try {
        erpAck = await erpAdapter.send(erpPayload);
        sapSyncStatus = 'SYNCED';
        sapReference = erpAck.ackReference;
        sapSyncedAt = new Date();

        // Enregistrer l'export réussi
        const exportId = `erp_${crypto.randomUUID()}`;
        await conn.query(
          `INSERT INTO erp_exports (id, vendor_request_id, payload, status, ack_reference, created_at)
           VALUES (?, ?, ?, 'SYNCED', ?, NOW())`,
          [exportId, requestId, JSON.stringify(erpPayload), sapReference]
        );

        // Mise à jour de la table vendor référentielle
        const [existingVendors] = await conn.query(
          `SELECT id FROM vendor WHERE vendor_request_id = ? OR (vat_number IS NOT NULL AND vat_number = ?) LIMIT 1`,
          [requestId, profile.vat_number || '']
        );

        if (existingVendors.length > 0) {
          await conn.query(
            `UPDATE vendor SET
              project_id = ?,
              invited_by_user_id = ?,
              vendor_name = ?,
              vat_number = ?,
              registration_number = ?,
              address = ?,
              iban = ?,
              bic_swift = ?,
              updated_at = NOW()
             WHERE id = ?`,
            [
              request.project_id,
              request.invited_by_user_id || null,
              profile.company_name,
              profile.vat_number,
              profile.registration_number,
              erpPayload.address,
              profile.iban,
              profile.swift_bic,
              existingVendors[0].id,
            ]
          );
        } else {
          const vendorId = `vnd_${crypto.randomUUID()}`;
          await conn.query(
            `INSERT INTO vendor (id, vendor_request_id, project_id, invited_by_user_id, vendor_name, vat_number, registration_number, address, iban, bic_swift, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
            [
              vendorId,
              requestId,
              request.project_id,
              request.invited_by_user_id || null,
              profile.company_name,
              profile.vat_number,
              profile.registration_number,
              erpPayload.address,
              profile.iban,
              profile.swift_bic,
            ]
          );
        }

        // Passage effectif à APPROVED
        await conn.query(
          `UPDATE vendorrequest SET
            status = 'APPROVED',
            current_step = 7,
            manager_decision_by = ?,
            manager_decision_at = NOW(),
            decision_comment = ?,
            sap_sync_status = 'SYNCED',
            sap_reference = ?,
            sap_synced_at = NOW(),
            sap_last_error = NULL,
            version = ?,
            last_status_change_at = NOW(),
            updated_at = NOW()
           WHERE id = ?`,
          [user.id, comment, sapReference, newVersion, requestId]
        );

        targetStatus = 'APPROVED';
        targetStep = 7;
      } catch (erpErr) {
        // En cas d'échec de l'export ERP, le dossier reste à l'étape 6 avec un statut FAILED (§5.3)
        console.error('[Workflow] Échec de l\'export ERP:', erpErr.message);
        sapSyncStatus = 'FAILED';
        sapLastError = erpErr.message;

        const exportId = `erp_${crypto.randomUUID()}`;
        await conn.query(
          `INSERT INTO erp_exports (id, vendor_request_id, payload, status, error_message, created_at)
           VALUES (?, ?, ?, 'FAILED', ?, NOW())`,
          [exportId, requestId, JSON.stringify(erpPayload), sapLastError]
        );

        await conn.query(
          `UPDATE vendorrequest SET
            sap_sync_status = 'FAILED',
            sap_last_error = ?,
            decision_comment = ?,
            version = ?,
            updated_at = NOW()
           WHERE id = ?`,
          [sapLastError, comment, newVersion, requestId]
        );

        const error = new Error(`Échec de la synchronisation ERP : ${erpErr.message}. Le dossier reste à l'étape 6 pour nouvel essai.`);
        error.statusCode = 502;
        error.code = 'ERP_EXPORT_FAILED';
        throw error;
      }
    }

    // 3. Enregistrer l'avis dans request_reviews
    const reviewId = `rev_${crypto.randomUUID()}`;
    await conn.query(
      `INSERT INTO request_reviews (id, vendor_request_id, reviewer_id, role, decision, comment, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NOW())`,
      [reviewId, requestId, user.id, role, transition.reviewDecision, comment]
    );

    // 4. Inscription dans audit_logs (append-only)
    const auditId = `aud_${crypto.randomUUID()}`;
    await conn.query(
      `INSERT INTO audit_logs (id, action, old_data, new_data, vendor_request_id, performed_by, ip, user_agent, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        auditId,
        `WORKFLOW_${action}`,
        JSON.stringify({
          status: request.status,
          current_step: request.current_step,
          version: request.version,
        }),
        JSON.stringify({
          status: targetStatus,
          current_step: targetStep,
          version: newVersion,
          comment,
          sapReference,
          ...(extraAuditData || {}),
        }),
        requestId,
        user.id,
        ip ? String(ip).slice(0, 64) : null,
        userAgent ? String(userAgent).slice(0, 255) : null,
      ]
    );

    // 5. Notifications
    if (action === 'APPROVE_L1') {
      await notifyManagersRequestReady({ request }, conn);
    } else if (action === 'REQUEST_INFO' || action === 'REJECT' || action === 'APPROVE') {
      await notifyVendorStatusChange(
        {
          request,
          status: targetStatus,
          comment,
          vendorEmail: request.vendor_email,
          vendorUserId: request.vendor_user_id,
          locale: request.vendor_locale || 'fr',
        },
        conn
      );

      await notifyRequesterStatusChange(
        {
          request,
          oldStatus: request.status,
          newStatus: targetStatus,
          requesterId: request.created_by,
        },
        conn
      );
    }

    return {
      success: true,
      requestId,
      projectId: request.project_id,
      vendorUserId: request.vendor_user_id,
      status: targetStatus,
      currentStep: targetStep,
      version: newVersion,
      sapReference,
      sapSyncStatus,
    };
  });

  // Diffusion temps réel Socket.IO (Pillar A)
  emitToRooms(
    [`project:${result.projectId}`, `user:${result.vendorUserId}`, 'role:agent', 'role:manager'],
    'request:updated',
    {
      action: `REQUEST_${action}`,
      entityType: 'request',
      requestId,
      projectId: result.projectId,
      version: result.version,
    }
  );

  // Événements dédiés à l'espace Manager (salle role:manager / manager)
  emitToRooms(['role:manager', 'manager'], 'manager:queue_updated', {
    action,
    requestId,
    projectId: result.projectId,
    status: result.status,
    currentStep: result.currentStep,
    version: result.version,
    timestamp: new Date().toISOString(),
  });

  emitToRooms(['role:manager', 'manager'], 'manager:kpis_updated', {
    action: 'REFRESH_KPIS',
    requestId,
    timestamp: new Date().toISOString(),
  });

  return result;
}
