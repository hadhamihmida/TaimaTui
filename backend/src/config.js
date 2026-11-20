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
  jwtSecret: process.env.JWT_SECRET || process.env.JWT_ACCESS_SECRET || 'taima-jwt-access-secret-default-change-me',
  refreshSecret: process.env.REFRESH_SECRET || process.env.JWT_REFRESH_SECRET || 'taima-jwt-refresh-secret-default-change-me',
  invitationExpiryDays: Number(process.env.INVITATION_EXPIRY_DAYS || process.env.INVITATION_TTL_DAYS || 7),
  sessionTimeoutMinutes: Number(process.env.SESSION_TIMEOUT_MINUTES || 15),
  fileSizeLimit: Number(process.env.FILE_SIZE_LIMIT || 5 * 1024 * 1024),
  corsOrigins: process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',').map((s) => s.trim())
    : ['http://localhost:3000', 'http://127.0.0.1:3000'],

  db: {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'taimaProjet',
  },

  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET || 'taima-jwt-access-secret-default-change-me',
    refreshSecret: process.env.JWT_REFRESH_SECRET || process.env.REFRESH_SECRET || 'taima-jwt-refresh-secret-default-change-me',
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

  agent: {
    email: process.env.AGENT_EMAIL || 'agent@taima.local',
    password: process.env.AGENT_PASSWORD || 'AgentPass!2026Secure',
  },

  manager: {
    email: process.env.MANAGER_EMAIL || 'manager@taima.local',
    password: process.env.MANAGER_PASSWORD || 'ManagerPass!2026Secure',
  },

  erp: {
    mode: process.env.ERP_MODE || 'mock',
    mockFailRate: Number(process.env.ERP_MOCK_FAIL_RATE || 0),
    url: process.env.ERP_URL || '',
    token: process.env.ERP_TOKEN || '',
  },

  duplicateThreshold: Number(process.env.DUPLICATE_THRESHOLD || 0.85),

  aiEngineUrl: process.env.AI_ENGINE_URL || 'http://localhost:8000',
};

export default config;
