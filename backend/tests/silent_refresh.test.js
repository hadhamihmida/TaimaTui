import request from 'supertest';
import { describe, it, expect, beforeAll } from 'vitest';
import app from '../src/app.js';
import { pool } from '../src/db/mysql.js';
import bcrypt from 'bcryptjs';

describe('Silent Refresh & Multi-Window Isolation Tests', () => {
  const adminEmail = 'admin@taima.local';
  const adminPassword = 'AdminPass!2026Secure';

  const userAEmail = `user_a_${Date.now()}@tui-test.com`;
  const userBEmail = `user_b_${Date.now()}@tui-test.com`;
  const userPassword = 'StrongPass!12345';

  beforeAll(async () => {
    // S'assurer de la présence du compte admin
    const [adminRows] = await pool.query('SELECT * FROM users WHERE email = ?', [adminEmail]);
    if (adminRows.length === 0) {
      const hash = await bcrypt.hash(adminPassword, 12);
      await pool.query(
        `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
         VALUES ('usr_admin_refresh_test', ?, ?, 'admin', 'Admin Test', 'ACTIVE', 'fr')`,
        [adminEmail, hash]
      );
    }

    // Créer deux utilisateurs actifs (User A et User B) pour simuler deux onglets/acteurs différents
    const hash = await bcrypt.hash(userPassword, 12);
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
       VALUES 
       (?, ?, ?, 'requester', 'User A', 'ACTIVE', 'fr'),
       (?, ?, ?, 'agent', 'User B', 'ACTIVE', 'fr')`,
      [`usr_a_${Date.now()}`, userAEmail, hash, `usr_b_${Date.now()}`, userBEmail, hash]
    );
  });

  it('1. Login renvoie accessToken, refreshToken dans le body, ainsi que exp et expiresIn', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: userAEmail, password: userPassword });

    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeDefined();
    expect(res.body.refreshToken).toBeDefined();
    expect(typeof res.body.expiresIn).toBe('number');
    expect(res.body.expiresIn).toBeGreaterThan(0);
    expect(typeof res.body.exp).toBe('number');
    expect(res.body.user).toBeDefined();
    expect(res.body.user.email).toBe(userAEmail.toLowerCase());
  });

  it('2. Refresh via body (JSON { refreshToken }) fonctionne sans dépendre du cookie', async () => {
    // Login
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: userAEmail, password: userPassword });

    const initialRefreshToken = loginRes.body.refreshToken;

    // Refresh envoyé uniquement dans le body (sans cookie)
    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: initialRefreshToken });

    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.accessToken).toBeDefined();
    expect(refreshRes.body.refreshToken).toBeDefined();
    expect(refreshRes.body.refreshToken).not.toBe(initialRefreshToken); // Rotation effectuée
    expect(typeof refreshRes.body.expiresIn).toBe('number');
    expect(typeof refreshRes.body.exp).toBe('number');

    // L'ancien token doit être révoqué (protection contre le rejeu)
    const replayRes = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: initialRefreshToken });

    expect(replayRes.status).toBe(401);
    expect(replayRes.body.error.code).toBe('INVALID_TOKEN');
  });

  it('3. Isolation multi-fenêtres : deux sessions simultanées avec des tokens indépendants', async () => {
    // Session 1 (Onglet 1 / User A)
    const session1 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: userAEmail, password: userPassword });

    // Session 2 (Onglet 2 / User B)
    const session2 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: userBEmail, password: userPassword });

    const tokenA1 = session1.body.refreshToken;
    const tokenB1 = session2.body.refreshToken;

    expect(tokenA1).not.toBe(tokenB1);

    // Refresh sur la session 1 (User A)
    const refreshA = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: tokenA1 });

    expect(refreshA.status).toBe(200);
    expect(refreshA.body.user.email).toBe(userAEmail.toLowerCase());

    // La session 2 (User B) doit rester 100% valide et non impactée
    const refreshB = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: tokenB1 });

    expect(refreshB.status).toBe(200);
    expect(refreshB.body.user.email).toBe(userBEmail.toLowerCase());
  });

  it('4. Logout idempotent : retourne 200 même si token absent ou expiré', async () => {
    // Logout sans token
    const resNoToken = await request(app).post('/api/v1/auth/logout').send({});
    expect(resNoToken.status).toBe(200);
    expect(resNoToken.body.success).toBe(true);

    // Logout avec token invalide
    const resInvalid = await request(app)
      .post('/api/v1/auth/logout')
      .send({ refreshToken: 'invalid_token_12345' });
    expect(resInvalid.status).toBe(200);
    expect(resInvalid.body.success).toBe(true);
  });

  it('5. Logout révoque proprement le refresh token spécifié', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: userAEmail, password: userPassword });

    const token = loginRes.body.refreshToken;

    // Logout avec ce token
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .send({ refreshToken: token });

    expect(logoutRes.status).toBe(200);

    // Tentative de refresh avec le token déconnecté : doit renvoyer 401
    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: token });

    expect(refreshRes.status).toBe(401);
  });
});
