import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import config from '../config.js';

export function createAccessToken(user) {
  const role = (user.role || '').toLowerCase();
  return jwt.sign(
    { sub: user.id, role, email: user.email },
    config.jwt.accessSecret,
    { expiresIn: config.jwt.accessTtl || '15m' }
  );
}

export function createRefreshToken(user) {
  const role = (user.role || '').toLowerCase();
  return jwt.sign(
    { sub: user.id, role, type: 'refresh', nonce: crypto.randomUUID() },
    config.jwt.refreshSecret,
    { expiresIn: `${config.jwt.refreshTtlDays || 7}d` }
  );
}

export function hashToken(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function generateInvitationToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function maskIban(iban) {
  if (!iban) return '';
  const cleaned = String(iban).replace(/\s+/g, '').toUpperCase();
  if (cleaned.length < 8) return '****';
  const prefix = cleaned.slice(0, 4);
  const suffix = cleaned.slice(-4);
  return `${prefix} **** **** ${suffix}`;
}
