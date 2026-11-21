import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import http from 'node:http';
import { io as Client } from 'socket.io-client';
import app from '../src/app.js';
import { pool } from '../src/db/mysql.js';
import { createAccessToken } from '../src/utils/tokens.js';
import { initRealtime, getIO, emitToRooms, emitToProject } from '../src/realtime.js';
import { evaluateConsistency } from '../src/services/docAnalysis.js';

describe('Real-Time, Project Visibility, Comments & Consistency Integration Tests', () => {
  let server;
  let serverPort;
  let westernProjectId;
  let nordicProjectId;

  let requester1User, requester1Token;
  let requester2User, requester2Token;
  let vendorUser, vendorToken;
  let agentUser, agentToken;
  let managerUser, managerToken;

  let testRequestId;

  beforeAll(async () => {
    // 1. Projets
    const [wRows] = await pool.query("SELECT id FROM projects WHERE code = 'WESTERN'");
    const [nRows] = await pool.query("SELECT id FROM projects WHERE code = 'NORDIC'");
    westernProjectId = wRows[0].id;
    nordicProjectId = nRows[0].id;

    // 2. Démarrer un serveur HTTP avec Socket.IO pour les tests réseau
    server = http.createServer(app);
    initRealtime(server);
    await new Promise((resolve) => {
      server.listen(0, () => {
        serverPort = server.address().port;
        resolve();
      });
    });

    // Nettoyage préalable des comptes résiduels
    const [oldUsers] = await pool.query("SELECT id FROM users WHERE email LIKE '%_rt@%'");
    if (oldUsers.length > 0) {
      const oldIds = oldUsers.map((u) => u.id);
      await pool.query('DELETE FROM request_comments WHERE author_id IN (?)', [oldIds]);
      await pool.query('DELETE FROM user_projects WHERE user_id IN (?)', [oldIds]);
      await pool.query('DELETE FROM vendor_profiles WHERE vendor_request_id IN (SELECT id FROM vendorrequest WHERE vendor_user_id IN (?) OR invited_by_user_id IN (?))', [oldIds, oldIds]);
      await pool.query('DELETE FROM vendorrequest WHERE vendor_user_id IN (?) OR invited_by_user_id IN (?)', [oldIds, oldIds]);
      await pool.query('DELETE FROM users WHERE id IN (?)', [oldIds]);
    }

    const runId = crypto.randomUUID().slice(0, 8);

    // 3. Créer Utilisateurs
    const r1Id = `usr_${crypto.randomUUID()}`;
    const r1Email = `req1_rt_${runId}@tui.com`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, ?, 'hash', 'requester', 'Requester Un', 'ACTIVE')`,
      [r1Id, r1Email]
    );
    await pool.query('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [r1Id, westernProjectId]);
    requester1User = { id: r1Id, email: r1Email, role: 'requester', projectScope: ['WESTERN', westernProjectId] };
    requester1Token = createAccessToken(requester1User);

    const r2Id = `usr_${crypto.randomUUID()}`;
    const r2Email = `req2_rt_${runId}@tui.com`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, ?, 'hash', 'requester', 'Requester Deux', 'ACTIVE')`,
      [r2Id, r2Email]
    );
    await pool.query('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [r2Id, westernProjectId]);
    requester2User = { id: r2Id, email: r2Email, role: 'requester', projectScope: ['WESTERN', westernProjectId] };
    requester2Token = createAccessToken(requester2User);

    const vId = `usr_${crypto.randomUUID()}`;
    const vEmail = `vnd_rt_${runId}@supplier.com`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, ?, 'hash', 'vendor', 'Fournisseur RT', 'ACTIVE')`,
      [vId, vEmail]
    );
    vendorUser = { id: vId, email: vEmail, role: 'vendor' };
    vendorToken = createAccessToken(vendorUser);

    const aId = `usr_${crypto.randomUUID()}`;
    const aEmail = `agt_rt_${runId}@tui.com`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, ?, 'hash', 'agent', 'Agent RT', 'ACTIVE')`,
      [aId, aEmail]
    );
    await pool.query('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [aId, westernProjectId]);
    agentUser = { id: aId, email: aEmail, role: 'agent', projectScope: ['WESTERN', westernProjectId] };
    agentToken = createAccessToken(agentUser);

    const mId = `usr_${crypto.randomUUID()}`;
    const mEmail = `mgr_rt_${runId}@tui.com`;
    await pool.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, status)
       VALUES (?, ?, 'hash', 'manager', 'Manager RT', 'ACTIVE')`,
      [mId, mEmail]
    );
    await pool.query('INSERT INTO user_projects (user_id, project_id) VALUES (?, ?)', [mId, westernProjectId]);
    managerUser = { id: mId, email: mEmail, role: 'manager', projectScope: ['WESTERN', westernProjectId] };
    managerToken = createAccessToken(managerUser);

    // 4. Dossier de test invité par Requester 1 sur projet WESTERN
    testRequestId = `req_${crypto.randomUUID()}`;
    await pool.query(
      `INSERT INTO vendorrequest (id, project_id, vendor_user_id, created_by, invited_by_user_id, status, current_step, version, submitted_at)
       VALUES (?, ?, ?, ?, ?, 'PENDING', 4, 1, NOW())`,
      [testRequestId, westernProjectId, vendorUser.id, requester1User.id, requester1User.id]
    );

    await pool.query(
      `INSERT INTO vendor_profiles (id, vendor_request_id, company_name, vat_number, iban, swift_bic, account_holder)
       VALUES (?, ?, 'RT Logistics SAS', 'FR44123456789', 'FR7630006000011234567890189', 'BNPAFRPPXXX', 'RT Logistics SAS')`,
      [`prf_${crypto.randomUUID()}`, testRequestId]
    );
  });

  afterAll(async () => {
    const io = getIO();
    if (io) {
      io.close();
    }
    if (server) {
      server.close();
    }
    if (testRequestId) {
      await pool.query('DELETE FROM request_comments WHERE vendor_request_id = ?', [testRequestId]);
      await pool.query('DELETE FROM documents WHERE vendor_request_id = ?', [testRequestId]);
      await pool.query('DELETE FROM vendor_profiles WHERE vendor_request_id = ?', [testRequestId]);
      await pool.query('DELETE FROM vendorrequest WHERE id = ?', [testRequestId]);
    }
    const userIds = [
      requester1User?.id,
      requester2User?.id,
      vendorUser?.id,
      agentUser?.id,
      managerUser?.id,
    ].filter(Boolean);
    if (userIds.length > 0) {
      await pool.query('DELETE FROM user_projects WHERE user_id IN (?)', [userIds]);
      await pool.query('DELETE FROM users WHERE id IN (?)', [userIds]);
    }
  });

  // ------------------------------------------------------------------------
  // Pillar A : TEMPS RÉEL (Socket.IO, Authentification, Isolation des salons)
  // ------------------------------------------------------------------------
  describe('Pillar A : Temps Réel (Socket.IO)', () => {
    it('refuse une connexion Socket.IO sans token valide', async () => {
      const socket = Client(`http://localhost:${serverPort}`, {
        transports: ['websocket'],
        reconnection: false,
        auth: { token: 'invalid-token' },
      });

      const err = await new Promise((resolve) => {
        socket.on('connect_error', (e) => resolve(e));
        socket.on('connect', () => resolve(null));
      });

      expect(err).toBeTruthy();
      expect(err.message).toMatch(/authentification|invalid|jeton/i);
      socket.disconnect();
    });

    it('accepte une connexion Socket.IO authentifiée et délivre les événements ciblés par salon', async () => {
      const clientAgent = Client(`http://localhost:${serverPort}`, {
        transports: ['websocket'],
        auth: { token: agentToken },
      });

      await new Promise((resolve) => clientAgent.on('connect', resolve));
      expect(clientAgent.connected).toBe(true);

      // Écouter un événement sur le salon rôle
      const receivedEventPromise = new Promise((resolve) => {
        clientAgent.on('request:submitted', (data) => resolve(data));
      });

      // Émettre l'événement côté serveur avec UNIQUEMENT des identifiants (Pillar A)
      emitToRooms(['role:agent'], 'request:submitted', {
        action: 'SUBMIT',
        requestId: testRequestId,
        projectId: westernProjectId,
        version: 1,
      });

      const payload = await receivedEventPromise;
      expect(payload).toMatchObject({
        action: 'SUBMIT',
        requestId: testRequestId,
        projectId: westernProjectId,
        version: 1,
      });

      // Règle stricte : jamais d'IBAN, ni de risque, ni de commentaire dans le socket
      expect(payload.iban).toBeUndefined();
      expect(payload.risk).toBeUndefined();
      expect(payload.content).toBeUndefined();

      clientAgent.disconnect();
    });
  });

  // ------------------------------------------------------------------------
  // Pillar B : VISIBILITÉ PAR PROJET ET « INVITÉ PAR »
  // ------------------------------------------------------------------------
  describe('Pillar B : Visibilité par Projet et « Invité par »', () => {
    it('permet à Requester 2 de voir les dossiers invités par son collègue Requester 1 sur le même projet', async () => {
      const res = await request(app)
        .get('/api/v1/requester/requests')
        .set('Authorization', `Bearer ${requester2Token}`);

      expect(res.status).toBe(200);
      const found = res.body.requests.find((r) => r.id === testRequestId);
      expect(found).toBeDefined();
      expect(found.invitedBy).toBeDefined();
      expect(found.invitedBy.id).toBe(requester1User.id);
      expect(found.invitedBy.fullName).toBe('Requester Un');
    });

    it('filtre correctement les dossiers selon le paramètre invitedBy (me / all / collègue)', async () => {
      // Filtrer par "me" pour Requester 2 -> Ne doit pas contenir testRequestId (invité par Requester 1)
      const resMe = await request(app)
        .get('/api/v1/requester/requests?invitedBy=me')
        .set('Authorization', `Bearer ${requester2Token}`);

      expect(resMe.status).toBe(200);
      const foundInMe = resMe.body.requests.find((r) => r.id === testRequestId);
      expect(foundInMe).toBeUndefined();

      // Filtrer par le collègue Requester 1 -> Doit contenir testRequestId
      const resColleague = await request(app)
        .get(`/api/v1/requester/requests?invitedBy=${requester1User.id}`)
        .set('Authorization', `Bearer ${requester2Token}`);

      expect(resColleague.status).toBe(200);
      const foundInColleague = resColleague.body.requests.find((r) => r.id === testRequestId);
      expect(foundInColleague).toBeDefined();
    });

    it('retourne la liste des collègues sur les mêmes projets via /colleagues', async () => {
      const res = await request(app)
        .get('/api/v1/requester/colleagues')
        .set('Authorization', `Bearer ${requester2Token}`);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.colleagues)).toBe(true);
      const r1 = res.body.colleagues.find((c) => c.id === requester1User.id);
      expect(r1).toBeDefined();
    });
  });

  // ------------------------------------------------------------------------
  // Pillar C : COMMENTAIRES ET VISIBILITÉ STRICTE (EXTERNAL vs INTERNAL)
  // ------------------------------------------------------------------------
  describe('Pillar C : Commentaires & Visibilité Serveur Stricte', () => {
    let externalCommentId;
    let internalCommentId;

    it('permet au Fournisseur de publier un commentaire EXTERNAL', async () => {
      const res = await request(app)
        .post(`/api/v1/comments/requests/${testRequestId}`)
        .set('Authorization', `Bearer ${vendorToken}`)
        .send({
          content: 'Bonjour, voici les informations complémentaires demandées.',
          visibility: 'EXTERNAL',
        });

      expect(res.status).toBe(201);
      expect(res.body.comment).toBeDefined();
      expect(res.body.comment.visibility).toBe('EXTERNAL');
      expect(res.body.comment.author_role).toBe('vendor');
      externalCommentId = res.body.comment.id;
    });

    it('interdit au Fournisseur de créer une note INTERNAL (forcé en EXTERNAL par le serveur)', async () => {
      const res = await request(app)
        .post(`/api/v1/comments/requests/${testRequestId}`)
        .set('Authorization', `Bearer ${vendorToken}`)
        .send({
          content: 'Tentative de créer une note interne',
          visibility: 'INTERNAL',
        });

      expect(res.status).toBe(201);
      expect(res.body.comment.visibility).toBe('EXTERNAL');
    });

    it('permet à l\'Agent de publier une note INTERNAL confidentielle', async () => {
      const res = await request(app)
        .post(`/api/v1/comments/requests/${testRequestId}`)
        .set('Authorization', `Bearer ${agentToken}`)
        .send({
          content: 'Note interne Agent : RIB vérifié manuellement, cohérence confirmée.',
          visibility: 'INTERNAL',
        });

      expect(res.status).toBe(201);
      expect(res.body.comment.visibility).toBe('INTERNAL');
      internalCommentId = res.body.comment.id;
    });

    it('masque les notes INTERNAL au Fournisseur', async () => {
      const res = await request(app)
        .get(`/api/v1/comments/requests/${testRequestId}`)
        .set('Authorization', `Bearer ${vendorToken}`);

      expect(res.status).toBe(200);
      const comments = res.body.comments;
      expect(comments.some((c) => c.id === externalCommentId)).toBe(true);
      expect(comments.some((c) => c.id === internalCommentId)).toBe(false);
      expect(comments.every((c) => c.visibility === 'EXTERNAL')).toBe(true);
    });

    it('masque les notes INTERNAL au Demandeur', async () => {
      const res = await request(app)
        .get(`/api/v1/comments/requests/${testRequestId}`)
        .set('Authorization', `Bearer ${requester1Token}`);

      expect(res.status).toBe(200);
      const comments = res.body.comments;
      expect(comments.some((c) => c.id === externalCommentId)).toBe(true);
      expect(comments.some((c) => c.id === internalCommentId)).toBe(false);
    });

    it('affiche les notes EXTERNAL et INTERNAL au Manager', async () => {
      const res = await request(app)
        .get(`/api/v1/comments/requests/${testRequestId}`)
        .set('Authorization', `Bearer ${managerToken}`);

      expect(res.status).toBe(200);
      const comments = res.body.comments;
      expect(comments.some((c) => c.id === externalCommentId)).toBe(true);
      expect(comments.some((c) => c.id === internalCommentId)).toBe(true);
    });
  });

  // ------------------------------------------------------------------------
  // Pillar D : COHÉRENCE DOCUMENTAIRE ET RÈGLES OCR
  // ------------------------------------------------------------------------
  describe('Pillar D : Cohérence Données Saisies / Fichiers', () => {
    it('valide la cohérence quand l\'IBAN formulaire correspond à l\'IBAN du RIB', () => {
      const profile = {
        iban: 'FR76 3000 6000 0112 3456 7890 189',
        swift_bic: 'BNPAFRPPXXX',
        company_name: 'Acme International',
        account_holder: 'Acme International',
      };

      const docs = [
        {
          id: 'doc_1',
          type: 'RIB',
          is_current: true,
          ocr_status: 'OK',
          extracted_data: JSON.stringify({ iban: 'FR7630006000011234567890189', bic: 'BNPAFRPPXXX' }),
        },
      ];

      const res = evaluateConsistency(profile, docs);
      expect(res.canSubmit).toBe(true);
      expect(res.blockingErrors.length).toBe(0);
      const ibanCheck = res.checks.find((c) => c.id === 'iban_rib_match');
      expect(ibanCheck.status).toBe('OK');
    });

    it('bloque la soumission (ERROR) en cas de discordance entre l\'IBAN formulaire et l\'IBAN RIB', () => {
      const profile = {
        iban: 'FR76 3000 6000 0112 3456 7890 189',
        swift_bic: 'BNPAFRPPXXX',
        company_name: 'Acme International',
      };

      const docs = [
        {
          id: 'doc_1',
          type: 'RIB',
          is_current: true,
          ocr_status: 'OK',
          extracted_data: JSON.stringify({ iban: 'FR7630004000055555555555555', bic: 'BNPAFRPPXXX' }),
        },
      ];

      const res = evaluateConsistency(profile, docs);
      expect(res.canSubmit).toBe(false);
      expect(res.blockingErrors.length).toBeGreaterThan(0);
      const ibanCheck = res.checks.find((c) => c.id === 'iban_rib_match');
      expect(ibanCheck.status).toBe('ERROR');
      expect(ibanCheck.isBlocking).toBe(true);
    });

    it('signale UNVERIFIABLE sans bloquer la soumission si le document est scanné sans texte', () => {
      const profile = {
        iban: 'FR76 3000 6000 0112 3456 7890 189',
        swift_bic: 'BNPAFRPPXXX',
      };

      const docs = [
        {
          id: 'doc_1',
          type: 'RIB',
          is_current: true,
          ocr_status: 'UNVERIFIABLE',
          extracted_data: null,
        },
      ];

      const res = evaluateConsistency(profile, docs);
      expect(res.canSubmit).toBe(true);
      const ibanCheck = res.checks.find((c) => c.id === 'iban_rib_match');
      expect(ibanCheck.status).toBe('UNVERIFIABLE');
      expect(ibanCheck.isBlocking).toBe(false);
    });
  });
});
