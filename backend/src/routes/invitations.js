import express from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import config from '../config.js';
import { state, findUserByEmail, createAuditLog, getUserPublicProfile } from '../db/store.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { createAccessToken, createRefreshToken, generateInvitationToken, hashToken } from '../utils/tokens.js';
import { isStrongPassword } from '../utils/validators.js';

const router = express.Router();

const createInvitationSchema = z.object({
  email: z.string().email(),
  projectId: z.string().min(1),
  companyHint: z.string().optional(),
});

const acceptInvitationSchema = z.object({
  token: z.string().min(10),
  fullName: z.string().min(2),
  password: z.string().min(12),
});

function getProjectById(projectId) {
  return state.projects.find((project) => project.id === projectId);
}

router.get('/verify', (req, res) => {
  const token = String(req.query.token || '');
  if (!token) {
    return res.json({ valid: false, email: null, projectName: null });
  }

  const hashed = hashToken(token);
  const invitation = state.invitations.find((entry) => entry.tokenHash === hashed);
  if (!invitation || invitation.status !== 'SENT' || new Date(invitation.expiresAt).getTime() < Date.now()) {
    return res.json({ valid: false, email: null, projectName: null });
  }

  const project = getProjectById(invitation.projectId);
  return res.json({ valid: true, email: invitation.email, projectName: project ? project.name : null });
});

router.post('/accept', async (req, res) => {
  const parsed = acceptInvitationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invitation acceptance payload is invalid.', fields: parsed.error.flatten().fieldErrors } });
  }

  const { token, fullName, password } = parsed.data;
  if (!isStrongPassword(password)) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Password is too weak.', fields: { password: 'Minimum 12 characters, upper/lower case, number and special char required.' } } });
  }

  const invitation = state.invitations.find((entry) => entry.tokenHash === hashToken(token));
  if (!invitation || invitation.status !== 'SENT' || new Date(invitation.expiresAt).getTime() < Date.now()) {
    return res.status(400).json({ error: { code: 'INVITATION_INVALID', message: 'This invitation link is invalid, expired, or already used.' } });
  }

  if (findUserByEmail(invitation.email)) {
    return res.status(409).json({ error: { code: 'EMAIL_IN_USE', message: 'An account already exists for this vendor email.' } });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const user = {
    id: `user_${crypto.randomUUID()}`,
    fullName,
    email: invitation.email,
    passwordHash,
    role: 'VENDOR',
    status: 'ACTIVE',
    projectScope: [invitation.projectId],
    locale: 'fr',
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    createdAt: new Date().toISOString(),
  };

  state.users.push(user);
  invitation.status = 'USED';
  invitation.usedAt = new Date().toISOString();

  const vendorRequest = {
    id: `vendorrequest_${crypto.randomUUID()}`,
    vendorId: user.id,
    status: 'DRAFT',
    projectId: invitation.projectId,
    invitationId: invitation.id,
    currentStep: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    profile: {},
    documents: [],
  };
  state.vendorRequests.push(vendorRequest);

  const accessToken = createAccessToken(user);
  const refreshToken = createRefreshToken(user);
  state.refreshTokens.push({ token: refreshToken, userId: user.id, issuedAt: new Date().toISOString() });

  createAuditLog('INVITATION_USED', { actor: user.id, invitationId: invitation.id, projectId: invitation.projectId, userId: user.id, ip: req.ip, userAgent: req.get('user-agent') });

  return res.status(201).json({ accessToken, user: getUserPublicProfile(user), request: vendorRequest });
});

router.use(authenticate);

router.get('/', requireRole('REQUESTER'), (req, res) => {
  const invitations = state.invitations.filter((entry) => entry.invitedBy === req.user.id);
  return res.json({ invitations });
});

router.post('/', requireRole('REQUESTER'), (req, res) => {
  const parsed = createInvitationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invitation payload is invalid.', fields: parsed.error.flatten().fieldErrors } });
  }

  const { email, projectId, companyHint } = parsed.data;
  const requesterCanInvite = req.user.projectScope.includes(projectId) || req.user.projectScope.includes(getProjectById(projectId)?.code);
  if (!requesterCanInvite) {
    return res.status(404).json({ error: { code: 'PROJECT_NOT_FOUND', message: 'This project is not available in your scope.' } });
  }

  const activeInvitation = state.invitations.find((entry) => entry.email.toLowerCase() === email.toLowerCase() && entry.projectId === projectId && ['SENT', 'USED'].includes(entry.status));
  if (activeInvitation) {
    return res.status(409).json({ error: { code: 'INVITATION_EXISTS', message: 'An active invitation already exists for this vendor and project.' } });
  }

  const token = generateInvitationToken();
  const invitation = {
    id: `inv_${crypto.randomUUID()}`,
    tokenHash: hashToken(token),
    email,
    vendorCompanyHint: companyHint || '',
    projectId,
    invitedBy: req.user.id,
    expiresAt: new Date(Date.now() + config.invitationExpiryDays * 24 * 60 * 60 * 1000).toISOString(),
    usedAt: null,
    revokedAt: null,
    status: 'SENT',
    createdAt: new Date().toISOString(),
  };

  state.invitations.push(invitation);
  createAuditLog('INVITATION_SENT', { actor: req.user.id, invitationId: invitation.id, email, projectId, ip: req.ip, userAgent: req.get('user-agent') });

  return res.status(201).json({ invitation: { ...invitation, token }, message: 'Invitation sent.' });
});


export default router;
