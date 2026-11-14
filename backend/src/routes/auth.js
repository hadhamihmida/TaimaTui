import crypto from 'node:crypto';
import express from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import config from '../config.js';
import {
  findUserByEmail,
  findUserById,
  createUser,
  updateUser,
  getUserPublicProfile,
  createAuditLog,
  saveRefreshToken,
  findRefreshTokenByHash,
  revokeRefreshToken,
  revokeAllUserRefreshTokens,
  createPasswordResetToken,
  findPasswordResetToken,
  markPasswordResetUsed,
} from '../db/mysql.js';
import { createAccessToken, createRefreshToken, hashToken } from '../utils/tokens.js';
import { isStrongPassword, validateEmail } from '../utils/validators.js';
import { authenticate } from '../middleware/auth.js';
import { sendPasswordResetEmail } from '../services/mailer.js';

const router = express.Router();

const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Trop de tentatives, veuillez patienter avant de réessayer.',
    },
  },
});

router.use(authRateLimiter);

const registerSchema = z.object({
  fullName: z.string().min(2, 'Le nom complet doit comporter au moins 2 caractères.'),
  email: z.string().email('Format d\'adresse email invalide.'),
  password: z.string().min(12, 'Le mot de passe doit comporter au moins 12 caractères.'),
  projectScope: z.array(z.string()).min(1, 'Veuillez sélectionner au moins un projet.'),
  phone: z.string().optional(),
});

const loginSchema = z.object({
  email: z.string().email('Format d\'adresse email invalide.'),
  password: z.string().min(1, 'Le mot de passe est obligatoire.'),
});

const resetPasswordSchema = z.object({
  token: z.string().min(10, 'Jeton de réinitialisation invalide.'),
  password: z.string().min(12, 'Le nouveau mot de passe doit comporter au moins 12 caractères.'),
});

async function issueTokens(res, user, req) {
  const accessToken = createAccessToken(user);
  const refreshToken = createRefreshToken(user);
  const tokenHash = hashToken(refreshToken);

  const expiresAt = new Date(Date.now() + (config.jwt.refreshTtlDays || 7) * 24 * 60 * 60 * 1000);
  await saveRefreshToken({
    userId: user.id,
    tokenHash,
    expiresAt,
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  res.cookie('refresh_token', refreshToken, {
    httpOnly: true,
    secure: config.nodeEnv === 'production',
    sameSite: 'strict',
    maxAge: (config.jwt.refreshTtlDays || 7) * 24 * 60 * 60 * 1000,
  });

  return { accessToken, refreshToken };
}

// -----------------------------------------------------------
// POST /api/v1/auth/register (Requester)
// -----------------------------------------------------------
router.post('/register', async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Données d\'inscription invalides.',
        fields: parsed.error.flatten().fieldErrors,
      },
    });
  }

  const { fullName, email, password, projectScope, phone } = parsed.data;

  if (!validateEmail(email)) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Format d\'adresse email invalide.',
        fields: { email: 'Veuillez saisir une adresse email professionnelle valide.' },
      },
    });
  }

  if (!isStrongPassword(password)) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Le mot de passe ne respecte pas la politique de sécurité.',
        fields: {
          password: 'Au moins 12 caractères avec majuscule, minuscule, chiffre et symbole.',
        },
      },
    });
  }

  const existing = await findUserByEmail(email);
  if (existing) {
    return res.status(409).json({
      error: {
        code: 'EMAIL_IN_USE',
        message: 'Cette adresse e-mail est déjà associée à un compte.',
      },
    });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const user = await createUser({
    email,
    passwordHash,
    role: 'requester',
    fullName,
    phone: phone || null,
    status: 'PENDING_APPROVAL',
    locale: 'fr',
    projectScope,
  });

  await createAuditLog({
    action: 'USER_REGISTERED',
    performedBy: user.id,
    newData: { userId: user.id, email: user.email, role: 'requester', status: 'PENDING_APPROVAL' },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.status(201).json({
    user: getUserPublicProfile(user),
    message: 'Votre compte Demandeur a été créé et est en attente d\'activation par un administrateur.',
  });
});

// -----------------------------------------------------------
// POST /api/v1/auth/login
// -----------------------------------------------------------
router.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Identifiants invalides.',
        fields: parsed.error.flatten().fieldErrors,
      },
    });
  }

  const email = parsed.data.email.trim().toLowerCase();
  const password = parsed.data.password;

  const user = await findUserByEmail(email);
  if (!user) {
    return res.status(401).json({
      error: { code: 'INVALID_CREDENTIALS', message: 'Identifiants invalides.' },
    });
  }

  // Vérification de verrouillage temporaire (15 min)
  if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    const remainingMin = Math.ceil((new Date(user.locked_until).getTime() - Date.now()) / 60000);
    return res.status(401).json({
      error: {
        code: 'ACCOUNT_LOCKED',
        message: `Compte temporairement verrouillé. Veuillez réessayer dans ${remainingMin} minute(s).`,
      },
    });
  }

  const match = await bcrypt.compare(password, user.password_hash);
  if (!match) {
    const attempts = (user.failed_attempts || 0) + 1;
    let lockedUntil = null;
    if (attempts >= 5) {
      lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
    }

    await updateUser(user.id, {
      failed_attempts: attempts >= 5 ? 0 : attempts,
      locked_until: lockedUntil,
    });

    await createAuditLog({
      action: 'LOGIN_FAILED',
      performedBy: user.id,
      oldData: { email },
      newData: { attempts, locked: !!lockedUntil },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });

    return res.status(401).json({
      error: { code: 'INVALID_CREDENTIALS', message: 'Identifiants invalides.' },
    });
  }

  // Statut du compte
  if (user.status === 'PENDING_APPROVAL') {
    return res.status(403).json({
      error: {
        code: 'ACCOUNT_PENDING_APPROVAL',
        message: 'Votre compte est en cours de validation par un administrateur. Vous recevrez une notification par email dès son activation.',
      },
    });
  }

  if (user.status === 'DISABLED' || user.status === 'LOCKED') {
    return res.status(403).json({
      error: {
        code: 'ACCOUNT_INACTIVE',
        message: 'Votre compte a été désactivé. Veuillez contacter un administrateur.',
      },
    });
  }

  // Connexion réussie : remise à zéro des échecs
  await updateUser(user.id, {
    failed_attempts: 0,
    locked_until: null,
    last_login_at: new Date(),
  });

  const updatedUser = await findUserById(user.id);
  const { accessToken } = await issueTokens(res, updatedUser, req);

  await createAuditLog({
    action: 'LOGIN_SUCCESS',
    performedBy: user.id,
    newData: { email: user.email, role: user.role },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.json({
    accessToken,
    user: getUserPublicProfile(updatedUser),
  });
});

// -----------------------------------------------------------
// POST /api/v1/auth/refresh (Rotation)
// -----------------------------------------------------------
router.post('/refresh', async (req, res) => {
  const rawRefreshToken = req.cookies.refresh_token;
  if (!rawRefreshToken) {
    return res.status(401).json({
      error: { code: 'INVALID_TOKEN', message: 'Session expirée ou absente.' },
    });
  }

  const tokenHash = hashToken(rawRefreshToken);
  const tokenEntry = await findRefreshTokenByHash(tokenHash);

  if (!tokenEntry) {
    res.clearCookie('refresh_token');
    return res.status(401).json({
      error: { code: 'INVALID_TOKEN', message: 'Jeton de rafraîchissement invalide ou révoqué.' },
    });
  }

  const user = await findUserById(tokenEntry.user_id);
  if (!user || user.status !== 'ACTIVE') {
    res.clearCookie('refresh_token');
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Compte inactif.' },
    });
  }

  // Révocation de l'ancien jeton (rotation)
  const newRefreshToken = createRefreshToken(user);
  const newTokenHash = hashToken(newRefreshToken);
  const newExpiresAt = new Date(Date.now() + (config.jwt.refreshTtlDays || 7) * 24 * 60 * 60 * 1000);

  const newId = `rt_${crypto.randomUUID()}`;
  await saveRefreshToken({
    id: newId,
    userId: user.id,
    tokenHash: newTokenHash,
    expiresAt: newExpiresAt,
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  await revokeRefreshToken(tokenHash, newId);

  res.cookie('refresh_token', newRefreshToken, {
    httpOnly: true,
    secure: config.nodeEnv === 'production',
    sameSite: 'strict',
    maxAge: (config.jwt.refreshTtlDays || 7) * 24 * 60 * 60 * 1000,
  });

  const accessToken = createAccessToken(user);

  return res.json({
    accessToken,
    user: getUserPublicProfile(user),
  });
});

// -----------------------------------------------------------
// POST /api/v1/auth/logout
// -----------------------------------------------------------
router.post('/logout', async (req, res) => {
  const rawRefreshToken = req.cookies.refresh_token;
  if (rawRefreshToken) {
    const tokenHash = hashToken(rawRefreshToken);
    await revokeRefreshToken(tokenHash);
  }

  res.clearCookie('refresh_token');
  return res.json({ success: true, message: 'Déconnexion réussie.' });
});

// -----------------------------------------------------------
// GET /api/v1/auth/me
// -----------------------------------------------------------
router.get('/me', authenticate, async (req, res) => {
  return res.json({ user: getUserPublicProfile(req.user) });
});

// -----------------------------------------------------------
// POST /api/v1/auth/forgot-password
// -----------------------------------------------------------
router.post('/forgot-password', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!validateEmail(email)) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Format d\'adresse email invalide.',
        fields: { email: 'Veuillez saisir une adresse valide.' },
      },
    });
  }

  const user = await findUserByEmail(email);
  if (user && user.status === 'ACTIVE') {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

    await createPasswordResetToken({
      userId: user.id,
      tokenHash,
      expiresAt,
    });

    const resetUrl = `${config.appUrl}/reset-password?token=${rawToken}`;
    try {
      await sendPasswordResetEmail({
        to: user.email,
        resetUrl,
        locale: user.locale || 'fr',
      });
    } catch (err) {
      console.error('Erreur envoi reset email:', err.message);
    }

    await createAuditLog({
      action: 'PASSWORD_RESET_REQUESTED',
      performedBy: user.id,
      newData: { email: user.email },
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
  }

  // Toujours répondre génériquement pour éviter la détection de comptes
  return res.json({
    message: 'Si cette adresse correspond à un compte actif, un lien de réinitialisation vous a été envoyé.',
  });
});

// -----------------------------------------------------------
// POST /api/v1/auth/reset-password
// -----------------------------------------------------------
router.post('/reset-password', async (req, res) => {
  const parsed = resetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Données de réinitialisation invalides.',
        fields: parsed.error.flatten().fieldErrors,
      },
    });
  }

  const { token, password } = parsed.data;
  const tokenHash = hashToken(token);

  const resetRecord = await findPasswordResetToken(tokenHash);
  if (!resetRecord) {
    return res.status(400).json({
      error: {
        code: 'INVALID_TOKEN',
        message: 'Ce lien de réinitialisation est invalide ou a expiré.',
      },
    });
  }

  if (!isStrongPassword(password)) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Le mot de passe ne respecte pas les critères de sécurité.',
        fields: {
          password: 'Au moins 12 caractères avec majuscule, minuscule, chiffre et symbole.',
        },
      },
    });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  await updateUser(resetRecord.user_id, { password_hash: passwordHash });
  await markPasswordResetUsed(resetRecord.id);
  await revokeAllUserRefreshTokens(resetRecord.user_id);

  await createAuditLog({
    action: 'PASSWORD_RESET_COMPLETED',
    performedBy: resetRecord.user_id,
    newData: { userId: resetRecord.user_id },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  return res.json({ message: 'Votre mot de passe a été mis à jour avec succès. Vous pouvez vous connecter.' });
});

export default router;
