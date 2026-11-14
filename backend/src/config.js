import dotenv from 'dotenv';

dotenv.config();

export default {
  port: Number(process.env.PORT || 5000),
  appUrl: process.env.APP_URL || 'http://localhost:3000',
  jwtSecret: process.env.JWT_SECRET || 'development-secret',
  refreshSecret: process.env.REFRESH_SECRET || 'development-refresh-secret',
  nodeEnv: process.env.NODE_ENV || 'development',
  invitationExpiryDays: Number(process.env.INVITATION_EXPIRY_DAYS || 7),
  sessionTimeoutMinutes: Number(process.env.SESSION_TIMEOUT_MINUTES || 15),
  fileSizeLimit: Number(process.env.FILE_SIZE_LIMIT || 5 * 1024 * 1024),
};
