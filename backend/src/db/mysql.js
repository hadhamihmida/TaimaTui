import mysql from 'mysql2/promise';
import crypto from 'node:crypto';
import config from '../config.js';

export const pool = mysql.createPool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  waitForConnections: true,
  connectionLimit: 15,
  queueLimit: 0,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
});

/**
 * Test initial de la connexion MySQL au démarrage
 */
export async function testDbConnection() {
  try {
    const conn = await pool.getConnection();
    await conn.query('SELECT 1');
    conn.release();
    console.log(`\x1b[32m[MySQL Connecté]\x1b[0m Base de données '${config.db.database}' sur ${config.db.host}:${config.db.port}`);
    return true;
  } catch (err) {
    console.error('\x1b[31m========================================================\x1b[0m');
    console.error('\x1b[31m[ERREUR CRITIQUE] Impossible de joindre MySQL !\x1b[0m');
    console.error(`Détail : ${err.message}`);
    console.error('Veuillez vérifier :');
    console.error('  1. Que MySQL est démarré dans XAMPP Control Panel.');
    console.error(`  2. Que la base '${config.db.database}' a été initialisée (exécutez: npm run migrate).`);
    console.error('========================================================');
    throw err;
  }
}

/**
 * Exécution d'une requête préparée paramétrée
 */
export async function query(sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return rows;
}

/**
 * Helper transactionnel
 */
export async function withTransaction(callback) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await callback(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// ==========================================
// AUDIT LOGS (Append-only)
// ==========================================
export async function createAuditLog({
  action,
  oldData = null,
  newData = null,
  vendorRequestId = null,
  performedBy = null,
  ip = null,
  userAgent = null,
}, runner = pool) {
  const id = `aud_${crypto.randomUUID()}`;
  await runner.query(
    `INSERT INTO audit_logs (id, action, old_data, new_data, vendor_request_id, performed_by, ip, user_agent, timestamp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [
      id,
      action,
      oldData ? JSON.stringify(oldData) : null,
      newData ? JSON.stringify(newData) : null,
      vendorRequestId,
      performedBy,
      ip ? String(ip).slice(0, 64) : null,
      userAgent ? String(userAgent).slice(0, 255) : null,
    ]
  );
  return id;
}

// ==========================================
// USERS & PROJETS
// ==========================================
export async function findUserByEmail(email, runner = pool) {
  if (!email) return null;
  const [users] = await runner.query(
    'SELECT * FROM users WHERE LOWER(email) = ?',
    [String(email).trim().toLowerCase()]
  );
  if (!users || users.length === 0) return null;
  const user = users[0];
  user.projectScope = await getUserProjectCodes(user.id, runner);
  return user;
}

export async function findUserById(id, runner = pool) {
  if (!id) return null;
  const [users] = await runner.query('SELECT * FROM users WHERE id = ?', [id]);
  if (!users || users.length === 0) return null;
  const user = users[0];
  user.projectScope = await getUserProjectCodes(user.id, runner);
  return user;
}

export async function getUserProjectCodes(userId, runner = pool) {
  const [rows] = await runner.query(
    `SELECT p.code, p.id FROM user_projects up
     JOIN projects p ON up.project_id = p.id
     WHERE up.user_id = ?`,
    [userId]
  );
  return rows.map((r) => r.code);
}

export async function getUserProjectIds(userId, runner = pool) {
  const [rows] = await runner.query(
    `SELECT project_id FROM user_projects WHERE user_id = ?`,
    [userId]
  );
  return rows.map((r) => r.project_id);
}

export async function createUser({
  id = `usr_${crypto.randomUUID()}`,
  email,
  passwordHash,
  role,
  fullName,
  phone = null,
  status = 'PENDING_APPROVAL',
  locale = 'fr',
  projectScope = [],
}, runner = pool) {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedRole = role.toLowerCase();

  await runner.query(
    `INSERT INTO users (id, email, password_hash, role, full_name, phone, status, locale, failed_attempts, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NOW())`,
    [id, normalizedEmail, passwordHash, normalizedRole, fullName, phone, status, locale]
  );

  // Rattacher aux projets
  if (Array.isArray(projectScope) && projectScope.length > 0) {
    for (const codeOrId of projectScope) {
      const [proj] = await runner.query(
        'SELECT id FROM projects WHERE id = ? OR code = ? LIMIT 1',
        [codeOrId, codeOrId]
      );
      if (proj.length > 0) {
        await runner.query(
          'INSERT INTO user_projects (user_id, project_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE user_id=user_id',
          [id, proj[0].id]
        );
      }
    }
  }

  return findUserById(id, runner);
}

export async function updateUser(id, updates, runner = pool) {
  const allowedFields = [
    'role',
    'full_name',
    'phone',
    'status',
    'locale',
    'failed_attempts',
    'locked_until',
    'last_login_at',
    'password_hash',
    'must_change_password',
  ];

  const setClauses = [];
  const params = [];

  for (const [key, value] of Object.entries(updates)) {
    if (allowedFields.includes(key)) {
      setClauses.push(`${key} = ?`);
      params.push(value);
    }
  }

  if (setClauses.length === 0) return findUserById(id, runner);

  params.push(id);
  await runner.query(
    `UPDATE users SET ${setClauses.join(', ')}, updated_at = NOW() WHERE id = ?`,
    params
  );

  return findUserById(id, runner);
}

export function getUserPublicProfile(user) {
  if (!user) return null;
  return {
    id: user.id,
    fullName: user.full_name,
    email: user.email,
    role: (user.role || '').toLowerCase(),
    status: user.status,
    phone: user.phone || null,
    locale: user.locale || 'fr',
    projectScope: user.projectScope || [],
    mustChangePassword: Boolean(user.must_change_password),
    lastLoginAt: user.last_login_at,
    createdAt: user.created_at,
  };
}

// ==========================================
// REFRESH TOKENS (Rotation)
// ==========================================
export async function saveRefreshToken({
  id = `rt_${crypto.randomUUID()}`,
  userId,
  tokenHash,
  expiresAt,
  ip = null,
  userAgent = null,
}, runner = pool) {
  await runner.query(
    `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, ip, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NOW())`,
    [id, userId, tokenHash, expiresAt, ip, userAgent]
  );
  return id;
}

export async function findRefreshTokenByHash(tokenHash, runner = pool) {
  const [rows] = await runner.query(
    `SELECT rt.*, u.id as user_id, u.email, u.role, u.status, u.full_name, u.locale
     FROM refresh_tokens rt
     JOIN users u ON rt.user_id = u.id
     WHERE rt.token_hash = ? AND rt.revoked_at IS NULL AND rt.expires_at > NOW()`,
    [tokenHash]
  );
  return rows[0] || null;
}

export async function revokeRefreshToken(tokenHash, replacedBy = null, runner = pool) {
  await runner.query(
    `UPDATE refresh_tokens SET revoked_at = NOW(), replaced_by = ? WHERE token_hash = ?`,
    [replacedBy, tokenHash]
  );
}

export async function revokeAllUserRefreshTokens(userId, runner = pool) {
  await runner.query(
    `UPDATE refresh_tokens SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL`,
    [userId]
  );
}

// ==========================================
// PASSWORD RESETS
// ==========================================
export async function createPasswordResetToken({ userId, tokenHash, expiresAt }, runner = pool) {
  const id = `pwd_${crypto.randomUUID()}`;
  await runner.query(
    `INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at)
     VALUES (?, ?, ?, ?, NOW())`,
    [id, userId, tokenHash, expiresAt]
  );
  return id;
}

export async function findPasswordResetToken(tokenHash, runner = pool) {
  const [rows] = await runner.query(
    `SELECT pr.*, u.email FROM password_resets pr
     JOIN users u ON pr.user_id = u.id
     WHERE pr.token_hash = ? AND pr.used_at IS NULL AND pr.expires_at > NOW()`,
    [tokenHash]
  );
  return rows[0] || null;
}

export async function markPasswordResetUsed(id, runner = pool) {
  await runner.query(`UPDATE password_resets SET used_at = NOW() WHERE id = ?`, [id]);
}

// ==========================================
// PROJETS
// ==========================================
export async function getAllProjects(runner = pool) {
  const [rows] = await runner.query('SELECT * FROM projects WHERE is_active = TRUE ORDER BY name ASC');
  return rows;
}

export async function getProjectByIdOrCode(idOrCode, runner = pool) {
  const [rows] = await runner.query(
    'SELECT * FROM projects WHERE (id = ? OR code = ?) AND is_active = TRUE LIMIT 1',
    [idOrCode, idOrCode]
  );
  return rows[0] || null;
}

// ==========================================
// INVITATIONS VENDOR
// ==========================================
export async function createVendorInvitation({
  id = `inv_${crypto.randomUUID()}`,
  tokenHash,
  email,
  companyHint = '',
  projectId,
  invitedBy,
  expiresAt,
}, runner = pool) {
  await runner.query(
    `INSERT INTO vendor_invitations (id, token_hash, email, company_hint, project_id, invited_by, expires_at, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'SENT', NOW())`,
    [id, tokenHash, email.toLowerCase().trim(), companyHint, projectId, invitedBy, expiresAt]
  );
  return id;
}

export async function findInvitationByHash(tokenHash, runner = pool) {
  const [rows] = await runner.query(
    `SELECT vi.*, p.name as project_name, p.code as project_code
     FROM vendor_invitations vi
     JOIN projects p ON vi.project_id = p.id
     WHERE vi.token_hash = ?`,
    [tokenHash]
  );
  return rows[0] || null;
}

export async function findActiveInvitationByEmailAndProject(email, projectId, runner = pool) {
  const [rows] = await runner.query(
    `SELECT * FROM vendor_invitations
     WHERE LOWER(email) = ? AND project_id = ? AND status IN ('SENT') AND expires_at > NOW()`,
    [email.toLowerCase().trim(), projectId]
  );
  return rows[0] || null;
}

export async function listInvitations({ invitedBy = null, projectId = null, status = null }, runner = pool) {
  let sql = `
    SELECT vi.*, p.name as project_name, p.code as project_code, u.full_name as inviter_name
    FROM vendor_invitations vi
    JOIN projects p ON vi.project_id = p.id
    JOIN users u ON vi.invited_by = u.id
    WHERE 1=1
  `;
  const params = [];

  if (invitedBy) {
    sql += ' AND vi.invited_by = ?';
    params.push(invitedBy);
  }
  if (projectId) {
    sql += ' AND vi.project_id = ?';
    params.push(projectId);
  }
  if (status) {
    sql += ' AND vi.status = ?';
    params.push(status);
  }

  sql += ' ORDER BY vi.created_at DESC';
  const [rows] = await runner.query(sql, params);
  return rows;
}

// ==========================================
// VENDOR REQUESTS & PROFILES
// ==========================================
export async function getVendorRequestByVendorUserId(userId, runner = pool) {
  const [rows] = await runner.query(
    `SELECT vr.*, p.name as project_name, p.code as project_code,
            inv_u.full_name as invited_by_name, inv_u.email as invited_by_email
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     LEFT JOIN users inv_u ON vr.invited_by_user_id = inv_u.id
     WHERE vr.vendor_user_id = ? LIMIT 1`,
    [userId]
  );
  if (!rows[0]) return null;
  const request = rows[0];
  request.profile = await getVendorProfile(request.id, runner);
  request.documents = await getDocumentsByRequestId(request.id, runner);
  return request;
}

export async function getVendorRequestById(id, runner = pool) {
  const [rows] = await runner.query(
    `SELECT vr.*, p.name as project_name, p.code as project_code,
            u.email as vendor_email, u.full_name as vendor_name,
            inv_u.full_name as invited_by_name, inv_u.email as invited_by_email
     FROM vendorrequest vr
     JOIN projects p ON vr.project_id = p.id
     JOIN users u ON vr.vendor_user_id = u.id
     LEFT JOIN users inv_u ON vr.invited_by_user_id = inv_u.id
     WHERE vr.id = ? LIMIT 1`,
    [id]
  );
  if (!rows[0]) return null;
  const request = rows[0];
  request.profile = await getVendorProfile(request.id, runner);
  request.documents = await getDocumentsByRequestId(request.id, runner);
  return request;
}

export async function getVendorProfile(requestId, runner = pool) {
  const [rows] = await runner.query(
    'SELECT * FROM vendor_profiles WHERE vendor_request_id = ? LIMIT 1',
    [requestId]
  );
  return rows[0] || null;
}

export async function upsertVendorProfile(requestId, data, runner = pool) {
  const existing = await getVendorProfile(requestId, runner);
  const profileId = existing ? existing.id : `prof_${crypto.randomUUID()}`;

  const resolved = {
    company_name: data.companyName !== undefined ? data.companyName : (existing?.company_name || null),
    legal_form: data.legalForm !== undefined ? data.legalForm : (existing?.legal_form || null),
    vat_number: data.vatNumber !== undefined ? data.vatNumber : (existing?.vat_number || null),
    registration_number: data.registrationNumber !== undefined ? data.registrationNumber : (existing?.registration_number || null),
    address_line: data.addressLine !== undefined ? data.addressLine : (existing?.address_line || null),
    postal_code: data.postalCode !== undefined ? data.postalCode : (existing?.postal_code || null),
    city: data.city !== undefined ? data.city : (existing?.city || null),
    country: data.country || existing?.country || (data.iban ? data.iban.trim().substring(0, 2).toUpperCase() : 'FR'),
    iban: data.iban !== undefined ? data.iban : (existing?.iban || null),
    swift_bic: data.swiftBic !== undefined ? data.swiftBic : (existing?.swift_bic || null),
    account_holder: data.accountHolder !== undefined ? data.accountHolder : (existing?.account_holder || null),
    bank_name: data.bankName !== undefined ? data.bankName : (existing?.bank_name || null),
    contact_first_name: data.contactFirstName !== undefined ? data.contactFirstName : (existing?.contact_first_name || null),
    contact_last_name: data.contactLastName !== undefined ? data.contactLastName : (existing?.contact_last_name || null),
    contact_email: data.contactEmail !== undefined ? data.contactEmail : (existing?.contact_email || null),
    contact_phone: data.contactPhone !== undefined ? data.contactPhone : (existing?.contact_phone || null),
    contact_job_title: data.contactJobTitle !== undefined ? data.contactJobTitle : (existing?.contact_job_title || null),
  };

  if (!existing) {
    await runner.query(
      `INSERT INTO vendor_profiles (
        id, vendor_request_id, company_name, legal_form, vat_number, registration_number,
        address_line, postal_code, city, country, iban, swift_bic, account_holder,
        bank_name, contact_first_name, contact_last_name, contact_email, contact_phone,
        contact_job_title, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [
        profileId,
        requestId,
        resolved.company_name,
        resolved.legal_form,
        resolved.vat_number,
        resolved.registration_number,
        resolved.address_line,
        resolved.postal_code,
        resolved.city,
        resolved.country,
        resolved.iban,
        resolved.swift_bic,
        resolved.account_holder,
        resolved.bank_name,
        resolved.contact_first_name,
        resolved.contact_last_name,
        resolved.contact_email,
        resolved.contact_phone,
        resolved.contact_job_title,
      ]
    );
  } else {
    await runner.query(
      `UPDATE vendor_profiles SET
        company_name = ?,
        legal_form = ?,
        vat_number = ?,
        registration_number = ?,
        address_line = ?,
        postal_code = ?,
        city = ?,
        country = ?,
        iban = ?,
        swift_bic = ?,
        account_holder = ?,
        bank_name = ?,
        contact_first_name = ?,
        contact_last_name = ?,
        contact_email = ?,
        contact_phone = ?,
        contact_job_title = ?,
        updated_at = NOW()
       WHERE id = ?`,
      [
        resolved.company_name,
        resolved.legal_form,
        resolved.vat_number,
        resolved.registration_number,
        resolved.address_line,
        resolved.postal_code,
        resolved.city,
        resolved.country,
        resolved.iban,
        resolved.swift_bic,
        resolved.account_holder,
        resolved.bank_name,
        resolved.contact_first_name,
        resolved.contact_last_name,
        resolved.contact_email,
        resolved.contact_phone,
        resolved.contact_job_title,
        profileId,
      ]
    );
  }

  // Synchronisation avec draft_data sur vendorrequest
  await runner.query(
    'UPDATE vendorrequest SET draft_data = ?, updated_at = NOW() WHERE id = ?',
    [JSON.stringify(resolved), requestId]
  );

  return getVendorProfile(requestId, runner);
}

// ==========================================
// DOCUMENTS
// ==========================================
export async function getDocumentsByRequestId(requestId, runner = pool) {
  const [rows] = await runner.query(
    'SELECT * FROM documents WHERE vendor_request_id = ? AND is_current = TRUE ORDER BY uploaded_at DESC',
    [requestId]
  );
  return rows;
}

export async function getDocumentById(docId, runner = pool) {
  const [rows] = await runner.query(
    'SELECT * FROM documents WHERE id = ? LIMIT 1',
    [docId]
  );
  return rows[0] || null;
}

