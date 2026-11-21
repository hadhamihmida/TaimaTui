import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import config from './config.js';

import authRoutes from './routes/auth.js';
import invitationRoutes from './routes/invitations.js';
import vendorRoutes from './routes/vendor.js';
import requesterRoutes from './routes/requester.js';
import adminRoutes from './routes/admin.js';
import agentRoutes from './routes/agent.js';
import managerRoutes from './routes/manager.js';
import notificationRoutes from './routes/notifications.js';
import commentsRoutes from './routes/comments.js';

const app = express();

app.use(
  helmet({
    contentSecurityPolicy: false, // Permet le développement React avec Vite
  })
);

app.use(
  cors({
    origin: config.corsOrigins,
    credentials: true,
  })
);

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

if (config.nodeEnv !== 'test') {
  app.use(morgan('dev'));
}

app.get('/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// Routes API v1
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/invitations', invitationRoutes);
app.use('/api/v1/vendor', vendorRoutes);
app.use('/api/v1/requester', requesterRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/agent', agentRoutes);
app.use('/api/v1/manager', managerRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/api/v1/comments', commentsRoutes);

// Gestionnaire d'erreurs global
app.use((err, req, res, next) => {
  const statusCode = err.statusCode || (err.status ? err.status : 500);
  console.error(`[ERREUR GLOBALE] ${err.message}`, err.stack);
  res.status(statusCode).json({
    error: {
      code: err.code || 'INTERNAL_SERVER_ERROR',
      message: err.message || 'Une erreur inattendue est survenue.',
      fields: err.fields || undefined,
      missing: err.missing || undefined,
    },
  });
});

export default app;
