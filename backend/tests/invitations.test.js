import request from 'supertest';
import { describe, it, expect, beforeAll } from 'vitest';
import app from '../src/app.js';
import { pool, findUserByEmail } from '../src/db/mysql.js';
import bcrypt from 'bcryptjs';

describe('Invitations & Vendor Account Creation Flow (Phase 3)', () => {
  let requesterToken = null;
  let requesterUser = null;
  const vendorEmail = `vendor_${Date.now()}@test-fournisseur.com`;
  let invitationToken = null;
  let invitationId = null;

  beforeAll(async () => {
    // Créer un Requester actif avec scope WESTERN
    const requesterEmail = `requester_inv_${Date.now()}@tui-test.com`;
    const hash = await bcrypt.hash('StrongPass!12345', 12);
    const userId = `usr_req_${Date.now()}`;

    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
       VALUES (?, ?, ?, 'requester', 'Demandeur Test', 'ACTIVE', 'fr')`,
      [userId, requesterEmail, hash]
    );

    // Rattacher au projet project-western
    await pool.query(
      `INSERT INTO user_projects (user_id, project_id) VALUES (?, 'project-western')`,
      [userId]
    );

    requesterUser = await findUserByEmail(requesterEmail);

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: requesterEmail, password: 'StrongPass!12345' });

    requesterToken = loginRes.body.accessToken;
  });

  it('1. Le Requester invite un fournisseur (M3-01)', async () => {
    const res = await request(app)
      .post('/api/v1/invitations')
      .set('Authorization', `Bearer ${requesterToken}`)
      .send({
        email: vendorEmail,
        projectId: 'project-western',
        companyHint: 'Fournisseur Alpha SARL',
      });

    expect(res.status).toBe(201);
    expect(res.body.invitation).toBeDefined();
    expect(res.body.invitation.status).toBe('SENT');
    expect(res.body.invitation.token).toBeDefined();

    invitationToken = res.body.invitation.token;
    invitationId = res.body.invitation.id;

    // Vérifier en base : seul le SHA-256 est persisté, pas le token brut !
    const [rows] = await pool.query('SELECT * FROM vendor_invitations WHERE id = ?', [invitationId]);
    expect(rows[0].token_hash).not.toBe(invitationToken);
    expect(rows[0].token_hash.length).toBe(64);
  });

  it('2. Le Requester ne peut pas inviter sur un projet hors de son périmètre (404)', async () => {
    const res = await request(app)
      .post('/api/v1/invitations')
      .set('Authorization', `Bearer ${requesterToken}`)
      .send({
        email: `other_${Date.now()}@vendor.com`,
        projectId: 'project-tgbst', // Hors scope
      });

    expect(res.status).toBe(404);
  });

  it('3. Refuse une invitation en doublon si active pour le même couple (email, projet)', async () => {
    const res = await request(app)
      .post('/api/v1/invitations')
      .set('Authorization', `Bearer ${requesterToken}`)
      .send({
        email: vendorEmail,
        projectId: 'project-western',
      });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVITATION_EXISTS');
  });

  it('4. Vérification publique du jeton d\'invitation (GET /verify)', async () => {
    const res = await request(app)
      .get(`/api/v1/invitations/verify?token=${invitationToken}`);

    expect(res.status).toBe(200);
    expect(res.body.valid).toBe(true);
    expect(res.body.email).toBe(vendorEmail.toLowerCase());
    expect(res.body.projectName).toBe('Western');
  });

  it('5. Le Vendor accepte l\'invitation en une seule transaction (M2-01)', async () => {
    const res = await request(app)
      .post('/api/v1/invitations/accept')
      .send({
        token: invitationToken,
        fullName: 'Fournisseur Contact Alpha',
        password: 'VendorStrongPass!2026',
      });

    expect(res.status).toBe(201);
    expect(res.body.user).toBeDefined();
    expect(res.body.user.role).toBe('vendor');
    expect(res.body.user.status).toBe('ACTIVE');
    expect(res.body.request).toBeDefined();
    expect(res.body.request.status).toBe('DRAFT');
    expect(res.body.accessToken).toBeDefined();

    // Vérifier en base : l'invitation est passée à USED
    const [invRows] = await pool.query('SELECT status, used_at FROM vendor_invitations WHERE id = ?', [invitationId]);
    expect(invRows[0].status).toBe('USED');
    expect(invRows[0].used_at).not.toBeNull();

    // Vérifier la création de la vendorrequest
    const [reqRows] = await pool.query('SELECT * FROM vendorrequest WHERE vendor_user_id = ?', [res.body.user.id]);
    expect(reqRows.length).toBe(1);
    expect(reqRows[0].status).toBe('DRAFT');

    // Vérifier le profil initialisé
    const [profRows] = await pool.query('SELECT * FROM vendor_profiles WHERE vendor_request_id = ?', [reqRows[0].id]);
    expect(profRows.length).toBe(1);
    expect(profRows[0].company_name).toBe('Fournisseur Alpha SARL');
  });

  it('6. Rejette toute tentative de réutiliser une invitation déjà acceptée', async () => {
    const res = await request(app)
      .post('/api/v1/invitations/accept')
      .send({
        token: invitationToken,
        fullName: 'Tentative Rejeu',
        password: 'VendorStrongPass!2026',
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVITATION_INVALID');
  });
});

