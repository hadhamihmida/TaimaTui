import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import config from '../config.js';

export function createAccessToken(user) {
  return jwt.sign({ sub: user.id, role: user.role, email: user.email }, config.jwtSecret, { expiresIn: '15m' });
}

export function createRefreshToken(user) {
  return jwt.sign({ sub: user.id, role: user.role, type: 'refresh' }, config.refreshSecret, { expiresIn: '7d' });
}

export function hashToken(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function generateInvitationToken() {
  return crypto.randomBytes(32).toString('base64url');
}
