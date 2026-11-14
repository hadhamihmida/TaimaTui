import crypto from 'node:crypto';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import config from '../config.js';
import { state, findUserByEmail, createUser, createAuditLog, createPasswordResetToken, getUserPublicProfile } from '../db/store.js';
import { createAccessToken, createRefreshToken, hashToken } from '../utils/tokens.js';
import { isStrongPassword, validateEmail } from '../utils/validators.js';
import { authenticate } from '../middleware/auth.js';

const router = express.Router();

const registerSchema = z.object({
  fullName: z.string().min(2),
  email: z.string().email(),
  password: z.string().min(12),
  projectScope: z.array(z.string()).default([]),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

const resetPasswordSchema = z.object({
  token: z.string().min(8),
  password: z.string().min(12),
});

function issueTokens(res, user) {
  const accessToken = createAccessToken(user);
  const refreshToken = createRefreshToken(user);

  state.refreshTokens.push({ token: refreshToken, userId: user.id, issuedAt: new Date().toISOString() });
  res.cookie('refresh_token', refreshToken, {
    httpOnly: true,
    secure: config.nodeEnv === 'production',
    sameSite: 'strict',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  return { accessToken, refreshToken };
}

router.post('/register', async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid registration payload.', fields: parsed.error.flatten().fieldErrors } });
  }

  const { fullName, email, password, projectScope } = parsed.data;

  if (!validateEmail(email)) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Email is invalid.', fields: { email: 'Use a valid professional email.' } } });
  }

  if (!isStrongPassword(password)) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Password does not meet the security policy.', fields: { password: 'Minimum 12 characters, upper/lower case, number and special char required.' } } });
  }

  if (findUserByEmail(email)) {
    return res.status(409).json({ error: { code: 'EMAIL_IN_USE', message: 'This email is already registered.' } });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const user = createUser({
    fullName,
    email,
    passwordHash,
    role: 'REQUESTER',
    status: 'PENDING_APPROVAL',
    projectScope,
  });

  createAuditLog('USER_REGISTERED', { actor: user.id, userId: user.id, ip: req.ip, userAgent: req.get('user-agent') });

  return res.status(201).json({ user: getUserPublicProfile(user), message: 'Requester account created successfully.' });
});

router.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid login payload.', fields: parsed.error.flatten().fieldErrors } });
  }

  const user = findUserByEmail(parsed.data.email);
  if (!user) {
    return res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' } });
  }

  const isPasswordValid = await bcrypt.compare(parsed.data.password, user.passwordHash);
  if (!isPasswordValid) {
    user.failedAttempts = (user.failedAttempts || 0) + 1;
    createAuditLog('LOGIN_FAILED', { actor: user.id, userId: user.id, ip: req.ip, userAgent: req.get('user-agent') });
    return res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' } });
  }

  user.failedAttempts = 0;
  user.lastLoginAt = new Date().toISOString();

  const tokens = issueTokens(res, user);
  createAuditLog('LOGIN_SUCCESS', { actor: user.id, userId: user.id, ip: req.ip, userAgent: req.get('user-agent') });

  return res.json({ accessToken: tokens.accessToken, user: getUserPublicProfile(user) });
});

router.post('/refresh', (req, res) => {
  const refreshToken = req.cookies.refresh_token;
  if (!refreshToken) {
    return res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'No refresh token was provided.' } });
  }

  try {
    const payload = jwt.verify(refreshToken, config.refreshSecret);
    const user = state.users.find((entry) => entry.id === payload.sub);
    if (!user) {
      return res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Invalid refresh token.' } });
    }

    const tokens = issueTokens(res, user);
    return res.json({ accessToken: tokens.accessToken, user: getUserPublicProfile(user) });
  } catch (error) {
    return res.status(401).json({ error: { code: 'INVALID_TOKEN', message: 'Your session has expired.' } });
  }
});

router.post('/logout', (req, res) => {
  const refreshToken = req.cookies.refresh_token;
  if (refreshToken) {
    state.refreshTokens = state.refreshTokens.filter((entry) => entry.token !== refreshToken);
  }

  res.clearCookie('refresh_token');
  return res.json({ success: true });
});

router.get('/me', authenticate, (req, res) => {
  return res.json({ user: getUserPublicProfile(req.user) });
});

router.post('/forgot-password', (req, res) => {
  const email = String(req.body.email || '').trim();
  if (!validateEmail(email)) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Email is invalid.', fields: { email: 'Please provide a valid email address.' } } });
  }

  const user = findUserByEmail(email);
  if (!user) {
    return res.status(200).json({ message: 'If the account exists, a reset email has been sent.' });
  }

  const rawToken = crypto.randomUUID();
  const tokenHash = hashToken(rawToken);
  createPasswordResetToken(user.email, tokenHash, new Date(Date.now() + 30 * 60 * 1000).toISOString());

  return res.status(200).json({ message: 'If the account exists, a reset email has been sent.' });
});

router.post('/reset-password', async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Reset payload is invalid.', fields: parsed.error.flatten().fieldErrors } });
  }

  const { token, password } = parsed.data;
  const tokenHash = hashToken(token);
  const resetEntry = state.passwordResetTokens.find((entry) => entry.tokenHash === tokenHash && entry.expiresAt > new Date().toISOString());
  if (!resetEntry) {
    return res.status(400).json({ error: { code: 'INVALID_TOKEN', message: 'This password reset link is invalid or expired.' } });
  }

  const user = findUserByEmail(resetEntry.email);
  if (!user) {
    return res.status(400).json({ error: { code: 'INVALID_TOKEN', message: 'This password reset link is invalid or expired.' } });
  }

  if (!isStrongPassword(password)) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Password does not meet the security policy.', fields: { password: 'Minimum 12 characters, upper/lower case, number and special char required.' } } });
  }

  user.passwordHash = await bcrypt.hash(password, 12);
  state.passwordResetTokens = state.passwordResetTokens.filter((entry) => entry.id !== resetEntry.id);
  return res.json({ message: 'Password was updated successfully.' });
});

export default router;
