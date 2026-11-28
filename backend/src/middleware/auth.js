import jwt from 'jsonwebtoken';
import config from '../config.js';
import { findUserById, createAuditLog } from '../db/mysql.js';

export function getAuthToken(req) {
  const bearer = req.headers.authorization || '';
  if (bearer.startsWith('Bearer ')) {
    return bearer.replace('Bearer ', '').trim();
  }

  return req.cookies?.access_token || null;
}

export async function authenticate(req, res, next) {
  const token = getAuthToken(req);

  if (!token) {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Authentification requise.' },
    });
  }

  try {
    const payload = jwt.verify(token, config.jwt.accessSecret);
    const user = await findUserById(payload.sub);

    if (!user) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Utilisateur introuvable.' },
      });
    }

    if (user.status === 'LOCKED' || user.status === 'DISABLED') {
      return res.status(401).json({
        error: { code: 'ACCOUNT_DISABLED', message: 'Ce compte est inactif ou verrouillé.' },
      });
    }

    req.user = user;
    return next();
  } catch (error) {
    return res.status(401).json({
      error: { code: 'INVALID_TOKEN', message: 'Votre session a expiré ou le jeton est invalide.' },
    });
  }
}

export function requireRole(...roles) {
  const normalizedRoles = roles.map((r) => r.toLowerCase());

  return async (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Authentification requise.' },
      });
    }

    const userRole = (req.user.role || '').toLowerCase();
    if (!normalizedRoles.includes(userRole)) {
      await createAuditLog({
        action: 'UNAUTHORIZED_ROLE_ACCESS_ATTEMPT',
        performedBy: req.user.id,
        newData: { attemptedRoles: roles, userRole, path: req.originalUrl },
        ip: req.ip,
        userAgent: req.get('user-agent'),
      });

      // Les routes admin renvoient 404 (non-divulgation) ; les autres renvoient 403 (FORBIDDEN)
      if (normalizedRoles.includes('admin')) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Ressource introuvable.' },
        });
      }

      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Accès non autorisé pour ce rôle.' },
      });
    }

    return next();
  };
}
