import request from 'supertest';
import { describe, it, expect, beforeAll } from 'vitest';
import app from '../src/app.js';
import { pool } from '../src/db/mysql.js';
import bcrypt from 'bcryptjs';

describe('Secure Document Management Tests (Phase 5 - M2-03)', () => {
  let vendorToken = null;
  let vendorId = null;
  let otherVendorToken = null;
  let uploadedDocId = null;

  // Création de buffers de test
  const validPdfBuffer = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
  const validPngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const fakePdfBuffer = Buffer.from('MZ... FAKE EXECUTABLE DISGUISED AS PDF');

  beforeAll(async () => {
    // 1. Créer le compte Vendor principal
    const vEmail = `vendor_doc_${Date.now()}@test.com`;
    const hash = await bcrypt.hash('VendorStrongPass!2026', 12);
    vendorId = `usr_v_${Date.now()}`;

    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
       VALUES (?, ?, ?, 'vendor', 'Fournisseur Docs', 'ACTIVE', 'fr')`,
      [vendorId, vEmail, hash]
    );

    // Créer la vendorrequest
    const reqId = `vreq_doc_${Date.now()}`;
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, status, current_step, created_at)
       VALUES (?, 'project-western', ?, 'DRAFT', 2, NOW())`,
      [reqId, vendorId]
    );

    // Initialiser profil
    await pool.query(
      `INSERT INTO vendor_profiles (id, vendor_request_id, company_name, contact_email)
       VALUES (?, ?, 'Docs SARL', ?)`,
      [`prof_${Date.now()}`, reqId, vEmail]
    );

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: vEmail, password: 'VendorStrongPass!2026' });
    vendorToken = loginRes.body.accessToken;

    // 2. Créer un second Vendor (pour tester l'isolation de propriété)
    const otherEmail = `other_v_${Date.now()}@test.com`;
    const otherId = `usr_v2_${Date.now()}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status, locale)
       VALUES (?, ?, ?, 'vendor', 'Autre Fournisseur', 'ACTIVE', 'fr')`,
      [otherId, otherEmail, hash]
    );
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, status, current_step, created_at)
       VALUES (?, 'project-western', ?, 'DRAFT', 1, NOW())`,
      [`vreq_other_${Date.now()}`, otherId]
    );
    const otherLoginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: otherEmail, password: 'VendorStrongPass!2026' });
    otherVendorToken = otherLoginRes.body.accessToken;
  });

  it('1. Téléverse un document valide (RIB en PDF) avec succès', async () => {
    const res = await request(app)
      .post('/api/v1/vendor/request/documents')
      .set('Authorization', `Bearer ${vendorToken}`)
      .field('type', 'RIB')
      .attach('file', validPdfBuffer, 'releve_identite_bancaire.pdf');

    expect(res.status).toBe(201);
    expect(res.body.document).toBeDefined();
    expect(res.body.document.type).toBe('RIB');
    expect(res.body.document.version).toBe(1);
    expect(res.body.document.isCurrent).toBe(true);

    uploadedDocId = res.body.document.id;
  });

  it('2. Rejette un faux PDF (.exe déguisé) via vérification des octets magiques (415)', async () => {
    const res = await request(app)
      .post('/api/v1/vendor/request/documents')
      .set('Authorization', `Bearer ${vendorToken}`)
      .field('type', 'SWIFT')
      .attach('file', fakePdfBuffer, 'trojan_disguised.pdf');

    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('3. Rejette un document strictement doublon (même SHA-256) (409)', async () => {
    const res = await request(app)
      .post('/api/v1/vendor/request/documents')
      .set('Authorization', `Bearer ${vendorToken}`)
      .field('type', 'TAX_CERTIFICATE')
      .attach('file', validPdfBuffer, 'identique.pdf');

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DUPLICATE_DOCUMENT');
  });

  it('4. Gère le versioning : le remplacement d\'une pièce passe en version 2', async () => {
    // Nouveau contenu PDF différent
    const newPdfBuffer = Buffer.from('%PDF-1.4\n% Nouvelle version du RIB\n%%EOF');

    const res = await request(app)
      .post('/api/v1/vendor/request/documents')
      .set('Authorization', `Bearer ${vendorToken}`)
      .field('type', 'RIB') // Même type que test 1
      .attach('file', newPdfBuffer, 'nouveau_rib.pdf');

    expect(res.status).toBe(201);
    expect(res.body.document.type).toBe('RIB');
    expect(res.body.document.version).toBe(2);
    expect(res.body.document.isCurrent).toBe(true);

    // Vérifier en base : l'ancienne version n'est plus is_current
    const [rows] = await pool.query('SELECT version, is_current FROM documents WHERE id = ?', [uploadedDocId]);
    expect(rows[0].version).toBe(1);
    expect(rows[0].is_current).toBe(0);
  });

  it('5. Téléchargement sécurisé avec en-têtes Content-Disposition et nosniff', async () => {
    const res = await request(app)
      .get(`/api/v1/vendor/request/documents/${uploadedDocId}/download`)
      .set('Authorization', `Bearer ${vendorToken}`);

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('6. Isolation de propriété : un autre Vendor ne peut pas télécharger ce document (404)', async () => {
    const res = await request(app)
      .get(`/api/v1/vendor/request/documents/${uploadedDocId}/download`)
      .set('Authorization', `Bearer ${otherVendorToken}`);

    expect(res.status).toBe(404);
  });

  it('7. Suppression d\'un document en état DRAFT', async () => {
    const res = await request(app)
      .delete(`/api/v1/vendor/request/documents/${uploadedDocId}`)
      .set('Authorization', `Bearer ${vendorToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });
});

