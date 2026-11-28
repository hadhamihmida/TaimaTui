import express from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import crypto from 'node:crypto';
import { pool, getVendorRequestById, createAuditLog } from '../db/mysql.js';
import { authenticate } from '../middleware/auth.js';
import { emitToRooms } from '../realtime.js';

const router = express.Router();

// Limitation du débit pour les commentaires (30 commentaires par tranche de 5 minutes par IP/User)
const commentRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 40,
  message: {
    error: {
      code: 'TOO_MANY_COMMENTS',
      message: 'Trop de messages envoyés en peu de temps. Veuillez patienter.',
    },
  },
});

function escapeHtml(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

const createCommentSchema = z.object({
  content: z
    .string()
    .min(1, 'Le message ne peut pas être vide.')
    .max(2000, 'Le message ne peut pas dépasser 2000 caractères.'),
  visibility: z.enum(['EXTERNAL', 'INTERNAL']).optional().default('EXTERNAL'),
  parentId: z.string().nullable().optional(),
  documentId: z.string().nullable().optional(),
});

// -----------------------------------------------------------
// GET /api/v1/comments/requests/:requestId
// -----------------------------------------------------------
router.get('/requests/:requestId', authenticate, async (req, res) => {
  const { requestId } = req.params;

  const request = await getVendorRequestById(requestId);
  if (!request) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' },
    });
  }

  const role = req.user.role;
  const userScope = req.user.projectScope || [];

  // Contrôles d'habilitation
  if (role === 'vendor') {
    if (request.vendor_user_id !== req.user.id) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' },
      });
    }
  } else if (role === 'requester') {
    if (!userScope.includes(request.project_id) && !userScope.includes(request.project_code)) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Dossier hors de votre périmètre.' },
      });
    }
  }

  // Filtrage de la visibilité imposé par le serveur
  let querySql = `
    SELECT c.id, c.vendor_request_id, c.author_id, c.author_role, c.content,
           c.visibility, c.parent_id, c.document_id, c.created_at,
           u.full_name as author_name, u.email as author_email
    FROM request_comments c
    JOIN users u ON c.author_id = u.id
    WHERE c.vendor_request_id = ?
  `;
  const params = [requestId];

  // Le fournisseur et le demandeur ne voient QUE les commentaires EXTERNAL
  if (role === 'vendor' || role === 'requester') {
    querySql += ` AND c.visibility = 'EXTERNAL'`;
  }

  querySql += ` ORDER BY c.created_at ASC`;

  const [rows] = await pool.query(querySql, params);

  const comments = rows.map((r) => ({
    id: r.id,
    requestId: r.vendor_request_id,
    author_id: r.author_id,
    author_name: r.author_name || 'Utilisateur',
    author_email: r.author_email,
    author_role: r.author_role,
    author: {
      id: r.author_id,
      name: r.author_name || 'Utilisateur',
      email: r.author_email,
      role: r.author_role,
    },
    content: r.content,
    visibility: r.visibility,
    parentId: r.parent_id,
    parent_id: r.parent_id,
    documentId: r.document_id,
    document_id: r.document_id,
    createdAt: r.created_at,
    created_at: r.created_at,
    isMe: r.author_id === req.user.id,
  }));

  return res.json({ comments });
});

// -----------------------------------------------------------
// POST /api/v1/comments/requests/:requestId
// -----------------------------------------------------------
router.post('/requests/:requestId', authenticate, commentRateLimiter, async (req, res) => {
  const { requestId } = req.params;

  const request = await getVendorRequestById(requestId);
  if (!request) {
    return res.status(404).json({
      error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' },
    });
  }

  const role = req.user.role;
  const userScope = req.user.projectScope || [];

  // Contrôles d'habilitation
  if (role === 'vendor') {
    if (request.vendor_user_id !== req.user.id) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Dossier introuvable.' },
      });
    }
    // Dossier clos : plus de commentaire fournisseur
    if (['APPROVED', 'REJECTED'].includes(request.status)) {
      return res.status(400).json({
        error: { code: 'REQUEST_CLOSED', message: 'Ce dossier est clôturé, aucun nouveau message ne peut être déposé.' },
      });
    }
  } else if (role === 'requester') {
    if (!userScope.includes(request.project_id) && !userScope.includes(request.project_code)) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Dossier hors de votre périmètre.' },
      });
    }
  }

  const parsed = createCommentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: parsed.error.errors[0]?.message || 'Données invalides.' },
    });
  }

  let { content, visibility, parentId, documentId } = parsed.data;

  // Le serveur impose la visibilité : un Fournisseur ou un Demandeur ne peut JAMAIS créer de commentaire INTERNAL
  if (role === 'vendor' || role === 'requester') {
    visibility = 'EXTERNAL';
  }

  // Échappement anti-XSS
  const sanitizedContent = escapeHtml(content.trim());
  const commentId = `comm_${crypto.randomUUID()}`;

  await pool.query(
    `INSERT INTO request_comments (
       id, vendor_request_id, author_id, author_role, content, visibility, parent_id, document_id, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [commentId, requestId, req.user.id, role, sanitizedContent, visibility, parentId || null, documentId || null]
  );

  // Audit sans recopier le texte intégral sensible
  await createAuditLog({
    action: 'COMMENT_CREATED',
    performedBy: req.user.id,
    vendorRequestId: requestId,
    newData: { commentId, visibility, authorRole: role, documentId: documentId || null },
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });

  // Diffusion temps réel selon la visibilité
  if (visibility === 'INTERNAL') {
    // Uniquement pour Agent, Manager et Admin
    emitToRooms(['role:agent', 'role:manager', 'role:admin'], 'comment:new', {
      action: 'COMMENT_NEW',
      entityType: 'comment',
      requestId,
      commentId,
      visibility: 'INTERNAL',
    });
  } else {
    // Visible par tout le projet, le fournisseur et les équipes d'instruction
    emitToRooms(
      [`project:${request.project_id}`, `user:${request.vendor_user_id}`, 'role:agent', 'role:manager', 'role:admin'],
      'comment:new',
      {
        action: 'COMMENT_NEW',
        entityType: 'comment',
        requestId,
        commentId,
        visibility: 'EXTERNAL',
      }
    );
  }

  // Notification temps réel dédiée aux Managers
  emitToRooms(['role:manager', 'manager'], 'manager:comment_added', {
    action: 'COMMENT_ADDED',
    requestId,
    commentId,
    visibility,
    timestamp: new Date().toISOString(),
  });

  return res.status(201).json({
    message: 'Message envoyé avec succès.',
    comment: {
      id: commentId,
      requestId,
      author_id: req.user.id,
      author_name: req.user.full_name,
      author_email: req.user.email,
      author_role: role,
      author: {
        id: req.user.id,
        name: req.user.full_name,
        email: req.user.email,
        role,
      },
      content: sanitizedContent,
      visibility,
      parentId: parentId || null,
      parent_id: parentId || null,
      documentId: documentId || null,
      document_id: documentId || null,
      createdAt: new Date().toISOString(),
      created_at: new Date().toISOString(),
      isMe: true,
    },
  });
});

export default router;
