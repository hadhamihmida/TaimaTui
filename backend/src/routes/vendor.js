import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import config from '../config.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import {
  pool,
  getVendorRequestByVendorUserId,
  upsertVendorProfile,
  createAuditLog,
  getDocumentsByRequestId,
  getDocumentById,
} from '../db/mysql.js';
import {
  validateIban,
  validateSwiftBic,
  validateVat,
  validatePhone,
  validateEmail,
} from '../utils/validators.js';
import {
  detectFileTypeFromBuffer,
  calculateSha256,
  scanFile,
} from '../utils/fileSecurity.js';
import { analyzeDocumentAsync, evaluateConsistency, reEvaluateDocumentsForRequest } from '../services/docAnalysis.js';
import { emitToRooms } from '../realtime.js';

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: (config.upload.maxMb || 5) * 1024 * 1024,
  },
});

router.use(authenticate, requireRole('vendor'));

const ALLOWED_DOC_TYPES = [
  'RIB',
  'SWIFT',
  'TAX_CERTIFICATE',
  'VAT_CERTIFICATE',
  'COMPANY_REGISTRATION',
  'OTHER',
];

// Seul le RIB (Relevé d'Identité Bancaire / IBAN) est strictement obligatoire pour soumettre.
// Les autres pièces (Attestation fiscale, TVA, Kbis, SWIFT) sont facultatives ou complémentaires.
const MANDATORY_DOC_TYPES = ['RIB'];

// Schéma tolérant pour autoriser l'enregistrement de brouillon incomplet (null, undefined, vide)
const optionalString = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((val) => (typeof val === 'string' && val.trim().length > 0 ? val.trim() : null));

const profileUpdateSchema = z.object({
  companyName: optionalString,
  legalForm: optionalString,
  vatNumber: optionalString,
  registrationNumber: optionalString,
  addressLine: optionalString,
  postalCode: optionalString,
  city: optionalString,
  country: optionalString,
  iban: optionalString,
  swiftBic: optionalString,
  accountHolder: optionalString,
  bankName: optionalString,
  contactFirstName: optionalString,
  contactLastName: optionalString,
  contactEmail: optionalString,
  contactPhone: optionalString,
  contactJobTitle: optionalString,
});

function calculateCompletionPercent(profile, documents) {
  let score = 0;
  const total = 7;

  if (profile) {
    if (profile.company_name) score++;
    if (profile.vat_number || profile.registration_number) score++;
    if (profile.iban && profile.swift_bic) score++;
    if (profile.account_holder) score++;
    if (profile.contact_email) score++;
  }

  const docTypes = (documents || []).filter((d) => d.is_current).map((d) => d.type);
  const hasRib = docTypes.includes('RIB');
  const hasTax = docTypes.includes('TAX_CERTIFICATE') || docTypes.includes('VAT_CERTIFICATE');

  if (hasRib) score++;
  if (hasTax) score++;

  return Math.min(100, Math.round((score / total) * 100));
}

// -----------------------------------------------------------
// GET /api/v1/vendor/request
// -----------------------------------------------------------
router.get('/request', async (req, res) => {
  const request = await getVendorRequestByVendorUserId(req.user.id);
  if (!request) {
    return res.status(404).json({
      error: { code: 'REQUEST_NOT_FOUND', message: 'Aucun dossier fournisseur associé.' },
    });
  }

  const completionPercent = calculateCompletionPercent(request.profile, request.documents);
  const consistency = evaluateConsistency(request.profile, request.documents);

  return res.json({
    request: {
      id: request.id,
      projectId: request.project_id,
      projectName: request.project_name,
      projectCode: request.project_code,
      status: request.status,
      currentStep: request.current_step,
      reviewComment: request.review_comment,
      missingInfoComment: request.missing_info_comment,
      submittedAt: request.submitted_at,
      lastStatusChangeAt: request.last_status_change_at,
      createdAt: request.created_at,
      updatedAt: request.updated_at,
      version: request.version,
      completionPercent,
      interlocutor: {
        name: request.invited_by_name || 'Équipe Achats TUI',
        email: request.invited_by_email || '',
      },
    },
    profile: request.profile,
    documents: request.documents,
    consistency,
  });
});

// -----------------------------------------------------------
// PUT /api/v1/vendor/request/profile
// -----------------------------------------------------------
router.put('/request/profile', async (req, res) => {
  const parsed = profileUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Données de profil invalides.',
        fields: parsed.error.flatten().fieldErrors,
      },
    });
  }

  const request = await getVendorRequestByVendorUserId(req.user.id);
  if (!request) {
    return res.status(404).json({
      error: { code: 'REQUEST_NOT_FOUND', message: 'Dossier introuvable.' },
    });
  }

  if (['PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED'].includes(request.status)) {
    return res.status(400).json({
      error: {
        code: 'REQUEST_LOCKED',
        message: 'Le dossier a déjà été soumis et ne peut être modifié dans son état actuel.',
      },
    });
  }

  const data = parsed.data;
  const errors = {};

  if (data.companyName && data.companyName.length < 2) {
    errors.companyName = 'La raison sociale doit comporter au moins 2 caractères.';
  }

  if (data.country) {
    if (data.country.length !== 2) {
      errors.country = 'Le code pays doit comporter 2 lettres (ISO 3166-1).';
    } else {
      data.country = data.country.toUpperCase();
    }
  }

  if (data.contactEmail) {
    if (!validateEmail(data.contactEmail)) {
      errors.contactEmail = 'Format email de contact invalide.';
    } else {
      data.contactEmail = data.contactEmail.toLowerCase();
    }
  }

  let normalizedIban = null;
  if (data.iban) {
    const ibanCheck = validateIban(data.iban);
    if (!ibanCheck.valid) {
      errors.iban = ibanCheck.message;
    } else {
      normalizedIban = ibanCheck.normalized;
      data.iban = normalizedIban;
    }
  }

  if (data.swiftBic) {
    const bicCheck = validateSwiftBic(data.swiftBic, normalizedIban || data.iban);
    if (!bicCheck.valid) {
      errors.swiftBic = bicCheck.message;
    } else {
      data.swiftBic = bicCheck.normalized;
    }
  }

  if (data.vatNumber) {
    const vatCheck = validateVat(data.vatNumber, data.country);
    if (!vatCheck.valid) {
      errors.vatNumber = vatCheck.message;
    } else {
      data.vatNumber = vatCheck.normalized;
    }
  }

  if (data.contactPhone) {
    if (!validatePhone(data.contactPhone)) {
      errors.contactPhone = 'Le numéro de téléphone doit être au format international (ex: +33612345678).';
    }
  }

  if (Object.keys(errors).length > 0) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Des erreurs de validation ont été détectées.',
        fields: errors,
      },
    });
  }

  const updatedProfile = await upsertVendorProfile(request.id, data);

  // Réévaluation automatique de toutes les pièces déjà déposées avec les nouvelles données du profil (Point 4)
  await reEvaluateDocumentsForRequest(request.id, updatedProfile, pool, req.user.id);

  if (request.current_step === 1) {
    await pool.query('UPDATE vendorrequest SET current_step = 2 WHERE id = ?', [request.id]);
  }

  await createAuditLog({
    action: 'VENDOR_PROFILE_SAVED',
    performedBy: req.user.id,
    vendorRequestId: request.id,
    newData: { profileId: updatedProfile.id },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.json({
    message: 'Profil enregistré avec succès.',
    profile: updatedProfile,
  });
});

// -----------------------------------------------------------
// POST /api/v1/vendor/request/documents (Upload sécurisé multipart)
// -----------------------------------------------------------
router.post(
  '/request/documents',
  (req, res, next) => {
    upload.single('file')(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({
            error: {
              code: 'FILE_TOO_LARGE',
              message: `La taille du fichier dépasse la limite autorisée de ${config.upload.maxMb} Mo.`,
            },
          });
        }
        return res.status(400).json({
          error: { code: 'UPLOAD_ERROR', message: err.message },
        });
      }
      next();
    });
  },
  async (req, res) => {
    const file = req.file;
    if (!file) {
      return res.status(400).json({
        error: { code: 'FILE_REQUIRED', message: 'Aucun fichier n\'a été fourni.' },
      });
    }

    const docType = String(req.body.type || '').trim().toUpperCase();
    if (!ALLOWED_DOC_TYPES.includes(docType)) {
      return res.status(400).json({
        error: {
          code: 'INVALID_DOCUMENT_TYPE',
          message: `Type de pièce justificative invalide. Types acceptés: ${ALLOWED_DOC_TYPES.join(', ')}.`,
        },
      });
    }

    const request = await getVendorRequestByVendorUserId(req.user.id);
    if (!request) {
      return res.status(404).json({
        error: { code: 'REQUEST_NOT_FOUND', message: 'Dossier introuvable.' },
      });
    }

    if (['PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED'].includes(request.status)) {
      return res.status(400).json({
        error: {
          code: 'REQUEST_LOCKED',
          message: 'Impossible d\'ajouter des pièces à un dossier déjà soumis ou validé.',
        },
      });
    }

    const detected = detectFileTypeFromBuffer(file.buffer);
    if (!detected) {
      return res.status(415).json({
        error: {
          code: 'UNSUPPORTED_MEDIA_TYPE',
          message: 'Signature de fichier invalide. Seuls les formats PDF, JPEG et PNG réels sont autorisés.',
        },
      });
    }

    const sha256 = calculateSha256(file.buffer);

    const [existingDup] = await pool.query(
      'SELECT id, type, file_name FROM documents WHERE vendor_request_id = ? AND sha256 = ? AND is_current = TRUE',
      [request.id, sha256]
    );

    if (existingDup.length > 0) {
      return res.status(409).json({
        error: {
          code: 'DUPLICATE_DOCUMENT',
          message: `Ce fichier identique (${existingDup[0].file_name}) a déjà été téléversé pour ce dossier.`,
        },
      });
    }

    await scanFile(file.buffer, file.originalname);

    const [existingVersion] = await pool.query(
      'SELECT MAX(version) as max_version FROM documents WHERE vendor_request_id = ? AND type = ?',
      [request.id, docType]
    );

    const nextVersion = (existingVersion[0]?.max_version || 0) + 1;

    if (nextVersion > 1) {
      await pool.query(
        'UPDATE documents SET is_current = FALSE WHERE vendor_request_id = ? AND type = ?',
        [request.id, docType]
      );
    }

    if (!fs.existsSync(config.upload.dir)) {
      fs.mkdirSync(config.upload.dir, { recursive: true });
    }

    const storedName = `${crypto.randomUUID()}.${detected.ext}`;
    const targetPath = path.join(config.upload.dir, storedName);
    await fs.promises.writeFile(targetPath, file.buffer);

    const docId = `doc_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO documents (
        id, vendor_request_id, type, file_name, stored_name, mime_type,
        size_bytes, sha256, version, is_current, format_status, content_status, uploaded_by, uploaded_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE, 'OK', 'EN_ANALYSE', ?, NOW())`,
      [
        docId,
        request.id,
        docType,
        path.basename(file.originalname).slice(0, 255),
        storedName,
        detected.mime,
        file.size,
        sha256,
        nextVersion,
        req.user.id,
      ]
    );

    if (request.current_step < 3) {
      await pool.query('UPDATE vendorrequest SET current_step = 3 WHERE id = ?', [request.id]);
    }

    await createAuditLog({
      action: 'DOCUMENT_UPLOADED',
      performedBy: req.user.id,
      vendorRequestId: request.id,
      newData: { documentId: docId, type: docType, version: nextVersion, sizeBytes: file.size },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    // Déclenchement asynchrone de l'analyse documentaire (Pillar D)
    analyzeDocumentAsync(docId, targetPath, docType, detected.mime);

    // Émission temps réel (Pillar A)
    emitToRooms([`project:${request.project_id}`, 'role:agent', 'role:manager'], 'request:updated', {
      action: 'DOCUMENT_UPLOADED',
      entityType: 'document',
      requestId: request.id,
      docId,
    });

    return res.status(201).json({
      message: 'Document téléversé avec succès.',
      document: {
        id: docId,
        type: docType,
        fileName: file.originalname,
        mimeType: detected.mime,
        sizeBytes: file.size,
        version: nextVersion,
        isCurrent: true,
        formatStatus: 'OK',
        contentStatus: 'EN_ANALYSE',
        uploadedAt: new Date().toISOString(),
      },
    });
  }
);

// -----------------------------------------------------------
// GET /api/v1/vendor/request/documents/:id/download
// -----------------------------------------------------------
router.get('/request/documents/:id/download', async (req, res) => {
  const { id } = req.params;

  const doc = await getDocumentById(id);
  if (!doc) {
    return res.status(404).json({
      error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' },
    });
  }

  const request = await getVendorRequestByVendorUserId(req.user.id);
  if (!request || doc.vendor_request_id !== request.id) {
    await createAuditLog({
      action: 'UNAUTHORIZED_DOCUMENT_ACCESS',
      performedBy: req.user.id,
      vendorRequestId: doc.vendor_request_id || null,
      newData: { targetDocumentId: id, attemptedAction: 'DOWNLOAD' },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
    return res.status(404).json({
      error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' },
    });
  }

  const filePath = path.join(config.upload.dir, doc.stored_name);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({
      error: { code: 'FILE_MISSING_ON_DISK', message: 'Le fichier physique est introuvable sur le serveur.' },
    });
  }

  res.setHeader('Content-Type', doc.mime_type);
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.file_name)}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const stream = fs.createReadStream(filePath);
  stream.pipe(res);
});

// -----------------------------------------------------------
// GET /api/v1/vendor/request/documents/:id/analysis (Consultation analyse pièce)
// -----------------------------------------------------------
router.get('/request/documents/:id/analysis', async (req, res) => {
  const { id } = req.params;

  const doc = await getDocumentById(id);
  const request = await getVendorRequestByVendorUserId(req.user.id);

  if (!doc || !request || doc.vendor_request_id !== request.id) {
    await createAuditLog({
      action: 'UNAUTHORIZED_DOCUMENT_ANALYSIS_ACCESS',
      performedBy: req.user.id,
      vendorRequestId: doc?.vendor_request_id || null,
      newData: { targetDocumentId: id, attemptedAction: 'VIEW_ANALYSIS' },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
    return res.status(404).json({
      error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' },
    });
  }

  let details = doc.content_details;
  if (typeof details === 'string') {
    try {
      details = JSON.parse(details);
    } catch (_e) {
      details = null;
    }
  }

  return res.json({
    documentId: doc.id,
    type: doc.type,
    fileName: doc.file_name,
    formatStatus: doc.format_status,
    contentStatus: doc.content_status,
    contentDetails: details,
    analyzedAt: doc.analyzed_at,
  });
});

// -----------------------------------------------------------
// DELETE /api/v1/vendor/request/documents/:id
// -----------------------------------------------------------
router.delete('/request/documents/:id', async (req, res) => {
  const { id } = req.params;

  const doc = await getDocumentById(id);
  if (!doc) {
    return res.status(404).json({
      error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' },
    });
  }

  const request = await getVendorRequestByVendorUserId(req.user.id);
  if (!request || doc.vendor_request_id !== request.id) {
    await createAuditLog({
      action: 'UNAUTHORIZED_DOCUMENT_ACCESS',
      performedBy: req.user.id,
      vendorRequestId: doc.vendor_request_id || null,
      newData: { targetDocumentId: id, attemptedAction: 'DELETE' },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
    return res.status(404).json({
      error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' },
    });
  }

  if (['PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED'].includes(request.status)) {
    return res.status(400).json({
      error: {
        code: 'CANNOT_DELETE',
        message: 'Impossible de supprimer un document d\'un dossier déjà soumis ou validé.',
      },
    });
  }

  await pool.query('UPDATE documents SET is_current = FALSE WHERE id = ?', [id]);

  await createAuditLog({
    action: 'DOCUMENT_DELETED',
    performedBy: req.user.id,
    vendorRequestId: request.id,
    newData: { documentId: id, type: doc.type },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.json({ success: true, message: 'Document retiré avec succès.' });
});

// -----------------------------------------------------------
// POST /api/v1/vendor/request/submit (Soumission & Passage à PENDING)
// -----------------------------------------------------------
router.post('/request/submit', async (req, res) => {
  const request = await getVendorRequestByVendorUserId(req.user.id);
  if (!request) {
    return res.status(404).json({
      error: { code: 'REQUEST_NOT_FOUND', message: 'Dossier introuvable.' },
    });
  }

  if (['PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED'].includes(request.status)) {
    return res.status(400).json({
      error: {
        code: 'ALREADY_SUBMITTED',
        message: 'Ce dossier a déjà été soumis.',
      },
    });
  }

  const profile = request.profile;
  const documents = request.documents || [];
  const missing = [];

  // Contrôles d'exhaustivité du profil
  if (!profile?.company_name) missing.push('Raison sociale de l\'entreprise');
  if (!profile?.vat_number && !profile?.registration_number) missing.push('Numéro de TVA ou d\'immatriculation');
  if (!profile?.iban) missing.push('IBAN bancaire');
  if (!profile?.swift_bic) missing.push('Code SWIFT / BIC');
  if (!profile?.account_holder) missing.push('Nom du titulaire du compte');
  if (!profile?.contact_first_name || !profile?.contact_last_name) missing.push('Nom et prénom du contact');
  if (!profile?.contact_email) missing.push('Adresse email du contact');
  if (!profile?.country) missing.push('Pays de domiciliation');

  // Contrôles des pièces justificatives obligatoires
  const uploadedTypes = documents.filter((d) => d.is_current).map((d) => d.type);
  for (const docType of MANDATORY_DOC_TYPES) {
    if (!uploadedTypes.includes(docType)) {
      missing.push(`Document obligatoire manquant : ${docType}`);
    }
  }

  if (missing.length > 0) {
    return res.status(400).json({
      error: {
        code: 'INCOMPLETE_DOSSIER',
        message: 'Votre dossier ne peut pas être soumis car certaines pièces ou informations obligatoires manquent.',
        missing,
      },
    });
  }

  // Validation formelle finale de l'IBAN et SWIFT
  const ibanValidation = validateIban(profile.iban);
  if (!ibanValidation.valid) {
    return res.status(400).json({
      error: { code: 'INVALID_IBAN', message: ibanValidation.message },
    });
  }

  const bicValidation = validateSwiftBic(profile.swift_bic, profile.iban);
  if (!bicValidation.valid) {
    return res.status(400).json({
      error: { code: 'INVALID_BIC', message: bicValidation.message },
    });
  }

  // Récupération à jour des documents en base pour vérifier les statuts d'analyse récents
  const [currentDocs] = await pool.query(
    'SELECT * FROM documents WHERE vendor_request_id = ? AND is_current = TRUE',
    [request.id]
  );

  // Si l'analyse d'une pièce obligatoire est encore EN_ANALYSE, la soumission est bloquée temporairement (409)
  const pendingAnalysisDoc = currentDocs.find(
    (d) => MANDATORY_DOC_TYPES.includes(d.type) && d.content_status === 'EN_ANALYSE'
  );
  if (pendingAnalysisDoc) {
    return res.status(409).json({
      error: {
        code: 'DOCUMENT_ANALYSIS_IN_PROGRESS',
        message: "L'analyse des pièces justificatives est en cours, veuillez patienter avant de soumettre.",
      },
    });
  }

  // Contrôle de cohérence automatique entre formulaire et pièces déposées (Pillar D - Point 6)
  const consistency = evaluateConsistency(profile, currentDocs);
  if (!consistency.canSubmit) {
    return res.status(409).json({
      error: {
        code: 'DOCUMENT_CONTENT_BLOCKING',
        message: consistency.blockingErrors.join(' '),
        reasons: consistency.blockingErrors,
        details: consistency.checks,
      },
    });
  }

  // Validation et transition d'état
  await pool.query(
    `UPDATE vendorrequest SET
      status = 'PENDING',
      current_step = 4,
      version = version + 1,
      submitted_at = NOW(),
      last_status_change_at = NOW(),
      updated_at = NOW()
     WHERE id = ?`,
    [request.id]
  );

  emitToRooms([`project:${request.project_id}`, 'role:agent', 'role:manager'], 'request:submitted', {
    action: 'REQUEST_SUBMITTED',
    entityType: 'request',
    requestId: request.id,
    projectId: request.project_id,
    version: (request.version || 0) + 1,
  });

  // Événements spécifiques Manager
  emitToRooms(['role:manager', 'manager'], 'manager:queue_updated', {
    action: 'SUBMITTED',
    requestId: request.id,
    projectId: request.project_id,
    version: (request.version || 0) + 1,
    status: 'PENDING',
    currentStep: 4,
    timestamp: new Date().toISOString(),
  });
  emitToRooms(['role:manager', 'manager'], 'manager:kpis_updated', {
    action: 'REFRESH_KPIS',
    requestId: request.id,
    timestamp: new Date().toISOString(),
  });

  await createAuditLog({
    action: 'VENDOR_REQUEST_SUBMITTED',
    performedBy: req.user.id,
    vendorRequestId: request.id,
    oldData: { status: request.status, currentStep: request.current_step },
    newData: { status: 'PENDING', currentStep: 4 },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.json({
    message: 'Votre dossier a été soumis avec succès pour revue par un agent.',
    request: {
      id: request.id,
      status: 'PENDING',
      currentStep: 4,
      submittedAt: new Date().toISOString(),
    },
  });
});

// -----------------------------------------------------------
// GET /api/v1/vendor/request/timeline (Suivi historique & Audit)
// -----------------------------------------------------------
router.get('/request/timeline', async (req, res) => {
  const request = await getVendorRequestByVendorUserId(req.user.id);
  if (!request) {
    return res.status(404).json({
      error: { code: 'REQUEST_NOT_FOUND', message: 'Dossier introuvable.' },
    });
  }

  const [logs] = await pool.query(
    `SELECT al.id, al.action, al.old_data, al.new_data, al.timestamp, u.full_name as actor_name, u.role as actor_role
     FROM audit_logs al
     LEFT JOIN users u ON al.performed_by = u.id
     WHERE al.vendor_request_id = ?
     ORDER BY al.timestamp ASC`,
    [request.id]
  );

  const events = logs.map((log) => ({
    id: log.id,
    action: log.action,
    oldData: log.old_data,
    newData: log.new_data,
    actorName: log.actor_name || 'Système',
    actorRole: log.actor_role || 'system',
    timestamp: log.timestamp,
  }));

  return res.json({
    requestId: request.id,
    currentStatus: request.status,
    currentStep: request.current_step,
    timeline: events,
  });
});

export default router;
