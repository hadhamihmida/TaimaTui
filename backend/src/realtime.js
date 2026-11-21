import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import config from './config.js';
import { findUserById, getUserProjectIds } from './db/mysql.js';

let ioInstance = null;

/**
 * Initialise le serveur temps réel Socket.IO
 * Authentifie les connexions via JWT et gère les salles de façon autonome côté serveur.
 */
export function initRealtime(httpServer) {
  const io = new Server(httpServer, {
    cors: {
      origin: config.corsOrigins,
      credentials: true,
    },
    pingInterval: 25000,
    pingTimeout: 20000,
  });

  // Middleware d'authentification du socket
  io.use(async (socket, next) => {
    try {
      let token = socket.handshake.auth?.token;
      if (!token && socket.handshake.headers?.authorization) {
        const parts = socket.handshake.headers.authorization.split(' ');
        if (parts.length === 2 && parts[0] === 'Bearer') {
          token = parts[1];
        }
      }

      if (!token && socket.handshake.headers?.cookie) {
        // Extraction depuis les cookies si transmis
        const match = socket.handshake.headers.cookie.match(/accessToken=([^;]+)/);
        if (match) token = match[1];
      }

      if (!token) {
        return next(new Error('AUTHENTICATION_REQUIRED: Jeton manquant'));
      }

      let payload;
      try {
        payload = jwt.verify(token, config.jwt.accessSecret);
      } catch (_err) {
        return next(new Error('INVALID_TOKEN: Jeton expiré ou invalide'));
      }

      const userId = payload.userId || payload.sub || payload.id;
      const user = await findUserById(userId);
      if (!user) {
        return next(new Error('USER_NOT_FOUND: Utilisateur introuvable'));
      }

      if (user.status !== 'ACTIVE') {
        return next(new Error('ACCOUNT_INACTIVE: Compte suspendu ou en attente'));
      }

      const projectIds = await getUserProjectIds(user.id);

      // Données de session attachées au socket
      socket.user = {
        id: user.id,
        email: user.email,
        role: user.role,
        fullName: user.full_name,
        projectIds,
      };

      next();
    } catch (err) {
      next(new Error(`AUTH_ERROR: ${err.message}`));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.user;
    if (!user) return;

    // Le serveur décide lui-même des salles — le client ne choisit jamais ses salles
    socket.join(`user:${user.id}`);
    socket.join(`role:${user.role}`);

    for (const projId of user.projectIds || []) {
      socket.join(`project:${projId}`);
    }

    // Le client ne peut pas émettre de demande d'adhésion à des salles
    socket.on('disconnect', (_reason) => {
      // Nettoyage géré par Socket.IO
    });
  });

  ioInstance = io;
  return io;
}

/**
 * Récupère l'instance Socket.IO active
 */
export function getIO() {
  return ioInstance;
}

/**
 * Émet un événement à une ou plusieurs salles de manière sécurisée.
 * RÈGLE STRICTE : Les messages ne contiennent QUE des identifiants (dossier, projet, version, action, horodatage).
 * JAMAIS d'IBAN, de commentaire interne ou de niveau de risque dans un message temps réel.
 */
export function emitToRooms(rooms, event, payload = {}) {
  if (!ioInstance) return;

  // Filtrage strict du payload pour garantir la non-divulgation
  const safePayload = {
    action: payload.action || 'NOTIFY',
    entityType: payload.entityType || 'request',
    requestId: payload.requestId || null,
    projectId: payload.projectId || null,
    version: payload.version !== undefined ? payload.version : null,
    commentId: payload.commentId || null,
    invitationId: payload.invitationId || null,
    timestamp: payload.timestamp || new Date().toISOString(),
  };

  const roomList = Array.isArray(rooms) ? rooms : [rooms];
  for (const room of roomList) {
    if (room) {
      ioInstance.to(room).emit(event, safePayload);
    }
  }
}

export function emitToUser(userId, event, payload = {}) {
  emitToRooms(`user:${userId}`, event, payload);
}

export function emitToRole(role, event, payload = {}) {
  emitToRooms(`role:${role}`, event, payload);
}

export function emitToProject(projectId, event, payload = {}) {
  emitToRooms(`project:${projectId}`, event, payload);
}
