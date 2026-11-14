import request from 'supertest';
import { describe, it, expect, beforeAll } from 'vitest';
import app from '../src/app.js';
import { pool, findUserByEmail, updateUser } from '../src/db/mysql.js';
import bcrypt from 'bcryptjs';

describe('Auth & MySQL Integration Tests (Phase 2)', () => {
  const testRequesterEmail = `requester_${Date.now()}@tui-test.com`;
  let requesterId = null;
  let adminAccessToken = null;

  beforeAll(async () => {
    // S'assurer que le compte admin existe pour les tests
    const [adminRows] = await pool.query('SELECT * FROM users WHERE email = ?', ['admin@taima.local']);
    if (adminRows.length === 0) {
      const hash = await bcrypt.hash('AdminPass!2026Secure', 12);
      await pool.query(
        `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
         VALUES ('usr_admin_test', 'admin@taima.local', ?, 'admin', 'Admin Test', 'ACTIVE', 'fr')`,
        [hash]
      );
    }

    // Connexion admin pour récupérer le token
    const adminRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'admin@taima.local', password: 'AdminPass!2026Secure' });
    adminAccessToken = adminRes.body.accessToken;
  });

  it('1. Inscription d\'un Requester avec statut PENDING_APPROVAL dans MySQL', async () => {
    const res = await request(app)
      .post('/api/v1/auth/register')
      .send({
        fullName: 'Jean Demandeur',
        email: testRequesterEmail,
        password: 'StrongPass!12345',
        projectScope: ['WESTERN', 'NORDIC'],
      });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('requester');
    expect(res.body.user.status).toBe('PENDING_APPROVAL');
    expect(res.body.user.email).toBe(testRequesterEmail.toLowerCase());

    // Vérifier directement en base de données
    const dbUser = await findUserByEmail(testRequesterEmail);
    expect(dbUser).not.toBeNull();
    expect(dbUser.status).toBe('PENDING_APPROVAL');
    requesterId = dbUser.id;
  });

  it('2. Refuse la connexion tant que le compte est PENDING_APPROVAL', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: testRequesterEmail,
        password: 'StrongPass!12345',
      });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCOUNT_PENDING_APPROVAL');
  });

  it('3. L\'administrateur valide le compte Requester en attente', async () => {
    // Vérification de la liste des comptes en attente
    const listRes = await request(app)
      .get('/api/v1/admin/users?status=PENDING_APPROVAL')
      .set('Authorization', `Bearer ${adminAccessToken}`);

    expect(listRes.status).toBe(200);
    const found = listRes.body.users.find((u) => u.id === requesterId);
    expect(found).toBeDefined();

    // Approbation
    const approveRes = await request(app)
      .post(`/api/v1/admin/users/${requesterId}/approve`)
      .set('Authorization', `Bearer ${adminAccessToken}`);

    expect(approveRes.status).toBe(200);
    expect(approveRes.body.success).toBe(true);

    // Vérification en base
    const [rows] = await pool.query('SELECT status FROM users WHERE id = ?', [requesterId]);
    expect(rows[0].status).toBe('ACTIVE');
  });

  it('4. Le Requester activé peut se connecter et reçoit son JWT + cookie httpOnly', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: testRequesterEmail,
        password: 'StrongPass!12345',
      });

    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeDefined();
    expect(res.body.user.status).toBe('ACTIVE');

    // Vérifier le cookie refresh_token
    const cookies = res.headers['set-cookie'];
    expect(cookies).toBeDefined();
    const hasRefreshCookie = cookies.some((c) => c.includes('refresh_token=') && c.includes('HttpOnly'));
    expect(hasRefreshCookie).toBe(true);
  });

  it('5. Rejette les identifiants erronés avec message générique (non-énumération)', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: testRequesterEmail,
        password: 'WrongPassword!999',
      });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('6. Verrouille le compte après 5 échecs consécutifs', async () => {
    // 4 échecs de plus (1 déjà fait au test 5)
    for (let i = 0; i < 4; i++) {
      await request(app)
        .post('/api/v1/auth/login')
        .send({ email: testRequesterEmail, password: 'WrongPassword!999' });
    }

    // Le 6ème essai doit signaler le verrouillage
    const lockedRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: testRequesterEmail, password: 'WrongPassword!999' });

    expect(lockedRes.status).toBe(401);
    expect(lockedRes.body.error.code).toBe('ACCOUNT_LOCKED');

    // Réinitialiser le verrouillage pour les tests suivants
    await updateUser(requesterId, { locked_until: null, failed_attempts: 0 });
  });

  it('7. Un non-admin accédant à /api/v1/admin reçoit un 404 (non-divulgation)', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: testRequesterEmail, password: 'StrongPass!12345' });

    const requesterToken = loginRes.body.accessToken;

    const res = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${requesterToken}`);

    // La règle de sécurité impose 404 (jamais 403) pour accès hors périmètre
    expect(res.status).toBe(404);
  });
});
