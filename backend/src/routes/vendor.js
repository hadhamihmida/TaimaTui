import express from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth.js';
import {
  pool,
  getVendorRequestByVendorUserId,
  upsertVendorProfile,
  createAuditLog,
} from '../db/mysql.js';
import {
  validateIban,
  validateSwiftBic,
  validateVat,
  validateEmail,
  validatePhone,
} from '../utils/validators.js';

const router = express.Router();

router.use(authenticate, requireRole('vendor'));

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

  // Vérifier présence des justificatifs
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
// PUT /api/v1/vendor/request/profile (Brouillon & Validation)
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

  // Si le dossier est soumis et en attente/revue, interdire la modification sauf si MISSING_INFORMATION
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

  // Validation IBAN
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

  // Validation SWIFT / BIC
  if (data.swiftBic) {
    const bicCheck = validateSwiftBic(data.swiftBic, normalizedIban || data.iban);
    if (!bicCheck.valid) {
      errors.swiftBic = bicCheck.message;
    } else {
      data.swiftBic = bicCheck.normalized;
    }
  }

  // Validation TVA
  if (data.vatNumber) {
    const vatCheck = validateVat(data.vatNumber, data.country);
    if (!vatCheck.valid) {
      errors.vatNumber = vatCheck.message;
    } else {
      data.vatNumber = vatCheck.normalized;
    }
  }

  // Validation Téléphone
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

  // Mettre à jour l'étape courante vers 2 (Profil en cours) si c'était 1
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

export default router;
