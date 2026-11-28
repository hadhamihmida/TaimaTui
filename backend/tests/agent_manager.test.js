import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import app from '../src/app.js';
import { pool } from '../src/db/mysql.js';

describe('Modules M4 (Agent) & M9 (Manager) Integration Tests', () => {
  let agentToken;
  let managerToken;
  let requesterToken;
  let vendorToken;
  let vendorUser;
  let requesterUser;
  let agentUser;
  let managerUser;
  let westernProjectId;
  let nordicProjectId;
  let testRequestId;

  beforeAll(async () => {
    // 1. Récupérer les projets
    const [wRows] = await pool.query("SELECT id FROM projects WHERE code = 'WESTERN'");
    const [nRows] = await pool.query("SELECT id FROM projects WHERE code = 'NORDIC'");
    westernProjectId = wRows[0].id;
    nordicProjectId = nRows[0].id;

    // 2. Créer Agent avec périmètre WESTERN uniquement
    const aId = `usr_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'agent_scope_test@tui.com', 'hash', 'agent', 'Agent Western', 'ACTIVE')`,
      [aId]
    );
    await pool.query('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [aId, westernProjectId]);
    agentUser = { id: aId, email: 'agent_scope_test@tui.com', role: 'agent' };

    // 3. Créer Manager (360° tous projets)
    const mId = `usr_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'manager_test@tui.com', 'hash', 'manager', 'Manager Global', 'ACTIVE')`,
      [mId]
    );
    await pool.query('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?), (?, ?)', [mId, westernProjectId, mId, nordicProjectId]);
    managerUser = { id: mId, email: 'manager_test@tui.com', role: 'manager' };

    // 4. Créer Requester
    const rId = `usr_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'req_test@tui.com', 'hash', 'requester', 'Requester Western', 'ACTIVE')`,
      [rId]
    );
    await pool.query('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [rId, westernProjectId]);
    requesterUser = { id: rId, email: 'req_test@tui.com', role: 'requester' };

    // 5. Créer Vendor
    const vId = `usr_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'vnd_test@supplier.com', 'hash', 'vendor', 'Fournisseur Test', 'ACTIVE')`,
      [vId]
    );
    vendorUser = { id: vId, email: 'vnd_test@supplier.com', role: 'vendor' };

    // 6. Créer le dossier fournisseur sous WESTERN en statut PENDING (étape 4)
    testRequestId = `req_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, created_by, status, current_step, version, submitted_at)
       VALUES (?, ?, ?, ?, 'PENDING', 4, 0, NOW())`,
      [testRequestId, westernProjectId, vendorUser.id, requesterUser.id]
    );

    await pool.query(
      `INSERT INTO vendor_profiles (id, vendor_request_id, company_name, vat_number, iban, swift_bic, account_holder)
       VALUES (?, ?, 'Acme International SAS', 'FR44123456789', 'FR7630006000011234567890189', 'BNPAFRPPXXX', 'Acme International SAS')`,
      [`prf_${crypto.randomUUID()}`, testRequestId]
    );

    // Tokens JWT de test
    const { createAccessToken } = await import('../src/utils/tokens.js');
    agentToken = createAccessToken(agentUser);
    managerToken = createAccessToken(managerUser);
    requesterToken = createAccessToken(requesterUser);
    vendorToken = createAccessToken(vendorUser);
  });

  afterAll(async () => {
    await pool.query('DELETE FROM request_reviews WHERE vendor_request_id = ?', [testRequestId]);
    await pool.query('DELETE FROM erp_exports WHERE vendor_request_id = ?', [testRequestId]);
    await pool.query('DELETE FROM vendor_profiles WHERE vendor_request_id = ?', [testRequestId]);
    await pool.query('DELETE FROM vendorrequest WHERE id = ?', [testRequestId]);
    await pool.query('DELETE FROM vendor WHERE vendor_request_id = ?', [testRequestId]);
    await pool.query('DELETE FROM users WHERE id IN (?, ?, ?, ?)', [
      agentUser.id,
      managerUser.id,
      requesterUser.id,
      vendorUser.id,
    ]);
  });

  it('1. M4-01 : Agent consulte la file d\'attente filtrée par son périmètre', async () => {
    const res = await request(app)
      .get(`/api/v1/agent/queue?status=PENDING&q=Acme`)
      .set('Authorization', `Bearer ${agentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.items).toBeInstanceOf(Array);
    const item = res.body.items.find((i) => i.id === testRequestId);
    expect(item).toBeDefined();
    expect(item.status).toBe('PENDING');
    expect(item.currentStep).toBe(4);
    expect(item.risk).toBeDefined();
    expect(item.risk.level).toMatch(/^(LOW|MEDIUM|HIGH)$/);
  });

  it('2. M4-01 : Agent consulte son tableau de bord de compteurs', async () => {
    const res = await request(app)
      .get('/api/v1/agent/dashboard')
      .set('Authorization', `Bearer ${agentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.toProcessCount).toBeGreaterThanOrEqual(1);
  });

  it('3. M4-02 : Agent ouvre le dossier avec données, checklist et calcul de risque', async () => {
    const res = await request(app)
      .get(`/api/v1/agent/requests/${testRequestId}`)
      .set('Authorization', `Bearer ${agentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.request.id).toBe(testRequestId);
    expect(res.body.checklist).toBeInstanceOf(Array);
    expect(res.body.risk).toBeDefined();
    expect(res.body.risk.level).toBeDefined();

    // Contrôle de complétude du profil visible dans la checklist (avertissement)
    const completenessItem = res.body.checklist.find((c) => c.id === 'profile_completeness');
    expect(completenessItem).toBeDefined();
    expect(completenessItem.status).toBe('WARNING');
    expect(completenessItem.missingFields).toContain('country');
  });

  it('4. Contrôle de sécurité périmètre : tentative d\'accès hors projet renvoie 404 (non 403)', async () => {
    // Créer une demande sur NORDIC où l'Agent n'a pas accès
    const foreignReqId = `req_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, status, current_step)
       VALUES (?, ?, ?, 'PENDING', 4)`,
      [foreignReqId, nordicProjectId, vendorUser.id]
    );

    const res = await request(app)
      .get(`/api/v1/agent/requests/${foreignReqId}`)
      .set('Authorization', `Bearer ${agentToken}`);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');

    await pool.query('DELETE FROM vendorrequest WHERE id = ?', [foreignReqId]);
  });

  it('5. M4-03 : Agent prend en charge le dossier (PENDING -> UNDER_REVIEW, step 5)', async () => {
    const res = await request(app)
      .post(`/api/v1/agent/requests/${testRequestId}/take`)
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ version: 0 });

    expect(res.status).toBe(200);
    expect(res.body.result.status).toBe('UNDER_REVIEW');
    expect(res.body.result.currentStep).toBe(5);
  });

  it('6. M4-03 : Agent valide au niveau 1 (Valider niveau 1 -> étape 6 Manager)', async () => {
    const res = await request(app)
      .post(`/api/v1/agent/requests/${testRequestId}/status`)
      .set('Authorization', `Bearer ${agentToken}`)
      .send({
        action: 'APPROVE_L1',
        comment: 'Contrôles pièces et banque validés au niveau 1.',
        version: 1,
      });

    expect(res.status).toBe(200);
    expect(res.body.result.currentStep).toBe(6);
    expect(res.body.result.status).toBe('UNDER_REVIEW');
  });

  it('7. M9 : Manager consulte les KPI par projet', async () => {
    const res = await request(app)
      .get('/api/v1/manager/dashboard')
      .set('Authorization', `Bearer ${managerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.kpis).toBeDefined();
    expect(res.body.kpis.totalDossiers).toBeGreaterThanOrEqual(1);
    expect(res.body.projectBreakdown).toBeInstanceOf(Array);
  });

  it('8. M9 : Manager consulte la file des dossiers à approuver (étape 6)', async () => {
    const res = await request(app)
      .get('/api/v1/manager/requests?stage=6&pageSize=50')
      .set('Authorization', `Bearer ${managerToken}`);

    expect(res.status).toBe(200);
    const item = res.body.items.find((i) => i.id === testRequestId);
    expect(item).toBeDefined();
    expect(item.currentStep).toBe(6);
  });

  it('9. M9-01 : Manager approuve avec données incomplètes (refusé sans confirmation, refusé sans motif, accepté avec motif + export ERP pays dérivé)', async () => {
    // 9a. Tentative d'approbation sans confirmation explicite -> 400 PROFILE_INCOMPLETE
    const resNoConfirm = await request(app)
      .post(`/api/v1/manager/requests/${testRequestId}/approve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        version: 2,
        comment: 'Tentative sans confirmation explicite.',
      });

    expect(resNoConfirm.status).toBe(400);
    expect(resNoConfirm.body.error.code).toBe('PROFILE_INCOMPLETE');
    expect(resNoConfirm.body.error.missingFields).toContain('country');

    // 9b. Tentative avec confirmation mais sans motif -> 400 INCOMPLETE_REASON_REQUIRED
    const resNoMotif = await request(app)
      .post(`/api/v1/manager/requests/${testRequestId}/approve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        version: 2,
        confirmIncomplete: true,
        comment: '',
        incompleteReason: '',
      });

    expect(resNoMotif.status).toBe(400);
    expect(resNoMotif.body.error.code).toBe('INCOMPLETE_REASON_REQUIRED');

    // 9c. Approbation acceptée avec confirmation explicite et motif -> 200 APPROVED + export ERP
    const res = await request(app)
      .post(`/api/v1/manager/requests/${testRequestId}/approve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        version: 2,
        confirmIncomplete: true,
        incompleteReason: 'Dérogation accordée : contrat cadre Western existant.',
        comment: 'Validation finale accordée.',
      });

    expect(res.status).toBe(200);
    expect(res.body.result.status).toBe('APPROVED');
    expect(res.body.result.currentStep).toBe(7);
    expect(res.body.result.sapSyncStatus).toBe('SYNCED');

    // Vérifier écriture dans vendor
    const [vendors] = await pool.query('SELECT * FROM vendor WHERE vendor_request_id = ?', [testRequestId]);
    expect(vendors.length).toBe(1);
    expect(vendors[0].vendor_name).toBe('Acme International SAS');

    // Vérifier export ERP : country dérivé de l'IBAN (FR) et jamais null
    const [erpExports] = await pool.query('SELECT * FROM erp_exports WHERE vendor_request_id = ?', [testRequestId]);
    expect(erpExports.length).toBe(1);
    const payload = typeof erpExports[0].payload === 'string' ? JSON.parse(erpExports[0].payload) : erpExports[0].payload;
    expect(payload.country).toBe('FR');
    expect(payload.country).not.toBeNull();

    // Vérifier décision écrite dans audit_logs
    const [auditRows] = await pool.query(
      "SELECT * FROM audit_logs WHERE vendor_request_id = ? AND action = 'MANAGER_APPROVE_INCOMPLETE_PROFILE'",
      [testRequestId]
    );
    expect(auditRows.length).toBeGreaterThanOrEqual(1);
  });

  it('10. Sécurité & Non-divulgation : Demandeur et Fournisseur ne reçoivent JAMAIS le niveau de risque ni les commentaires internes', async () => {
    // Requester
    const resReq = await request(app)
      .get('/api/v1/requester/requests')
      .set('Authorization', `Bearer ${requesterToken}`);

    expect(resReq.status).toBe(200);
    for (const reqItem of resReq.body.requests) {
      expect(reqItem.risk).toBeUndefined();
      expect(reqItem.riskScore).toBeUndefined();
      expect(reqItem.reviewComment).toBeUndefined();
      expect(reqItem.decisionComment).toBeUndefined();
    }

    // Vendor
    const resVnd = await request(app)
      .get('/api/v1/vendor/request')
      .set('Authorization', `Bearer ${vendorToken}`);

    expect(resVnd.status).toBe(200);
    expect(resVnd.body.request.risk).toBeUndefined();
    expect(resVnd.body.request.risk_score).toBeUndefined();
  });

  it('11. M9-01 : Approbation finale en 1 clic sans confirmation lorsque le profil est complet', async () => {
    const completeReqId = `req_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, status, current_step, version, submitted_at, agent_verified_at, agent_verified_by)
       VALUES (?, ?, ?, 'UNDER_REVIEW', 6, 0, NOW(), NOW(), ?)`,
      [completeReqId, westernProjectId, vendorUser.id, agentUser.id]
    );

    await pool.query(
      `INSERT INTO vendor_profiles (
        id, vendor_request_id, company_name, legal_form, registration_number,
        address_line, postal_code, city, country,
        vat_number, iban, swift_bic, account_holder,
        contact_first_name, contact_last_name, contact_email
      ) VALUES (?, ?, 'Complete Profile SAS', 'SAS', '987654321', '10 Rue de la Paix', '75002', 'Paris', 'FR', 'FR99887766554', 'FR7630006000011234567890189', 'BNPAFRPPXXX', 'Complete Profile SAS', 'Alice', 'Martin', 'alice@complete.com')`,
      [`prf_${crypto.randomUUID()}`, completeReqId]
    );

    const res = await request(app)
      .post(`/api/v1/manager/requests/${completeReqId}/approve`)
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        version: 0,
        comment: 'Validation 1 clic sur dossier complet.',
      });

    expect(res.status).toBe(200);
    expect(res.body.result.status).toBe('APPROVED');
    expect(res.body.result.currentStep).toBe(7);
    expect(res.body.incompleteDataApproved).toBe(false);

    // Nettoyage
    await pool.query('DELETE FROM erp_exports WHERE vendor_request_id = ?', [completeReqId]);
    await pool.query('DELETE FROM request_reviews WHERE vendor_request_id = ?', [completeReqId]);
    await pool.query('DELETE FROM vendor_profiles WHERE vendor_request_id = ?', [completeReqId]);
    await pool.query('DELETE FROM vendorrequest WHERE id = ?', [completeReqId]);
    await pool.query('DELETE FROM vendor WHERE vendor_request_id = ?', [completeReqId]);
  });
});
