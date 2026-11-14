export const state = {
  projects: [
    { id: 'project-western', code: 'WESTERN', name: 'Western', countries: ['FR', 'BE', 'NL'], isActive: true },
    { id: 'project-nordic', code: 'NORDIC', name: 'Nordic', countries: ['SE', 'NO', 'DK', 'FI'], isActive: true },
    { id: 'project-tgbst', code: 'TGBST', name: 'TGBST', countries: ['TN'], isActive: true },
  ],
  users: [],
  invitations: [],
  vendorRequests: [],
  auditLogs: [],
  passwordResetTokens: [],
  refreshTokens: [],
};

export function resetStore() {
  state.projects = [
    { id: 'project-western', code: 'WESTERN', name: 'Western', countries: ['FR', 'BE', 'NL'], isActive: true },
    { id: 'project-nordic', code: 'NORDIC', name: 'Nordic', countries: ['SE', 'NO', 'DK', 'FI'], isActive: true },
    { id: 'project-tgbst', code: 'TGBST', name: 'TGBST', countries: ['TN'], isActive: true },
  ];
  state.users = [];
  state.invitations = [];
  state.vendorRequests = [];
  state.auditLogs = [];
  state.passwordResetTokens = [];
  state.refreshTokens = [];
}

export const createId = (prefix = 'id') => `${prefix}_${Math.random().toString(36).slice(2, 10)}`;

export function findUserByEmail(email) {
  return state.users.find((user) => user.email.toLowerCase() === String(email).toLowerCase());
}

export function createUser(payload) {
  const user = {
    id: createId('user'),
    fullName: payload.fullName,
    email: payload.email,
    passwordHash: payload.passwordHash,
    role: payload.role,
    status: payload.status,
    projectScope: payload.projectScope || [],
    locale: payload.locale || 'fr',
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    createdAt: new Date().toISOString(),
  };

  state.users.push(user);
  return user;
}

export function createAuditLog(action, details = {}) {
  const log = {
    id: createId('audit'),
    action,
    performedAt: new Date().toISOString(),
    ...details,
  };

  state.auditLogs.push(log);
  return log;
}

export function createPasswordResetToken(email, tokenHash, expiresAt) {
  const entry = { id: createId('reset'), email, tokenHash, expiresAt, createdAt: new Date().toISOString() };
  state.passwordResetTokens.push(entry);
  return entry;
}

export function getUserPublicProfile(user) {
  if (!user) return null;

  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    status: user.status,
    projectScope: user.projectScope,
    locale: user.locale,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };
}
