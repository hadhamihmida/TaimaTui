import request from 'supertest';
import { describe, it, expect, beforeAll } from 'vitest';
import app from '../src/app.js';
import { pool } from '../src/db/mysql.js';
import bcrypt from 'bcryptjs';

describe('Submission, Statuses, Timeline & Append-only Audit (Phase 6 - M2-05)', () => {
  let vendorToken = null;
  let vendorId = null;
  let requestId = null;

  const validPdfBuffer = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');

  beforeAll(async () => {
    const vEmail = `vendor_sub_${Date.now()}@test.com`;
    const hash = await bcrypt.hash('VendorStrongPass!2026', 12);
    vendorId = `usr_vsub_${Date.now()}`;
    requestId = `vreq_sub_${Date.now()}`;

    // Créer compte vendor
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
       VALUES (?, ?, ?, 'vendor', 'Fournisseur Soumission', 'ACTIVE', 'fr')`,
      [vendorId, vEmail, hash]
    );

    // Créer la demande
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, status, current_step, created_at)
       VALUES (?, 'project-western', ?, 'DRAFT', 1, NOW())`,
      [requestId, vendorId]
    );

    // Initialiser profil vide
    await pool.query(
      `INSERT INTO vendor_profiles (id, vendor_request_id, contact_email)
       VALUES (?, ?, ?)`,
      [`prof_sub_${Date.now()}`, requestId, vEmail]
    );

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: vEmail, password: 'VendorStrongPass!2026' });
    vendorToken = loginRes.body.accessToken;
  });

  it('1. Rejette la soumission d\'un dossier incomplet (400)', async () => {
    const res = await request(app)
      .post('/api/v1/vendor/request/submit')
      .set('Authorization', `Bearer ${vendorToken}`);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INCOMPLETE_DOSSIER');
    expect(res.body.error.missing.length).toBeGreaterThan(0);
  });

  it('2. Enregistre le profil complet avec IBAN et SWIFT valides', async () => {
    const res = await request(app)
      .put('/api/v1/vendor/request/profile')
      .set('Authorization', `Bearer ${vendorToken}`)
      .send({
        companyName: 'TUI Partner SAS',
        legalForm: 'SAS',
        vatNumber: 'FR12345678901',
        registrationNumber: '987654321',
        addressLine: '12 Avenue des Voyages',
        postalCode: '75008',
        city: 'Paris',
        country: 'FR',
        iban: 'FR76 3000 6000 0112 3456 7890 189',
        swiftBic: 'BNPAFRPPXXX',
        accountHolder: 'TUI Partner SAS',
        bankName: 'BNP Paribas',
        contactFirstName: 'Pierre',
        contactLastName: 'Dubois',
        contactEmail: 'contact@tuipartner.fr',
        contactPhone: '+33612345678',
        contactJobTitle: 'Directeur Administratif',
      });

    expect(res.status).toBe(200);
    expect(res.body.profile).toBeDefined();
  });

  it('3. Dépose les 4 pièces justificatives obligatoires (RIB, SWIFT, TAX_CERTIFICATE, VAT_CERTIFICATE)', async () => {
    const docsToUpload = [
      { type: 'RIB', name: 'rib_certifie.pdf' },
      { type: 'SWIFT', name: 'attestation_swift.pdf' },
      { type: 'TAX_CERTIFICATE', name: 'attestation_fiscale.pdf' },
      { type: 'VAT_CERTIFICATE', name: 'certificat_tva.pdf' },
    ];

    for (let i = 0; i < docsToUpload.length; i++) {
      const doc = docsToUpload[i];
      // Pour éviter le SHA-256 duplicate check, buffer unique par pièce
      const docBuffer = Buffer.from(`%PDF-1.4\n% Piece ${doc.type} ${Date.now()} ${i}\n%%EOF`);

      const res = await request(app)
        .post('/api/v1/vendor/request/documents')
        .set('Authorization', `Bearer ${vendorToken}`)
        .field('type', doc.type)
        .attach('file', docBuffer, doc.name);

      expect(res.status).toBe(201);
    }
  });

  it('4. Soumet avec succès le dossier complet -> passage à PENDING et étape 4', async () => {
    const res = await request(app)
      .post('/api/v1/vendor/request/submit')
      .set('Authorization', `Bearer ${vendorToken}`);

    expect(res.status).toBe(200);
    expect(res.body.request.status).toBe('PENDING');
    expect(res.body.request.currentStep).toBe(4);

    // Vérifier en base
    const [rows] = await pool.query('SELECT status, current_step, submitted_at FROM vendorrequest WHERE id = ?', [requestId]);
    expect(rows[0].status).toBe('PENDING');
    expect(rows[0].current_step).toBe(4);
    expect(rows[0].submitted_at).not.toBeNull();
  });

  it('5. Rejette toute tentative de resoumettre un dossier déjà en attente', async () => {
    const res = await request(app)
      .post('/api/v1/vendor/request/submit')
      .set('Authorization', `Bearer ${vendorToken}`);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('ALREADY_SUBMITTED');
  });

  it('6. Récupère la timeline complète du dossier avec tous les événements', async () => {
    const res = await request(app)
      .get('/api/v1/vendor/request/timeline')
      .set('Authorization', `Bearer ${vendorToken}`);

    expect(res.status).toBe(200);
    expect(res.body.currentStatus).toBe('PENDING');
    expect(res.body.timeline.length).toBeGreaterThan(0);
    const actions = res.body.timeline.map((e) => e.action);
    expect(actions).toContain('VENDOR_REQUEST_SUBMITTED');
  });

  it('7. Vérifie que la table audit_logs est strictement append-only (triggers anti-UPDATE et anti-DELETE)', async () => {
    const [logs] = await pool.query('SELECT id FROM audit_logs WHERE vendor_request_id = ? LIMIT 1', [requestId]);
    expect(logs.length).toBe(1);
    const logId = logs[0].id;

    // Tentative de mise à jour directe en SQL -> doit lever une exception trigger 45000
    await expect(
      pool.query('UPDATE audit_logs SET action = "FRAUD" WHERE id = ?', [logId])
    ).rejects.toThrow();

    // Tentative de suppression directe en SQL -> doit lever une exception trigger 45000
    await expect(
      pool.query('DELETE FROM audit_logs WHERE id = ?', [logId])
    ).rejects.toThrow();
  });
});

