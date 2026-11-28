import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import http from 'node:http';
import { io as Client } from 'socket.io-client';
import app from '../src/app.js';
import { pool } from '../src/db/mysql.js';
import { initRealtime, getIO } from '../src/realtime.js';
import { createAccessToken } from '../src/utils/tokens.js';
import { computeChecklist } from '../src/services/checklist.js';
import { maskIban } from '../src/utils/validators.js';
import {
  normalizeText,
  sorensenDice,
  extractDateFromText,
  isDateOlderThanThreeMonths,
  extractFieldsFromText,
  classifyDocumentType,
  compareDocumentWithProfile,
  evaluateConsistency,
  reEvaluateDocumentsForRequest,
  getComparedFingerprint
} from '../src/services/docAnalysis.js';

function makeTextPdfBuffer(text) {
  const streamContent = `BT\n/F1 12 Tf\n100 700 Td\n(${text}) Tj\nET\n`;
  const streamLength = Buffer.byteLength(streamContent);
  const pdf =
`%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>
endobj
4 0 obj
<< /Length ${streamLength} >>
stream
${streamContent}endstream
endobj
5 0 obj
<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>
endobj
xref
0 6
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000262 00000 n 
0000000398 00000 n 
trailer
<< /Size 6 /Root 1 0 R >>
startxref
477
%%EOF`;
  return Buffer.from(pdf);
}

describe('Document Content Analysis & Profile Consistency (Points 1, 2, 3, 4, 6, 7)', () => {
  let server;
  let serverPort;
  let westernProjectId;

  let vendor1User, vendor1Token, vendor1RequestId, vendor1Socket;
  let vendor2User, vendor2Token, vendor2RequestId, vendor2Socket;
  let agentUser, agentToken, agentSocket;

  beforeAll(async () => {
    // 1. Démarrer serveur HTTP + Socket.IO
    server = http.createServer(app);
    initRealtime(server);
    await new Promise((resolve) => {
      server.listen(0, () => {
        serverPort = server.address().port;
        resolve();
      });
    });

    // 2. Projet
    const [projects] = await pool.query("SELECT id FROM projects WHERE code = 'WESTERN' LIMIT 1");
    westernProjectId = projects[0]?.id || 1;

    const runId = crypto.randomUUID().slice(0, 8);

    // 3. Fournisseur 1
    const v1Id = `usr_v1_${runId}`;
    const v1Email = `v1_${runId}@supplier.com`;
    vendor1RequestId = `req_v1_${runId}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, ?, 'hash123', 'vendor', 'Fournisseur Un', 'ACTIVE')`,
      [v1Id, v1Email]
    );
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, created_by, invited_by_user_id, status, current_step, version, submitted_at)
       VALUES (?, ?, ?, ?, ?, 'DRAFT', 2, 1, NULL)`,
      [vendor1RequestId, westernProjectId, v1Id, v1Id, v1Id]
    );
    await pool.query(
      `INSERT INTO vendor_profiles (id, vendor_request_id, company_name, iban, swift_bic, vat_number, registration_number, bank_name, account_holder, country, contact_first_name, contact_last_name, contact_email)
       VALUES (?, ?, 'Acme Solutions SAS', 'FR7630006000011234567890189', 'BNPAFRPPXXX', 'FR44123456789', '12345678900012', 'BNP PARIBAS', 'Acme Solutions SAS', 'FR', 'Pierre', 'Dubois', ?)`,
      [`prf_v1_${runId}`, vendor1RequestId, v1Email]
    );
    vendor1User = { id: v1Id, email: v1Email, role: 'vendor' };
    vendor1Token = createAccessToken(vendor1User);

    // 4. Fournisseur 2 (pour tester l'étanchéité et l'isolation)
    const v2Id = `usr_v2_${runId}`;
    const v2Email = `v2_${runId}@supplier.com`;
    vendor2RequestId = `req_v2_${runId}`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, ?, 'hash123', 'vendor', 'Fournisseur Deux', 'ACTIVE')`,
      [v2Id, v2Email]
    );
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, created_by, invited_by_user_id, status, current_step, version, submitted_at)
       VALUES (?, ?, ?, ?, ?, 'DRAFT', 2, 1, NULL)`,
      [vendor2RequestId, westernProjectId, v2Id, v2Id, v2Id]
    );
    await pool.query(
      `INSERT INTO vendor_profiles (id, vendor_request_id, company_name, iban, swift_bic, vat_number, country, contact_first_name, contact_last_name, contact_email)
       VALUES (?, ?, 'Autre Boite SAS', 'FR7630004000019876543210145', 'BNPAFRPPXXX', 'FR55987654321', 'FR', 'Jean', 'Valjean', ?)`,
      [`prf_v2_${runId}`, vendor2RequestId, v2Email]
    );
    vendor2User = { id: v2Id, email: v2Email, role: 'vendor' };
    vendor2Token = createAccessToken(vendor2User);

    // 5. Agent TUI
    const aId = `usr_agt_${runId}`;
    const aEmail = `agt_${runId}@tui.com`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, ?, 'hash123', 'agent', 'Agent TUI', 'ACTIVE')`,
      [aId, aEmail]
    );
    await pool.query('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [aId, westernProjectId]);
    agentUser = { id: aId, email: aEmail, role: 'agent', projectScope: ['WESTERN', westernProjectId] };
    agentToken = createAccessToken(agentUser);

    // 6. Connexions Sockets
    vendor1Socket = Client(`http://localhost:${serverPort}`, {
      auth: { token: vendor1Token },
      transports: ['websocket'],
    });
    vendor2Socket = Client(`http://localhost:${serverPort}`, {
      auth: { token: vendor2Token },
      transports: ['websocket'],
    });
    agentSocket = Client(`http://localhost:${serverPort}`, {
      auth: { token: agentToken },
      transports: ['websocket'],
    });

    await Promise.all([
      new Promise((resolve) => vendor1Socket.on('connect', resolve)),
      new Promise((resolve) => vendor2Socket.on('connect', resolve)),
      new Promise((resolve) => agentSocket.on('connect', resolve)),
    ]);
  });

  afterAll(async () => {
    if (vendor1Socket?.connected) vendor1Socket.disconnect();
    if (vendor2Socket?.connected) vendor2Socket.disconnect();
    if (agentSocket?.connected) agentSocket.disconnect();

    const io = getIO();
    if (io) io.close();
    if (server) server.close();

    // Nettoyage (audit_logs est append-only, pas de DELETE)
    const reqIds = [vendor1RequestId, vendor2RequestId].filter(Boolean);
    const uIds = [vendor1User?.id, vendor2User?.id, agentUser?.id].filter(Boolean);
    if (reqIds.length > 0) {
      await pool.query('DELETE FROM request_comments WHERE vendor_request_id IN (?)', [reqIds]);
      await pool.query('DELETE FROM documents WHERE vendor_request_id IN (?)', [reqIds]);
      await pool.query('DELETE FROM vendor_profiles WHERE vendor_request_id IN (?)', [reqIds]);
      await pool.query('DELETE FROM vendorrequest WHERE id IN (?)', [reqIds]);
    }
    if (uIds.length > 0) {
      await pool.query('DELETE FROM user_projects WHERE user_id IN (?)', [uIds]);
      await pool.query('DELETE FROM users WHERE id IN (?)', [uIds]);
    }
  });

  // ==========================================
  // POINT 1 : DEUX STATUTS DISTINCTS PAR PIÈCE
  // ==========================================
  describe('Point 1: Deux statuts distincts (format_status et content_status)', () => {
    it('persist les deux statuts en base avec format_status OK et content_status adéquat', async () => {
      const docId = `doc_${crypto.randomUUID()}`;
      await pool.query(
        `INSERT INTO documents (id, vendor_request_id, type, file_name, stored_name, mime_type, size_bytes, sha256, version, is_current, uploaded_by, format_status, content_status, content_details)
         VALUES (?, ?, 'RIB', 'rib.pdf', 'stored_rib.pdf', 'application/pdf', 1024, 'dummy_hash', 1, TRUE, ?, 'OK', 'EN_ANALYSE', JSON_OBJECT('status', 'pending'))`,
        [docId, vendor1RequestId, vendor1User.id]
      );

      const [rows] = await pool.query('SELECT format_status, content_status, content_details FROM documents WHERE id = ?', [docId]);
      expect(rows).toHaveLength(1);
      expect(rows[0].format_status).toBe('OK');
      expect(rows[0].content_status).toBe('EN_ANALYSE');

      await pool.query("UPDATE documents SET content_status = 'CONFORME' WHERE id = ?", [docId]);
      const [updated] = await pool.query('SELECT format_status, content_status FROM documents WHERE id = ?', [docId]);
      expect(updated[0].format_status).toBe('OK');
      expect(updated[0].content_status).toBe('CONFORME');
    });
  });

  // ==========================================
  // POINT 2 : PIPELINE D'ANALYSE
  // ==========================================
  describe('Point 2: Pipeline d\'analyse (extraction, classification du type, extraction d\'entités, comparaison)', () => {
    it('normalise correctement les textes et calcule la similarité Sørensen-Dice >= 0.85', () => {
      const norm1 = normalizeText('  Société Générale & Co. (Édition 2026) ');
      expect(norm1).toBe('SOCIETE GENERALE CO EDITION 2026');
      expect(sorensenDice('Acme International SAS', 'Acme International SAS')).toBe(1);
      expect(sorensenDice('ACME INTERNATIONAL SAS', 'ACME INTERNATIONAL')).toBeGreaterThanOrEqual(0.85);
      expect(sorensenDice('Société Générale', 'BNP Paribas')).toBeLessThan(0.4);
    });

    it('extrait les dates d\'émission et détecte si une date est supérieure à 3 mois (90 jours)', () => {
      const d1 = extractDateFromText('Délivré le 15/01/2026 à Paris');
      expect(d1).toBeInstanceOf(Date);
      expect(d1.getFullYear()).toBe(2026);
      expect(d1.getMonth()).toBe(0);

      const oldDate = new Date();
      oldDate.setMonth(oldDate.getMonth() - 5);
      expect(isDateOlderThanThreeMonths(oldDate)).toBe(true);

      const recentDate = new Date();
      recentDate.setDate(recentDate.getDate() - 10);
      expect(isDateOlderThanThreeMonths(recentDate)).toBe(false);
    });

    it('extrait fidèlement les entités (IBAN modulo 97, BIC, TVA, SIRET, Titulaire) depuis un texte', () => {
      const ribText = `
        RELEVE D'IDENTITE BANCAIRE
        Titulaire du compte :
        ACME SOLUTIONS SAS
        Domiciliation : BNP PARIBAS
        IBAN : FR76 3000 6000 0112 3456 7890 189
        BIC : BNPAFRPPXXX
        Siret : 123 456 789 00012
        TVA : FR44 123456789
      `;

      const entities = extractFieldsFromText(ribText);
      expect(entities.iban).toBe('FR7630006000011234567890189');
      expect(entities.bic).toBe('BNPAFRPPXXX');
      expect(entities.bankName).toBe('BNP PARIBAS');
      expect(entities.vatNumber).toBe('FR44123456789');
      expect(entities.registrationNumber).toBe('12345678900012');
    });

    it('CRITÈRE CLÉ : un fichier déposé comme RIB ne contenant aucun IBAN renvoie content_status = NON_CONFORME avec le message « ce fichier ne ressemble pas à un RIB »', () => {
      const nonBankingText = `
        UNIVERSITE DE NANTES - DEPARTEMENT INFORMATIQUE
        TP Programmation Java - Travaux Pratiques n°3
        Exercice : Implémentation d'un arbre binaire de recherche
      `;

      const entities = extractFieldsFromText(nonBankingText);
      expect(entities.iban).toBeNull();

      const classification = classifyDocumentType(nonBankingText, 'RIB', entities);
      expect(classification.typeMatch).toBe(false);
      expect(classification.reason).toBe('ce fichier ne ressemble pas à un RIB');

      const comparison = compareDocumentWithProfile('RIB', entities, { iban: 'FR7630006000011234567890189' }, classification);
      expect(comparison.contentStatus).toBe('NON_CONFORME');
      expect(comparison.summaryMessage).toBe('ce fichier ne ressemble pas à un RIB');
      expect(comparison.blockingErrors).toContain('ce fichier ne ressemble pas à un RIB');
    });
  });

  // ==========================================
  // POINT 3 : MATRICE DE COMPARAISON
  // ==========================================
  describe('Point 3: Matrice de comparaison complète par type de document', () => {
    const validProfile = {
      company_name: 'Acme Solutions SAS',
      iban: 'FR7630006000011234567890189',
      swift_bic: 'BNPAFRPPXXX',
      vat_number: 'FR44123456789',
      registration_number: '12345678900012',
      bank_name: 'BNP PARIBAS',
      account_holder: 'Acme Solutions SAS'
    };

    it('RIB : valide si IBAN et BIC concordent -> CONFORME', () => {
      const entities = {
        iban: 'FR7630006000011234567890189',
        bic: 'BNPAFRPPXXX',
        holderName: 'Acme Solutions SAS',
        bankName: 'BNP PARIBAS',
      };
      const classification = { typeMatch: true };
      const comp = compareDocumentWithProfile('RIB', entities, validProfile, classification);
      expect(comp.contentStatus).toBe('CONFORME');
      expect(comp.fields.find(f => f.name === 'iban').status).toBe('MATCH');
    });

    it('RIB : si l\'IBAN du document diffère de l\'IBAN du profil -> NON_CONFORME avec message explicite', () => {
      const entities = {
        iban: 'FR7630004000019876543210145',
        bic: 'BNPAFRPPXXX',
        holderName: 'Acme Solutions SAS',
      };
      const classification = { typeMatch: true };
      const comp = compareDocumentWithProfile('RIB', entities, validProfile, classification);
      expect(comp.contentStatus).toBe('NON_CONFORME');
      expect(comp.summaryMessage).toContain('IBAN du document');
      expect(comp.summaryMessage).toContain('≠ IBAN saisi');
    });

    it('RIB : si le profil n\'a pas encore d\'IBAN saisi -> EN_ATTENTE_DES_DONNEES', () => {
      const entities = { iban: 'FR7630006000011234567890189', bic: 'BNPAFRPPXXX' };
      const classification = { typeMatch: true };
      const comp = compareDocumentWithProfile('RIB', entities, { iban: null }, classification);
      expect(comp.contentStatus).toBe('EN_ATTENTE_DES_DONNEES');
      expect(comp.summaryMessage).toContain("Renseignez l'IBAN (et le titulaire)");
    });

    it('Attestation SWIFT/BIC : vérifie BIC et titulaire', () => {
      const entities = { bic: 'BNPAFRPPXXX', holderName: 'Acme Solutions SAS' };
      const comp = compareDocumentWithProfile('SWIFT', entities, validProfile, { typeMatch: true });
      expect(comp.contentStatus).toBe('CONFORME');
    });

    it('Régularité fiscale : alerte A_VERIFIER si date > 3 mois', () => {
      const oldDate = new Date();
      oldDate.setMonth(oldDate.getMonth() - 5);
      const entities = { companyName: 'Acme Solutions SAS', documentDate: oldDate.toISOString().slice(0, 10) };
      const comp = compareDocumentWithProfile('TAX_CERTIFICATE', entities, validProfile, { typeMatch: true });
      expect(comp.contentStatus).toBe('A_VERIFIER');
      expect(comp.warnings.some(w => w.includes('3 mois'))).toBe(true);
    });

    it('Assujettissement TVA : valide le numéro de TVA intracommunautaire', () => {
      const entities = { vatNumber: 'FR44123456789', companyName: 'Acme Solutions SAS' };
      const comp = compareDocumentWithProfile('VAT_CERTIFICATE', entities, validProfile, { typeMatch: true });
      expect(comp.contentStatus).toBe('CONFORME');
    });

    it('Kbis / Immatriculation : valide SIREN/SIRET et nom de la société', () => {
      const entities = { companyName: 'Acme Solutions SAS', registrationNumber: '12345678900012' };
      const comp = compareDocumentWithProfile('COMPANY_REGISTRATION', entities, validProfile, { typeMatch: true });
      expect(comp.contentStatus).toBe('CONFORME');
    });

    it('Autre document (OTHER) : aucune comparaison automatique (statut NON_VERIFIE)', () => {
      const entities = { extractedSnippet: 'Document annexe' };
      const comp = compareDocumentWithProfile('OTHER', entities, validProfile, { typeMatch: true });
      expect(comp.contentStatus).toBe('NON_VERIFIE');
      expect(comp.summaryMessage).toBe('Document non vérifié automatiquement');
    });
  });

  // ==========================================
  // POINT 4 : DÉCLENCHEURS & TEMPS RÉEL SOCKET.IO
  // ==========================================
  describe('Point 4: Déclencheurs, Réévaluation automatique et Temps Réel Socket.IO', () => {
    let uploadedRibDocId;
    let validRibDocId;

    const waitForDocAnalysis = (targetId) => new Promise((resolve) => {
      const handler = (data) => {
        if (data.documentId === targetId || data.docId === targetId) {
          vendor1Socket.off('document:analysis_updated', handler);
          resolve(data);
        }
      };
      vendor1Socket.on('document:analysis_updated', handler);
    });

    it('1. Upload d\'un faux RIB (TP Java) -> répond immédiatement 201 puis émet document:analysis_updated NON_CONFORME', async () => {
      const fakeRibBuffer = makeTextPdfBuffer('UNIVERSITE DE NANTES - TP Programmation Java Algorithmes et Structures de Donnees');

      const res = await request(app)
        .post('/api/v1/vendor/request/documents')
        .set('Authorization', `Bearer ${vendor1Token}`)
        .field('type', 'RIB')
        .attach('file', fakeRibBuffer, 'TP_Java_manuscrit.pdf');

      // Réponse HTTP immédiate sans bloquer sur l'analyse complète
      expect(res.status).toBe(201);
      expect(res.body.document).toBeDefined();
      expect(res.body.document.formatStatus).toBe('OK');
      expect(res.body.document.contentStatus).toBe('EN_ANALYSE');
      uploadedRibDocId = res.body.document.id;

      // Attente de l'événement Socket.IO asynchrone ciblé sur cette pièce
      const socketData = await waitForDocAnalysis(uploadedRibDocId);
      expect(socketData.documentId).toBe(uploadedRibDocId);
      expect(socketData.content_status).toBe('NON_CONFORME');
      expect(socketData.summaryMessage).toBe('ce fichier ne ressemble pas à un RIB');

      // Vérification en base
      const [rows] = await pool.query('SELECT content_status, ocr_error FROM documents WHERE id = ?', [uploadedRibDocId]);
      expect(rows[0].content_status).toBe('NON_CONFORME');
      expect(rows[0].ocr_error).toBe('ce fichier ne ressemble pas à un RIB');
    });

    it('2. Profil vide au dépôt -> content_status = EN_ATTENTE_DES_DONNEES', async () => {
      // Vider temporairement l'IBAN du profil
      await pool.query('UPDATE vendor_profiles SET iban = NULL WHERE vendor_request_id = ?', [vendor1RequestId]);

      const validRibBuffer = makeTextPdfBuffer('RELEVE IDENTITE BANCAIRE IBAN FR7630006000011234567890189 BIC BNPAFRPPXXX TITULAIRE ACME SOLUTIONS SAS');

      const res = await request(app)
        .post('/api/v1/vendor/request/documents')
        .set('Authorization', `Bearer ${vendor1Token}`)
        .field('type', 'RIB')
        .attach('file', validRibBuffer, 'rib_attente.pdf');

      expect(res.status).toBe(201);
      validRibDocId = res.body.document.id;

      const socketData = await waitForDocAnalysis(validRibDocId);
      expect(socketData.documentId).toBe(validRibDocId);
      expect(socketData.content_status).toBe('EN_ATTENTE_DES_DONNEES');
      expect(socketData.summaryMessage).toContain("Renseignez l'IBAN (et le titulaire) dans Mon Profil");
    });

    it('3. Correction du profil -> bascule le RIB en CONFORME sans nouvel upload', async () => {
      const waitPromise = waitForDocAnalysis(validRibDocId);

      const res = await request(app)
        .put('/api/v1/vendor/request/profile')
        .set('Authorization', `Bearer ${vendor1Token}`)
        .send({
          companyName: 'Acme Solutions SAS',
          legalForm: 'SAS',
          vatNumber: 'FR44123456789',
          registrationNumber: '12345678900012',
          addressLine: '10 Rue de la Paix',
          postalCode: '75001',
          city: 'Paris',
          country: 'FR',
          iban: 'FR76 3000 6000 0112 3456 7890 189',
          swiftBic: 'BNPAFRPPXXX',
          accountHolder: 'Acme Solutions SAS',
          bankName: 'BNP PARIBAS',
          contactFirstName: 'Pierre',
          contactLastName: 'Dubois',
          contactEmail: 'contact@acme.com',
          contactPhone: '+33123456789',
        });

      expect(res.status).toBe(200);

      // Le socket reçoit la notification de réévaluation automatique vers CONFORME
      const socketData = await waitPromise;
      expect(socketData.content_status).toBe('CONFORME');

      // Vérification en base de données
      const [currentRib] = await pool.query(
        "SELECT content_status FROM documents WHERE id = ?",
        [validRibDocId]
      );
      expect(currentRib[0].content_status).toBe('CONFORME');
    });

    it('4. Ne relance pas l\'analyse si ni le fichier ni les champs comparés n\'ont changé', async () => {
      // Sauvegarder exactement le même profil
      const currentProfile = {
        company_name: 'Acme Solutions SAS',
        iban: 'FR7630006000011234567890189',
        swift_bic: 'BNPAFRPPXXX',
        account_holder: 'Acme Solutions SAS',
        bank_name: 'BNP PARIBAS',
      };

      // Appel de reEvaluateDocumentsForRequest : doit détecter que l'empreinte n'a pas changé
      const results = await reEvaluateDocumentsForRequest(vendor1RequestId, currentProfile, pool, vendor1User.id);
      expect(results).toHaveLength(0); // Aucun document réévalué inutilement
    });

    it('5. Événement Socket.IO reçu par le bon fournisseur et l\'Agent, JAMAIS par un autre fournisseur', async () => {
      let vendor2ReceivedEvent = false;
      const v2Listener = () => { vendor2ReceivedEvent = true; };
      vendor2Socket.on('document:analysis_updated', v2Listener);

      const v1Promise = new Promise((resolve) => vendor1Socket.once('document:analysis_updated', resolve));
      const agentPromise = new Promise((resolve) => agentSocket.once('document:analysis_updated', resolve));

      // Forcer une réévaluation avec un nom légèrement mis à jour
      const updatedProfile = {
        company_name: 'Acme Solutions SAS France',
        iban: 'FR7630006000011234567890189',
        swift_bic: 'BNPAFRPPXXX',
        account_holder: 'Acme Solutions SAS',
      };

      await reEvaluateDocumentsForRequest(vendor1RequestId, updatedProfile, pool, vendor1User.id);

      const [v1Data, agentData] = await Promise.all([v1Promise, agentPromise]);
      expect(v1Data.requestId).toBe(vendor1RequestId);
      expect(agentData.requestId).toBe(vendor1RequestId);

      // Petite attente pour confirmer que Vendor 2 n'a absolument rien reçu
      await new Promise((r) => setTimeout(r, 200));
      expect(vendor2ReceivedEvent).toBe(false);
      vendor2Socket.off('document:analysis_updated', v2Listener);
    });
  });

  // ==========================================
  // POINT 6 : RÈGLES DE SOUMISSION & JUSTIFICATIONS
  // ==========================================
  describe('Point 6: Règles de soumission (blocage, avertissements, justifications)', () => {
    it('1. Bloque la soumission (409 DOCUMENT_CONTENT_BLOCKING) si le RIB est NON_CONFORME', async () => {
      // Déposer un RIB avec discordance d'IBAN
      const badRibDocId = `doc_bad_${crypto.randomUUID()}`;
      await pool.query(
        "UPDATE documents SET is_current = FALSE WHERE vendor_request_id = ? AND type = 'RIB'",
        [vendor1RequestId]
      );
      await pool.query(
        `INSERT INTO documents (id, vendor_request_id, type, file_name, stored_name, mime_type, size_bytes, sha256, version, is_current, uploaded_by, format_status, content_status, ocr_error, extracted_data)
         VALUES (?, ?, 'RIB', 'rib_frauduleux.pdf', 'fake.pdf', 'application/pdf', 2048, 'h_bad', 10, TRUE, ?, 'OK', 'NON_CONFORME', 'ce fichier ne ressemble pas à un RIB', ?)`,
        [badRibDocId, vendor1RequestId, vendor1User.id, JSON.stringify({ iban: 'FR7630004000019876543210145' })]
      );

      const res = await request(app)
        .post('/api/v1/vendor/request/submit')
        .set('Authorization', `Bearer ${vendor1Token}`);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('DOCUMENT_CONTENT_BLOCKING');
      expect(res.body.error.reasons.length).toBeGreaterThan(0);
      expect(res.body.error.reasons).toContain('ce fichier ne ressemble pas à un RIB');
    });

    it('2. Bloque la soumission (409 DOCUMENT_ANALYSIS_IN_PROGRESS) si une pièce est encore EN_ANALYSE', async () => {
      // Marquer temporairement le RIB à EN_ANALYSE
      await pool.query(
        "UPDATE documents SET content_status = 'EN_ANALYSE' WHERE vendor_request_id = ? AND type = 'RIB' AND is_current = TRUE",
        [vendor1RequestId]
      );

      const res = await request(app)
        .post('/api/v1/vendor/request/submit')
        .set('Authorization', `Bearer ${vendor1Token}`);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('DOCUMENT_ANALYSIS_IN_PROGRESS');
    });

    it('3. Autorise la soumission avec simple avertissement (ex: Kbis avec légère discordance / A_VERIFIER)', async () => {
      // 1. Rétablir le RIB à CONFORME
      await pool.query(
        "UPDATE documents SET content_status = 'CONFORME', ocr_error = NULL, extracted_data = ? WHERE vendor_request_id = ? AND type = 'RIB' AND is_current = TRUE",
        [JSON.stringify({ iban: 'FR7630006000011234567890189', bic: 'BNPAFRPPXXX' }), vendor1RequestId]
      );

      // 2. Déposer les pièces obligatoires manquantes
      const types = ['SWIFT', 'TAX_CERTIFICATE', 'VAT_CERTIFICATE'];
      for (const t of types) {
        await pool.query(
          `INSERT INTO documents (id, vendor_request_id, type, file_name, stored_name, mime_type, size_bytes, sha256, version, is_current, uploaded_by, format_status, content_status)
           VALUES (?, ?, ?, 'doc.pdf', 'stored.pdf', 'application/pdf', 1024, ?, 1, TRUE, ?, 'OK', 'CONFORME')`,
          [`doc_${t}_${crypto.randomUUID()}`, vendor1RequestId, t, crypto.randomUUID(), vendor1User.id]
        );
      }

      // 3. Déposer un Kbis avec avertissement A_VERIFIER (raison sociale différente)
      const kbisId = `doc_kbis_${crypto.randomUUID()}`;
      await pool.query(
        `INSERT INTO documents (id, vendor_request_id, type, file_name, stored_name, mime_type, size_bytes, sha256, version, is_current, uploaded_by, format_status, content_status, content_details)
         VALUES (?, ?, 'COMPANY_REGISTRATION', 'kbis.pdf', 'kbis.pdf', 'application/pdf', 1024, 'hash_kbis', 1, TRUE, ?, 'OK', 'A_VERIFIER', ?)`,
        [kbisId, vendor1RequestId, vendor1User.id, JSON.stringify({
          summaryMessage: 'Raison sociale du Kbis différente de celle saisie.',
          warnings: ['Raison sociale du Kbis différente de celle saisie.'],
          blockingErrors: []
        })]
      );

      // La soumission doit réussir malgré l'avertissement Kbis
      const res = await request(app)
        .post('/api/v1/vendor/request/submit')
        .set('Authorization', `Bearer ${vendor1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.request.status).toBe('PENDING');

      // Vérifier que la checklist visible par l'Agent contient bien un avertissement WARNING pour le Kbis
      const [docs] = await pool.query('SELECT * FROM documents WHERE vendor_request_id = ? AND is_current = TRUE', [vendor1RequestId]);
      const [profiles] = await pool.query('SELECT * FROM vendor_profiles WHERE vendor_request_id = ?', [vendor1RequestId]);
      const checklist = await computeChecklist({ id: vendor1RequestId }, profiles[0], docs);

      const kbisWarning = checklist.find((c) => c.id === 'doc_warning_company_registration' || c.id === 'doc_check_company_registration');
      expect(kbisWarning).toBeDefined();
      expect(kbisWarning.status).toBe('WARNING');
    });

    it('4. Le fournisseur peut ajouter un commentaire de justification (EXTERNAL) lié à une pièce, visible dans la fiche de l\'Agent', async () => {
      const [kbisDoc] = await pool.query(
        "SELECT id FROM documents WHERE vendor_request_id = ? AND type = 'COMPANY_REGISTRATION' AND is_current = TRUE",
        [vendor1RequestId]
      );
      const kbisId = kbisDoc[0].id;

      // Le fournisseur poste sa justification liée à la pièce
      const postCommentRes = await request(app)
        .post(`/api/v1/comments/requests/${vendor1RequestId}`)
        .set('Authorization', `Bearer ${vendor1Token}`)
        .send({
          content: 'Extrait Kbis en cours d\'actualisation suite au déménagement de notre siège.',
          documentId: kbisId,
        });

      expect(postCommentRes.status).toBe(201);
      expect(postCommentRes.body.comment.documentId).toBe(kbisId);
      expect(postCommentRes.body.comment.visibility).toBe('EXTERNAL');

      // L'Agent consulte la fiche du dossier (GET /agent/requests/:id)
      const agentRes = await request(app)
        .get(`/api/v1/agent/requests/${vendor1RequestId}`)
        .set('Authorization', `Bearer ${agentToken}`);

      expect(agentRes.status).toBe(200);
      expect(agentRes.body.comments.length).toBeGreaterThan(0);

      const foundComment = agentRes.body.comments.find((c) => c.document_id === kbisId || c.documentId === kbisId);
      expect(foundComment).toBeDefined();
      expect(foundComment.content).toContain('Extrait Kbis en cours');

      // Vérifier que la justification est aussi attachée au document
      const agentDoc = agentRes.body.documents.find((d) => d.id === kbisId);
      expect(agentDoc.justificationComment).toContain('Extrait Kbis en cours');
    });

    it('5. Accès à l\'analyse d\'un autre fournisseur -> 404 + trace d\'audit', async () => {
      const [v1Doc] = await pool.query(
        "SELECT id FROM documents WHERE vendor_request_id = ? AND is_current = TRUE LIMIT 1",
        [vendor1RequestId]
      );
      const targetDocId = v1Doc[0].id;

      // Vendor 2 tente de consulter l'analyse de la pièce de Vendor 1
      const res = await request(app)
        .get(`/api/v1/vendor/request/documents/${targetDocId}/analysis`)
        .set('Authorization', `Bearer ${vendor2Token}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('DOCUMENT_NOT_FOUND');

      // Vérifier la trace d'audit créée
      const [logs] = await pool.query(
        "SELECT * FROM audit_logs WHERE performed_by = ? AND action = 'UNAUTHORIZED_DOCUMENT_ANALYSIS_ACCESS' ORDER BY timestamp DESC LIMIT 1",
        [vendor2User.id]
      );
      expect(logs).toHaveLength(1);
    });

    it('6. Aucun IBAN en clair dans audit_logs ni dans les réponses d\'analyse', async () => {
      // 1. Consultation de l'analyse par le propriétaire légitime
      const [ribDoc] = await pool.query(
        "SELECT id FROM documents WHERE vendor_request_id = ? AND type = 'RIB' AND is_current = TRUE",
        [vendor1RequestId]
      );
      const res = await request(app)
        .get(`/api/v1/vendor/request/documents/${ribDoc[0].id}/analysis`)
        .set('Authorization', `Bearer ${vendor1Token}`);

      expect(res.status).toBe(200);
      const responseStr = JSON.stringify(res.body);
      // L'IBAN ne doit jamais apparaître en clair dans la réponse
      expect(responseStr).not.toContain('FR7630006000011234567890189');

      // 2. Vérification dans audit_logs
      const [logs] = await pool.query(
        'SELECT new_data, old_data FROM audit_logs WHERE vendor_request_id = ?',
        [vendor1RequestId]
      );
      expect(logs.length).toBeGreaterThan(0);
      for (const log of logs) {
        const fullLogStr = `${JSON.stringify(log.new_data)} ${JSON.stringify(log.old_data)}`;
        expect(fullLogStr).not.toContain('FR7630006000011234567890189');
      }
    });
  });
});
