/**
 * @deprecated OBSOLÈTE (Phase 1)
 * Le stockage en mémoire a été intégralement migré vers MySQL (backend/src/db/mysql.js).
 * Toutes les routes applicatives (auth, invitations, vendor, requester, admin) utilisent désormais le pool MySQL.
 * Ce fichier est isolé uniquement pour compatibilité de tests unitaires mockés.
 */

export const state = {
  projects: [],
  users: [],
  invitations: [],
  vendorRequests: [],
  auditLogs: [],
  passwordResetTokens: [],
  refreshTokens: [],
};

export function resetStore() {
  state.projects = [];
  state.users = [];
  state.invitations = [];
  state.vendorRequests = [];
  state.auditLogs = [];
  state.passwordResetTokens = [];
  state.refreshTokens = [];
}
