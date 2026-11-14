import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 5000),
  appUrl: process.env.APP_URL || 'http://localhost:3000',
  corsOrigins: process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',').map((s) => s.trim())
    : ['http://localhost:3000'],

  db: {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'taimaProjet',
  },

  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET || 'taima-jwt-access-secret-default-change-me',
    refreshSecret: process.env.JWT_REFRESH_SECRET || 'taima-jwt-refresh-secret-default-change-me',
    accessTtl: process.env.JWT_ACCESS_TTL || '15m',
    refreshTtlDays: Number(process.env.REFRESH_TTL_DAYS || 7),
  },

  invitationTtlDays: Number(process.env.INVITATION_TTL_DAYS || 7),
  upload: {
    dir: path.resolve(__dirname, '..', process.env.UPLOAD_DIR || './storage/documents'),
    maxMb: Number(process.env.UPLOAD_MAX_MB || 5),
  },

  mail: {
    transport: process.env.MAIL_TRANSPORT || 'console',
    smtpHost: process.env.SMTP_HOST || '',
    smtpPort: Number(process.env.SMTP_PORT || 587),
    smtpUser: process.env.SMTP_USER || '',
    smtpPass: process.env.SMTP_PASS || '',
    mailFrom: process.env.MAIL_FROM || 'no-reply@taima.local',
  },

  admin: {
    email: process.env.ADMIN_EMAIL || 'admin@taima.local',
    password: process.env.ADMIN_PASSWORD || 'AdminPass!2026Secure',
  },

  aiEngineUrl: process.env.AI_ENGINE_URL || 'http://localhost:8000',
};

export default config;
