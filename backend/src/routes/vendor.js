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
} from '../utils/validators.js';
import {
  detectFileTypeFromBuffer,
  calculateSha256,
  scanFile,
} from '../utils/fileSecurity.js';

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

const profileUpdateSchema = z.object({
  companyName: z.string().min(2, 'La raison sociale doit comporter au moins 2 caractères.').optional(),
  legalForm: z.string().optional(),
  vatNumber: z.string().optional(),
  registrationNumber: z.string().optional(),
  addressLine: z.string().optional(),
  postalCode: z.string().optional(),
  city: z.string().optional(),
  country: z.string().length(2, 'Le code pays doit comporter 2 lettres (ISO 3166-1).').optional(),
  iban: z.string().optional(),
  swiftBic: z.string().optional(),
  accountHolder: z.string().optional(),
  bankName: z.string().optional(),
  contactFirstName: z.string().optional(),
  contactLastName: z.string().optional(),
  contactEmail: z.string().email('Format email de contact invalide.').optional(),
  contactPhone: z.string().optional(),
  contactJobTitle: z.string().optional(),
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

  const docTypes = (documents || []).map((d) => d.type);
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
      completionPercent,
    },
    profile: request.profile,
    documents: request.documents,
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
router.post('/request/documents', (req, res, next) => {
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
}, async (req, res) => {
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

  // Vérification de la signature binaire réelle (magic bytes)
  const detected = detectFileTypeFromBuffer(file.buffer);
  if (!detected) {
    return res.status(415).json({
      error: {
        code: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Signature de fichier invalide. Seuls les formats PDF, JPEG et PNG réels sont autorisés.',
      },
    });
  }

  // Calcul du SHA-256
  const sha256 = calculateSha256(file.buffer);

  // Vérifier qu'un document identique n'a pas déjà été téléversé pour ce dossier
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

  // Hook antivirus no-op
  await scanFile(file.buffer, file.originalname);

  // Gestion du versioning : s'il existe déjà un document pour ce type, désactiver l'actuel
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

  // Sauvegarde physique sécurisée hors racine web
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
      size_bytes, sha256, version, is_current, uploaded_by, uploaded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE, ?, NOW())`,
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

  // Mettre à jour l'étape courante vers 3 (Documents déposés) si <= 2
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
      uploadedAt: new Date().toISOString(),
    },
  });
});

// -----------------------------------------------------------
// GET /api/v1/vendor/request/documents/:id/download (Téléchargement sécurisé)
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
  // Contrôle de propriété strict : le document doit appartenir au dossier du vendor
  if (!request || doc.vendor_request_id !== request.id) {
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

  // Désactiver le document (ne pas supprimer le fichier pour traçabilité)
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

export default router;
