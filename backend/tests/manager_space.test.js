import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import http from 'node:http';
import { io as Client } from 'socket.io-client';
import app from '../src/app.js';
import { pool } from '../src/db/mysql.js';
import { createAccessToken } from '../src/utils/tokens.js';
import { initRealtime, getIO } from '../src/realtime.js';

describe('Manager Space Backend Integration Tests (M9 & Pillar 5)', () => {
  let server;
  let serverPort;
  let westernProjectId;
  let nordicProjectId;

  let managerUser, managerToken;
  let managerSelfVerifierUser, managerSelfVerifierToken;
  let agentUser, agentToken;
  let requesterUser, requesterToken;
  let vendorUser, vendorToken;

  let testRequestId;
  let rawTestIban = 'FR7630006000011234567890189';

  let managerSocketClient;
  let agentSocketClient;
  let vendorSocketClient;

  beforeAll(async () => {
    // 1. Projets
    const [wRows] = await pool.query("SELECT id FROM projects WHERE code = 'WESTERN'");
    const [nRows] = await pool.query("SELECT id FROM projects WHERE code = 'NORDIC'");
    westernProjectId = wRows[0].id;
    nordicProjectId = nRows[0].id;

    // 2. Démarrer le serveur HTTP réel avec Socket.IO
    server = http.createServer(app);
    initRealtime(server);
    await new Promise((resolve) => {
      server.listen(0, () => {
        serverPort = server.address().port;
        resolve();
      });
    });

    const runId = crypto.randomUUID().slice(0, 8);

    // 3. Utilisateurs
    const mId = `usr_mgr_${runId}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'mgr_${runId}@tui.com', 'hash', 'manager', 'Manager Principal', 'ACTIVE')`,
      [mId]
    );
    managerUser = { id: mId, email: `mgr_${runId}@tui.com`, role: 'manager', full_name: 'Manager Principal' };

    const mSelfId = `usr_mgr_self_${runId}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'mgr_self_${runId}@tui.com', 'hash', 'manager', 'Manager Self Verifier', 'ACTIVE')`,
      [mSelfId]
    );
    managerSelfVerifierUser = { id: mSelfId, email: `mgr_self_${runId}@tui.com`, role: 'manager', full_name: 'Manager Self Verifier' };

    const aId = `usr_agt_${runId}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'agt_${runId}@tui.com', 'hash', 'agent', 'Agent Western', 'ACTIVE')`,
      [aId]
    );
    await pool.query('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [aId, westernProjectId]);
    agentUser = { id: aId, email: `agt_${runId}@tui.com`, role: 'agent', full_name: 'Agent Western' };

    const rId = `usr_req_${runId}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'req_${runId}@tui.com', 'hash', 'requester', 'Demandeur Western', 'ACTIVE')`,
      [rId]
    );
    await pool.query('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [rId, westernProjectId]);
    requesterUser = { id: rId, email: `req_${runId}@tui.com`, role: 'requester', full_name: 'Demandeur Western' };

    const vId = `usr_vnd_${runId}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'vnd_${runId}@fournisseur.com', 'hash', 'vendor', 'Fournisseur Acme', 'ACTIVE')`,
      [vId]
    );
    vendorUser = { id: vId, email: `vnd_${runId}@fournisseur.com`, role: 'vendor', full_name: 'Fournisseur Acme' };

    managerToken = createAccessToken(managerUser);
    managerSelfVerifierToken = createAccessToken(managerSelfVerifierUser);
    agentToken = createAccessToken(agentUser);
    requesterToken = createAccessToken(requesterUser);
    vendorToken = createAccessToken(vendorUser);

    // 4. Dossier de test initial en étape 6 (UNDER_REVIEW) validé L1 par l'Agent
    testRequestId = `req_mgr_${runId}`;
    await pool.query(
      `INSERT INTO vendorrequest (
         id, project_id, vendor_user_id, invited_by_user_id, created_by,
         status, current_step, version, submitted_at, agent_verified_at, agent_verified_by
       ) VALUES (?, ?, ?, ?, ?, 'UNDER_REVIEW', 6, 2, NOW(), NOW(), ?)`,
      [testRequestId, westernProjectId, vendorUser.id, requesterUser.id, requesterUser.id, agentUser.id]
    );

    // Profil de test (avec certains champs manquants pour tester la complétude)
    await pool.query(
      `INSERT INTO vendor_profiles (
         id, vendor_request_id, company_name, vat_number, iban, swift_bic, account_holder
       ) VALUES (?, ?, 'Acme Global Services SAS', 'FR44123456789', ?, 'BNPAFRPPXXX', 'Acme Global Services SAS')`,
      [`prf_${runId}`, testRequestId, rawTestIban]
    );

    // Document RIB avec extrait
    await pool.query(
      `INSERT INTO documents (
         id, vendor_request_id, type, file_name, stored_name, mime_type, size_bytes,
         sha256, uploaded_by, version, is_current, format_status, content_status, extracted_data, uploaded_at
       ) VALUES (?, ?, 'RIB', 'rib_acme.pdf', 'rib_acme.pdf', 'application/pdf', 1024,
         'sha256_dummy_hash_for_test', ?, 1, TRUE, 'OK', 'CONFORME', ?, NOW())`,
      [`doc_rib_${runId}`, testRequestId, vendorUser.id, JSON.stringify({ iban: rawTestIban, bic: 'BNPAFRPPXXX' })]
    );

    // Connexion des clients Socket.IO
    managerSocketClient = Client(`http://localhost:${serverPort}`, {
      auth: { token: managerToken },
      transports: ['websocket'],
    });

    agentSocketClient = Client(`http://localhost:${serverPort}`, {
      auth: { token: agentToken },
      transports: ['websocket'],
    });

    vendorSocketClient = Client(`http://localhost:${serverPort}`, {
      auth: { token: vendorToken },
      transports: ['websocket'],
    });

    await Promise.all([
      new Promise((res) => managerSocketClient.on('connect', res)),
      new Promise((res) => agentSocketClient.on('connect', res)),
      new Promise((res) => vendorSocketClient.on('connect', res)),
    ]);
  });

  afterAll(async () => {
    if (managerSocketClient) managerSocketClient.disconnect();
    if (agentSocketClient) agentSocketClient.disconnect();
    if (vendorSocketClient) vendorSocketClient.disconnect();
    if (server) {
      await new Promise((res) => server.close(res));
    }

    // Nettoyage base
    await pool.query('DELETE FROM request_reviews WHERE vendor_request_id = ?', [testRequestId]);
    await pool.query('DELETE FROM request_comments WHERE vendor_request_id = ?', [testRequestId]);
    await pool.query('DELETE FROM erp_exports WHERE vendor_request_id = ?', [testRequestId]);
    await pool.query('DELETE FROM documents WHERE vendor_request_id = ?', [testRequestId]);
    await pool.query('DELETE FROM vendor_profiles WHERE vendor_request_id = ?', [testRequestId]);
    await pool.query('DELETE FROM vendorrequest WHERE id = ?', [testRequestId]);
    await pool.query('DELETE FROM vendor WHERE vendor_request_id = ?', [testRequestId]);
    await pool.query('DELETE FROM user_projects WHERE user_id IN (?, ?, ?, ?)', [
      agentUser.id,
      requesterUser.id,
      managerUser.id,
      managerSelfVerifierUser.id,
    ]);
    await pool.query('DELETE FROM users WHERE id IN (?, ?, ?, ?, ?)', [
      managerUser.id,
      managerSelfVerifierUser.id,
      agentUser.id,
      requesterUser.id,
      vendorUser.id,
    ]);
  });

  // -----------------------------------------------------------
  // 1. DROITS D'ACCÈS (403 POUR TOUT AUTRE RÔLE)
  // -----------------------------------------------------------
  it('1. Contrôle des droits : 403 Forbidden pour Agent, Demandeur et Fournisseur sur les routes Manager', async () => {
    const endpoints = [
      '/api/v1/manager/requests',
      '/api/v1/manager/kpis',
      `/api/v1/manager/requests/${testRequestId}`,
      '/api/v1/manager/sync',
    ];

    for (const ep of endpoints) {
      const resAgent = await request(app).get(ep).set('Authorization', `Bearer ${agentToken}`);
      expect(resAgent.status).toBe(403);
      expect(resAgent.body.error.code).toBe('FORBIDDEN');

      const resReq = await request(app).get(ep).set('Authorization', `Bearer ${requesterToken}`);
      expect(resReq.status).toBe(403);
      expect(resReq.body.error.code).toBe('FORBIDDEN');

      const resVnd = await request(app).get(ep).set('Authorization', `Bearer ${vendorToken}`);
      expect(resVnd.status).toBe(403);
      expect(resVnd.body.error.code).toBe('FORBIDDEN');
    }
  });

  // -----------------------------------------------------------
  // 2. LISTE D'APPROBATION : FILTRES, TRI ET PAGINATION
  // -----------------------------------------------------------
  it('2. GET /api/v1/manager/requests : pagination, filtres et métriques détaillées par ligne', async () => {
    const res = await request(app)
      .get(`/api/v1/manager/requests?project=WESTERN&stage=6&sortBy=date&page=1&limit=10`)
      .set('Authorization', `Bearer ${managerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.items).toBeInstanceOf(Array);
    expect(res.body.pagination).toBeDefined();
    expect(res.body.pagination.page).toBe(1);

    const item = res.body.items.find((i) => i.id === testRequestId);
    expect(item).toBeDefined();
    expect(item.vendor).toBe('Acme Global Services SAS');
    expect(item.project.code).toBe('WESTERN');
    expect(item.invitedBy).toBeDefined();
    expect(item.invitedBy.email).toBe(requesterUser.email);
    expect(item.agentVerifiedBy).toBeDefined();
    expect(item.agentVerifiedBy.email).toBe(agentUser.email);
    expect(item.risk).toBeDefined();
    expect(item.risk.level).toMatch(/^(LOW|MEDIUM|HIGH)$/);
    expect(item.anomaliesCount).toBeGreaterThanOrEqual(0);
    expect(item.completeness).toBeDefined();
    expect(item.completeness.percentage).toBeGreaterThanOrEqual(0);
    expect(item.ageDays).toBeGreaterThanOrEqual(0);
    expect(item.version).toBe(2);

    // Vérifier masquage de l'IBAN dans la liste
    expect(item.iban).not.toBe(rawTestIban);
    expect(item.iban).toMatch(/^[A-Z]{2}\d{2}\s\*{4}\s\*{4}\s\d{4}$/);
  });

  it('3. GET /api/v1/manager/requests : filtres par recherche texte et par statut', async () => {
    const resSearch = await request(app)
      .get(`/api/v1/manager/requests?q=Acme+Global`)
      .set('Authorization', `Bearer ${managerToken}`);

    expect(resSearch.status).toBe(200);
    const found = resSearch.body.items.find((i) => i.id === testRequestId);
    expect(found).toBeDefined();

    const resNoMatch = await request(app)
      .get(`/api/v1/manager/requests?q=EntrepriseInconnueTotalementFausse9999`)
      .set('Authorization', `Bearer ${managerToken}`);

    expect(resNoMatch.status).toBe(200);
    expect(resNoMatch.body.items.length).toBe(0);
  });

  // -----------------------------------------------------------
  // 3. TABLEAU DE BORD : KPIS CALCULÉS SUR DONNÉES RÉELLES
  // -----------------------------------------------------------
  it('4. GET /api/v1/manager/kpis : calcul des KPIs sans données inventées', async () => {
    const res = await request(app)
      .get('/api/v1/manager/kpis?days=30')
      .set('Authorization', `Bearer ${managerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.kpis).toBeDefined();
    expect(res.body.kpis.pendingApproval).toBeGreaterThanOrEqual(1);
    expect(res.body.kpis.approvalRate).toBeGreaterThanOrEqual(0);
    expect(res.body.kpis.rejectionRate).toBeGreaterThanOrEqual(0);
    expect(res.body.kpis.highRiskCount).toBeGreaterThanOrEqual(0);
    expect(res.body.dailyTrend).toBeInstanceOf(Array);
    expect(res.body.projectBreakdown).toBeInstanceOf(Array);

    const westernBreakdown = res.body.projectBreakdown.find((p) => p.code === 'WESTERN');
    expect(westernBreakdown).toBeDefined();
    expect(westernBreakdown.pendingApproval).toBeGreaterThanOrEqual(1);
  });

  // -----------------------------------------------------------
  // 4. FICHE 360° ET NON-DIVULGATION D'IBAN EN CLAIR
  // -----------------------------------------------------------
  it('5. GET /api/v1/manager/requests/:id : Fiche 360° complète et AUCUNE fuite d\'IBAN en clair', async () => {
    const res = await request(app)
      .get(`/api/v1/manager/requests/${testRequestId}`)
      .set('Authorization', `Bearer ${managerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.request.id).toBe(testRequestId);
    expect(res.body.profile).toBeDefined();
    expect(res.body.profile.iban).toBe('FR76 **** **** 0189');
    expect(res.body.documents).toBeInstanceOf(Array);
    expect(res.body.checklist).toBeInstanceOf(Array);
    expect(res.body.risk).toBeDefined();
    expect(res.body.ibanDifferences).toBeDefined();
    expect(res.body.comments).toBeInstanceOf(Array);
    expect(res.body.auditSummary).toBeInstanceOf(Array);
    expect(res.body.completeness).toBeDefined();
    expect(res.body.completeness.missingFields).toContain('country');

    // RÈGLE STRICTE : Le corps JSON entier ne doit JAMAIS contenir l'IBAN brut en clair
    const rawJson = JSON.stringify(res.body);
    expect(rawJson).not.toContain(rawTestIban);
  });

  // -----------------------------------------------------------
  // 5. DÉCISIONS : VERROU OPTIMISTE & SÉPARATION DES TÂCHES
  // -----------------------------------------------------------
  it('6. Verrou optimiste : 409 DOSSIER_MODIFIED avec la version courante si la version est désynchronisée', async () => {
    const res = await request(app)
      .post(`/api/v1/manager/requests/${testRequestId}/approve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        version: 999, // Version erronée (la version courante est 2)
        confirmIncomplete: true,
        incompleteReason: 'Dérogation accordée.',
      });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DOSSIER_MODIFIED');
    expect(res.body.error.currentVersion).toBe(2);
  });

  it('7. Séparation des tâches : 409 DUTY_SEPARATION_VIOLATION si le Manager tente d\'approuver un dossier qu\'il a vérifié', async () => {
    // Créer un dossier vérifié par managerSelfVerifierUser
    const selfReqId = `req_self_${crypto.randomUUID().slice(0, 8)}`;
    await pool.query(
      `INSERT INTO vendorrequest (
         id, project_id, vendor_user_id, status, current_step, version, agent_verified_by, agent_verified_at
       ) VALUES (?, ?, ?, 'UNDER_REVIEW', 6, 1, ?, NOW())`,
      [selfReqId, westernProjectId, vendorUser.id, managerSelfVerifierUser.id]
    );

    const res = await request(app)
      .post(`/api/v1/manager/requests/${selfReqId}/approve`)
      .set('Authorization', `Bearer ${managerSelfVerifierToken}`)
      .send({
        version: 1,
        confirmIncomplete: true,
        incompleteReason: 'Tentative auto-approbation.',
      });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DUTY_SEPARATION_VIOLATION');

    await pool.query('DELETE FROM vendorrequest WHERE id = ?', [selfReqId]);
  });

  // -----------------------------------------------------------
  // 6. DÉCISIONS : REJET ET DEMANDE DE COMPLÉMENT
  // -----------------------------------------------------------
  it('8. Rejet : 400 REJECTION_REASON_REQUIRED si motif manquant ou trop court', async () => {
    const resNoMotif = await request(app)
      .post(`/api/v1/manager/requests/${testRequestId}/reject`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        version: 2,
        comment: '',
      });

    expect(resNoMotif.status).toBe(400);
    expect(resNoMotif.body.error.code).toBe('REJECTION_REASON_REQUIRED');
  });

  it('9. Demande d\'informations : 400 COMMENT_REQUIRED sans commentaire, accepté vers MISSING_INFORMATION', async () => {
    const resNoComment = await request(app)
      .post(`/api/v1/manager/requests/${testRequestId}/request-info`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        version: 2,
        comment: '',
      });

    expect(resNoComment.status).toBe(400);
    expect(resNoComment.body.error.code).toBe('COMMENT_REQUIRED');

    // Demande valide -> passage à MISSING_INFORMATION (étape 3)
    const resSuccess = await request(app)
      .post(`/api/v1/manager/requests/${testRequestId}/request-info`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        version: 2,
        comment: 'Veuillez préciser la forme juridique et fournir le Kbis de moins de 3 mois.',
      });

    expect(resSuccess.status).toBe(200);
    expect(resSuccess.body.result.status).toBe('MISSING_INFORMATION');
    expect(resSuccess.body.result.currentStep).toBe(3);

    // Remettre le dossier en étape 6 pour la suite des tests
    await pool.query(
      `UPDATE vendorrequest SET status = 'UNDER_REVIEW', current_step = 6, version = 4 WHERE id = ?`,
      [testRequestId]
    );
  });

  // -----------------------------------------------------------
  // 7. APPROBATION AVEC CONTRÔLE DE COMPLÉTUDE
  // -----------------------------------------------------------
  it('10. Approbation : 400 PROFILE_INCOMPLETE sans confirmation, accepté avec confirmation explicite et motif', async () => {
    // 10a. Refusé sans confirmation
    const resNoConfirm = await request(app)
      .post(`/api/v1/manager/requests/${testRequestId}/approve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        version: 4,
        comment: 'Validation sans confirmation.',
      });

    expect(resNoConfirm.status).toBe(400);
    expect(resNoConfirm.body.error.code).toBe('PROFILE_INCOMPLETE');
    expect(resNoConfirm.body.error.missingFields).toContain('country');

    // 10b. Accepté avec confirmation et motif
    const resApproved = await request(app)
      .post(`/api/v1/manager/requests/${testRequestId}/approve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        version: 4,
        confirmIncomplete: true,
        incompleteReason: 'Dérogation accordée : contrat cadre déjà signé par la direction des achats.',
      });

    expect(resApproved.status).toBe(200);
    expect(resApproved.body.result.status).toBe('APPROVED');
    expect(resApproved.body.result.currentStep).toBe(7);

    // Vérifier inscription de la dérogation dans audit_logs
    const [auditRows] = await pool.query(
      "SELECT * FROM audit_logs WHERE vendor_request_id = ? AND action = 'MANAGER_APPROVE_INCOMPLETE_PROFILE'",
      [testRequestId]
    );
    expect(auditRows.length).toBeGreaterThanOrEqual(1);
    expect(auditRows[0].new_data).toContain('approvedWithIncompleteData');
  });

  // -----------------------------------------------------------
  // 8. TEMPS RÉEL : SALLLE MANAGER & VIEWING
  // -----------------------------------------------------------
  it('11. Temps réel Socket.IO : événements manager:viewing reçus uniquement par la salle manager', async () => {
    let managerReceivedViewing = null;
    let agentReceivedViewing = null;

    managerSocketClient.on('manager:viewing', (data) => {
      managerReceivedViewing = data;
    });

    agentSocketClient.on('manager:viewing', (data) => {
      agentReceivedViewing = data;
    });

    // Le Manager annonce sa présence sur le dossier
    const resViewing = await request(app)
      .post(`/api/v1/manager/requests/${testRequestId}/viewing`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ action: 'START', ttlSeconds: 20 });

    expect(resViewing.status).toBe(200);
    expect(resViewing.body.viewing).toBe(true);

    // Attendre la diffusion websocket
    await new Promise((r) => setTimeout(r, 200));

    // Le client Manager a bien reçu l'événement
    expect(managerReceivedViewing).not.toBeNull();
    expect(managerReceivedViewing.requestId).toBe(testRequestId);
    expect(managerReceivedViewing.viewers.length).toBeGreaterThanOrEqual(1);

    // Le client Agent ne doit JAMAIS recevoir cet événement réservé aux Managers
    expect(agentReceivedViewing).toBeNull();
  });

  it('12. Endpoint de resynchronisation : GET /api/v1/manager/sync?since= renvoie les données récentes avec IBAN masqué', async () => {
    const resSync = await request(app)
      .get(`/api/v1/manager/sync?since=${new Date(Date.now() - 3600000).toISOString()}`)
      .set('Authorization', `Bearer ${managerToken}`);

    expect(resSync.status).toBe(200);
    expect(resSync.body.updatedRequests).toBeInstanceOf(Array);
    expect(resSync.body.recentAuditLogs).toBeInstanceOf(Array);

    const safeJson = JSON.stringify(resSync.body);
    expect(safeJson).not.toContain(rawTestIban);
  });
});
