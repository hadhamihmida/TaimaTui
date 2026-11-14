import jwt from 'jsonwebtoken';
import config from '../config.js';
import { state } from '../db/store.js';

export function getAuthToken(req) {
  const bearer = req.headers.authorization || '';
  if (bearer.startsWith('Bearer ')) {
    return bearer.replace('Bearer ', '').trim();
  }

  return req.cookies?.access_token || null;
}

export function authenticate(req, res, next) {
  const token = getAuthToken(req);

  if (!token) {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Authentication is required.' },
    });
  }

  try {
    const payload = jwt.verify(token, config.jwtSecret);
    const user = state.users.find((entry) => entry.id === payload.sub);

    if (!user) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Authentication is required.' },
      });
    }

    req.user = user;
    return next();
  } catch (error) {
    return res.status(401).json({
      error: { code: 'INVALID_TOKEN', message: 'Your session has expired.' },
    });
  }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Authentication is required.' },
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'You are not allowed to access this resource.' },
      });
    }

    return next();
  };
}
