import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { pool } from '../src/db/mysql.js';
import { executeTransition } from '../src/services/workflow.js';

describe('Workflow & State Machine (backend/src/services/workflow.js)', () => {
  let agentUser;
  let managerUser;
  let vendorUser;
  let testProject;
  let requestId;

  beforeAll(async () => {
    // 1. Créer un projet de test
    const projId = `prj_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO projects (id, code, name, countries, is_active)
       VALUES (?, 'TEST_WF', 'Workflow Test Project', '["FR"]', TRUE)`,
      [projId]
    );
    testProject = { id: projId, code: 'TEST_WF' };

    // 2. Créer les utilisateurs
    const aId = `usr_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'agent_wf@test.com', 'hash', 'agent', 'Agent Workflow', 'ACTIVE')`,
      [aId]
    );
    agentUser = { id: aId, role: 'agent', email: 'agent_wf@test.com' };

    const mId = `usr_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'manager_wf@test.com', 'hash', 'manager', 'Manager Workflow', 'ACTIVE')`,
      [mId]
    );
    managerUser = { id: mId, role: 'manager', email: 'manager_wf@test.com' };

    const vId = `usr_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, 'vendor_wf@test.com', 'hash', 'vendor', 'Vendor Workflow', 'ACTIVE')`,
      [vId]
    );
    vendorUser = { id: vId, role: 'vendor', email: 'vendor_wf@test.com' };

    // 3. Créer une demande initiale en PENDING (étape 4)
    requestId = `req_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, status, current_step, version, submitted_at)
       VALUES (?, ?, ?, 'PENDING', 4, 0, NOW())`,
      [requestId, testProject.id, vendorUser.id]
    );

    // Profil associé
    await pool.query(
      `INSERT INTO vendor_profiles (id, vendor_request_id, company_name, vat_number, iban, swift_bic)
       VALUES (?, ?, 'Acme WF Test SAS', 'FR12345678901', 'FR7630006000011234567890189', 'BNPAFRPPXXX')`,
      [`prf_${crypto.randomUUID()}`, requestId]
    );
  });

  afterAll(async () => {
    // Nettoyage
    await pool.query('DELETE FROM request_reviews WHERE vendor_request_id = ?', [requestId]);
    await pool.query('DELETE FROM erp_exports WHERE vendor_request_id = ?', [requestId]);
    await pool.query('DELETE FROM vendor_profiles WHERE vendor_request_id = ?', [requestId]);
    await pool.query('DELETE FROM vendorrequest WHERE id = ?', [requestId]);
    await pool.query('DELETE FROM vendor WHERE vendor_request_id = ?', [requestId]);
    await pool.query('DELETE FROM users WHERE id IN (?, ?, ?)', [agentUser.id, managerUser.id, vendorUser.id]);
    await pool.query('DELETE FROM projects WHERE id = ?', [testProject.id]);
  });

  it('1. Agent prend en charge (TAKE) : PENDING (4) -> UNDER_REVIEW (5)', async () => {
    const res = await executeTransition({
      requestId,
      action: 'TAKE',
      user: agentUser,
      version: 0,
    });

    expect(res.status).toBe('UNDER_REVIEW');
    expect(res.currentStep).toBe(5);
    expect(res.version).toBe(1);

    const [rows] = await pool.query('SELECT status, current_step, assigned_agent_id FROM vendorrequest WHERE id = ?', [requestId]);
    expect(rows[0].status).toBe('UNDER_REVIEW');
    expect(rows[0].current_step).toBe(5);
    expect(rows[0].assigned_agent_id).toBe(agentUser.id);
  });

  it('2. Refuse une transition invalide (Manager ne peut pas approuver à l\'étape 5)', async () => {
    await expect(
      executeTransition({
        requestId,
        action: 'APPROVE',
        user: managerUser,
        version: 1,
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INVALID_TRANSITION',
    });
  });

  it('3. Refuse si le motif est inférieur à 10 caractères pour REQUEST_INFO', async () => {
    await expect(
      executeTransition({
        requestId,
        action: 'REQUEST_INFO',
        user: agentUser,
        comment: 'Court',
        version: 1,
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'COMMENT_TOO_SHORT',
    });
  });

  it('4. Refuse en cas de conflit de version (verrouillage optimiste)', async () => {
    await expect(
      executeTransition({
        requestId,
        action: 'APPROVE_L1',
        user: agentUser,
        version: 0, // la version actuelle est 1
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'CONFLICT',
    });
  });

  it('5. Agent valide au niveau 1 (APPROVE_L1) : UNDER_REVIEW (5) -> UNDER_REVIEW (6)', async () => {
    const res = await executeTransition({
      requestId,
      action: 'APPROVE_L1',
      user: agentUser,
      comment: 'Contrôles niveau 1 conformes.',
      version: 1,
    });

    expect(res.status).toBe('UNDER_REVIEW');
    expect(res.currentStep).toBe(6);
    expect(res.version).toBe(2);

    const [rows] = await pool.query('SELECT status, current_step, agent_verified_by FROM vendorrequest WHERE id = ?', [requestId]);
    expect(rows[0].current_step).toBe(6);
    expect(rows[0].agent_verified_by).toBe(agentUser.id);
  });

  it('6. Séparation des tâches : l\'Agent L1 ne peut pas valider en tant que Manager', async () => {
    // Si un utilisateur a le rôle manager mais est celui qui a validé au niveau 1
    const dualUser = { id: agentUser.id, role: 'manager' };

    await expect(
      executeTransition({
        requestId,
        action: 'APPROVE',
        user: dualUser,
        version: 2,
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'DUTY_SEPARATION_VIOLATION',
    });
  });

  it('7. Manager renvoie à l\'Agent (RETURN) avec motif : UNDER_REVIEW (6) -> UNDER_REVIEW (5)', async () => {
    const res = await executeTransition({
      requestId,
      action: 'RETURN',
      user: managerUser,
      comment: 'Veuillez revérifier le certificat de TVA.',
      version: 2,
    });

    expect(res.currentStep).toBe(5);
    expect(res.version).toBe(3);
  });

  it('8. Agent re-valide L1 : UNDER_REVIEW (5) -> UNDER_REVIEW (6)', async () => {
    const res = await executeTransition({
      requestId,
      action: 'APPROVE_L1',
      user: agentUser,
      comment: 'Certificat vérifié et conforme.',
      version: 3,
    });

    expect(res.currentStep).toBe(6);
    expect(res.version).toBe(4);
  });

  it('9. Manager approuve définitivement (APPROVE) : UNDER_REVIEW (6) -> APPROVED (7)', async () => {
    const res = await executeTransition({
      requestId,
      action: 'APPROVE',
      user: managerUser,
      comment: 'Validation finale accordée.',
      version: 4,
    });

    expect(res.status).toBe('APPROVED');
    expect(res.currentStep).toBe(7);
    expect(res.sapSyncStatus).toBe('SYNCED');
    expect(res.sapReference).toMatch(/^SAP-TUI-/);

    // Vérifier écriture dans vendor
    const [vendors] = await pool.query('SELECT * FROM vendor WHERE vendor_request_id = ?', [requestId]);
    expect(vendors.length).toBe(1);
    expect(vendors[0].vendor_name).toBe('Acme WF Test SAS');
    expect(vendors[0].iban).toBe('FR7630006000011234567890189');

    // Vérifier enregistrement dans erp_exports
    const [exports] = await pool.query('SELECT * FROM erp_exports WHERE vendor_request_id = ?', [requestId]);
    expect(exports.length).toBe(1);
    expect(exports[0].status).toBe('SYNCED');
  });

  it('10. Dossier clos : toute nouvelle modification est rejetée (DOSSIER_CLOSED)', async () => {
    await expect(
      executeTransition({
        requestId,
        action: 'APPROVE',
        user: managerUser,
        version: 5,
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'DOSSIER_CLOSED',
    });
  });
});
