import express from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth.js';
import { state, createAuditLog } from '../db/store.js';
import { validateIban, validateSwiftBic, normalizeVat } from '../utils/validators.js';

const router = express.Router();

const profileSchema = z.object({
  companyName: z.string().min(2).optional(),
  iban: z.string().optional(),
  swiftBic: z.string().optional(),
  vatNumber: z.string().optional(),
  contactEmail: z.string().email().optional(),
  contactPhone: z.string().optional(),
  accountHolder: z.string().optional(),
  country: z.string().length(2).optional(),
});

router.use(authenticate, requireRole('VENDOR'));

router.get('/request', (req, res) => {
  const request = state.vendorRequests.find((entry) => entry.vendorId === req.user.id) || null;
  return res.json({ request });
});

router.put('/request/profile', (req, res) => {
  const parsed = profileSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Profile validation failed.', fields: parsed.error.flatten().fieldErrors } });
  }

  const request = state.vendorRequests.find((entry) => entry.vendorId === req.user.id);
  if (!request) {
    return res.status(404).json({ error: { code: 'REQUEST_NOT_FOUND', message: 'Vendor request not found.' } });
  }

  const payload = parsed.data;
  if (payload.iban) {
    const ibanValidation = validateIban(payload.iban);
    if (!ibanValidation.valid) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'IBAN is invalid.', fields: { iban: ibanValidation.message } } });
    }
    payload.iban = ibanValidation.normalized;
  }

  if (payload.swiftBic) {
    const bicValidation = validateSwiftBic(payload.swiftBic);
    if (!bicValidation.valid) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'BIC is invalid.', fields: { swiftBic: bicValidation.message } } });
    }
    payload.swiftBic = bicValidation.normalized;
  }

  if (payload.vatNumber) {
    payload.vatNumber = normalizeVat(payload.vatNumber);
  }

  request.profile = { ...request.profile, ...payload };
  request.updatedAt = new Date().toISOString();
  createAuditLog('PROFILE_SAVED', { actor: req.user.id, requestId: request.id, ip: req.ip, userAgent: req.get('user-agent') });

  return res.json({ request });
});

export default router;
