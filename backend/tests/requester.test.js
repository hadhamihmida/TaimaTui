import request from 'supertest';
import { describe, it, expect, beforeAll } from 'vitest';
import app from '../src/app.js';
import { pool } from '../src/db/mysql.js';
import bcrypt from 'bcryptjs';

describe('Requester Space, Dashboard, Filtering & Isolation (Phase 7 - M3-03)', () => {
  let requesterToken = null;
  let requesterId = null;
  let westernRequestId = null;
  let tgbstRequestId = null;

  beforeAll(async () => {
    // 1. Créer un Requester rattaché uniquement à WESTERN
    const rEmail = `req_space_${Date.now()}@tui-test.com`;
    const hash = await bcrypt.hash('StrongPass!12345', 12);
    requesterId = `usr_rqs_${Date.now()}`;

    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
       VALUES (?, ?, ?, 'requester', 'Demandeur Western Only', 'ACTIVE', 'fr')`,
      [requesterId, rEmail, hash]
    );

    await pool.query(
      `INSERT INTO user_projects (user_id, project_id) VALUES (?, 'project-western')`,
      [requesterId]
    );

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: rEmail, password: 'StrongPass!12345' });
    requesterToken = loginRes.body.accessToken;

    // 2. Créer un dossier dans WESTERN
    const v1Id = `usr_v1_${Date.now()}`;
    const v1Email = `v1_${Date.now()}@test.com`;
    westernRequestId = `vreq_w_${Date.now()}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
       VALUES (?, ?, ?, 'vendor', 'Fournisseur Western', 'ACTIVE', 'fr')`,
      [v1Id, v1Email, hash]
    );
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, status, current_step, created_at)
       VALUES (?, 'project-western', ?, 'PENDING', 4, NOW())`,
      [westernRequestId, v1Id]
    );
    await pool.query(
      `INSERT INTO vendor_profiles (id, vendor_request_id, company_name, iban)
       VALUES (?, ?, 'Western Voyages SARL', 'FR7630006000011234567890189')`,
      [`prof_w_${Date.now()}`, westernRequestId]
    );

    // 3. Créer un dossier dans TGBST (hors périmètre de ce Requester)
    const v2Id = `usr_v2_${Date.now()}`;
    const v2Email = `v2_${Date.now()}@test.com`;
    tgbstRequestId = `vreq_t_${Date.now()}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
       VALUES (?, ?, ?, 'vendor', 'Fournisseur Tunisie', 'ACTIVE', 'fr')`,
      [v2Id, v2Email, hash]
    );
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, status, current_step, created_at)
       VALUES (?, 'project-tgbst', ?, 'APPROVED', 6, NOW())`,
      [tgbstRequestId, v2Id]
    );
  });

  it('1. Récupère le tableau de bord du Requester avec compteurs par statut et projet', async () => {
    const res = await request(app)
      .get('/api/v1/requester/dashboard')
      .set('Authorization', `Bearer ${requesterToken}`);

    expect(res.status).toBe(200);
    expect(res.body.byStatus).toBeDefined();
    expect(res.body.byStatus.PENDING).toBeGreaterThanOrEqual(1);
    expect(res.body.byProject.WESTERN).toBeDefined();
    // Le projet TGBST ne doit pas figurer dans ses projets autorisés
    expect(res.body.byProject.TGBST).toBeUndefined();
  });

  it('2. Liste les dossiers avec étape courante visible et IBAN masqué', async () => {
    const res = await request(app)
      .get('/api/v1/requester/requests')
      .set('Authorization', `Bearer ${requesterToken}`);

    expect(res.status).toBe(200);
    expect(res.body.requests).toBeDefined();
    expect(res.body.requests.length).toBeGreaterThan(0);

    const westernReq = res.body.requests.find((r) => r.id === westernRequestId);
    expect(westernReq).toBeDefined();
    expect(westernReq.currentStep).toBe(4);
    expect(westernReq.stepLabel).toBe('Soumis');
    // Vérifier l'IBAN masqué
    expect(westernReq.vendor.ibanMasked).toContain('****');
    expect(westernReq.vendor.ibanMasked).not.toBe('FR7630006000011234567890189');
  });

  it('3. Filtre les dossiers par statut (ex: status=PENDING)', async () => {
    const res = await request(app)
      .get('/api/v1/requester/requests?status=PENDING')
      .set('Authorization', `Bearer ${requesterToken}`);

    expect(res.status).toBe(200);
    const nonPending = res.body.requests.find((r) => r.status !== 'PENDING');
    expect(nonPending).toBeUndefined();
  });

  it('4. Recherche textuelle (q=Western)', async () => {
    const res = await request(app)
      .get('/api/v1/requester/requests?q=Western')
      .set('Authorization', `Bearer ${requesterToken}`);

    expect(res.status).toBe(200);
    expect(res.body.requests.length).toBeGreaterThanOrEqual(1);
  });

  it('5. Isolation stricte : le Requester ne voit JAMAIS les dossiers hors de son périmètre', async () => {
    const res = await request(app)
      .get('/api/v1/requester/requests')
      .set('Authorization', `Bearer ${requesterToken}`);

    // Le dossier TGBST ne doit PAS être retourné
    const tgbstFound = res.body.requests.find((r) => r.id === tgbstRequestId);
    expect(tgbstFound).toBeUndefined();
  });

  it('6. Tentative de filtrer sur un projet hors scope -> 404 (non-divulgation)', async () => {
    const res = await request(app)
      .get('/api/v1/requester/requests?projectId=project-tgbst')
      .set('Authorization', `Bearer ${requesterToken}`);

    expect(res.status).toBe(404);
  });

  it('7. Détail d\'un dossier hors périmètre -> 404 (non-divulgation)', async () => {
    const res = await request(app)
      .get(`/api/v1/requester/requests/${tgbstRequestId}`)
      .set('Authorization', `Bearer ${requesterToken}`);

    expect(res.status).toBe(404);
  });

  it('8. Détail d\'un dossier autorisé -> 200 avec profil, documents et timeline', async () => {
    const res = await request(app)
      .get(`/api/v1/requester/requests/${westernRequestId}`)
      .set('Authorization', `Bearer ${requesterToken}`);

    expect(res.status).toBe(200);
    expect(res.body.request.id).toBe(westernRequestId);
    expect(res.body.profile).toBeDefined();
    expect(res.body.profile.iban_masked).toBeDefined();
  });
});
