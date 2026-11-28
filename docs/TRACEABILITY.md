# Matrice de Traçabilité et Audit de Conformité — Taima

Ce document constitue le rapport officiel d'audit de conformité entre le cahier des charges fonctionnel et technique (User Stories cibles) et l'implémentation effective de la plateforme Taima. Toutes les valeurs, tables et triggers mentionnés sont vérifiés dans le code source et la base de données MySQL réels.

---

## 1. Tableau de Traçabilité des Exigences

| ID | Statut | Fichiers concernés (Backend & Frontend) | Preuve concrète (Test, Route ou Écran) | Écart précis par rapport au cahier des charges |
| :--- | :---: | :--- | :--- | :--- |
| **M1-01** | **FAIT** | `backend/src/routes/auth.js`<br>`backend/src/utils/security.js`<br>`backend/src/middleware/rateLimiter.js`<br>`frontend/src/pages/Login.jsx`<br>`frontend/src/context/AuthContext.jsx` | Test : `tests/auth.test.js` (7 tests)<br>Route : `POST /api/v1/auth/login`<br>Écran : `/login` | **Aucun écart fonctionnel**. Message d'erreur délibérément générique en cas d'identifiants erronés pour prévenir l'énumération d'adresses e-mail (recommandation OWASP). Blocage automatique après 5 tentatives consécutives échouées. |
| **M1-02** | **FAIT** | `backend/src/middleware/auth.js`<br>`backend/src/routes/vendor.js`<br>`backend/src/routes/requester.js`<br>`backend/src/routes/agent.js`<br>`backend/src/routes/manager.js`<br>`frontend/src/components/ProtectedRoute.jsx` | Tests : `tests/auth.test.js`, `tests/admin_users.test.js`<br>Middleware : `authenticateToken`, `requireRoles`<br>Front : `<ProtectedRoute allowedRoles={[...]} />` | **Écart de sécurité volontaire** : Les routes protégées renvoient `403 FORBIDDEN` aux acteurs authentifiés dépourvus du rôle requis, sauf sur `/api/v1/admin/*` où les non-admins reçoivent un **404 Not Found** pour masquer la surface d'attaque. |
| **M1-03** | **FAIT** | `backend/src/middleware/scopeFilter.js`<br>`backend/src/routes/requester.js`<br>`backend/src/routes/agent.js`<br>`backend/src/routes/manager.js`<br>`frontend/src/pages/RequesterDashboard.jsx`<br>`frontend/src/pages/AgentQueue.jsx` | Tests : `tests/requester.test.js` (tests 4 & 5), `tests/agent_manager.test.js` (tests 1, 2, 8)<br>SQL : `JOIN user_projects up ON ... WHERE up.user_id = ?` | **Écart de protection** : Tout accès d'un Agent ou Demandeur à un dossier hors de son périmètre (`WESTERN`, `NORDIC`, `TGBST`) renvoie un **404** ("Dossier introuvable ou hors de votre périmètre autorisé") au lieu d'un 403 pour empêcher l'énumération d'identifiants de dossiers. Le Manager dispose d'une visibilité transversale sans restriction de projet. |
| **M2-01** | **FAIT** | `backend/src/routes/invitations.js`<br>`backend/src/routes/vendor.js`<br>`frontend/src/pages/VendorOnboarding.jsx` | Tests : `tests/invitations.test.js` (tests 1, 2, 3, 5)<br>Route : `GET /api/v1/invitations/validate/:token`<br>Route : `POST /api/v1/vendor/onboarding/accept`<br>Écran : `/onboarding/accept?token=...` | **Écart ergonomique et robuste** : Le fournisseur accède initialement par un lien unique expirable (7 jours, token cryptographique à 256 bits) rattaché à son projet. Lors de cette activation, il définit un mot de passe lui permettant de se reconnecter ensuite par identifiants classiques (M1-01) en cas d'interruption, sans perdre son rattachement immuable au projet. |
| **M2-02** | **FAIT** | `backend/src/utils/validators.js`<br>`backend/src/routes/vendor.js`<br>`frontend/src/pages/VendorPortal.jsx` | Tests : `tests/validators.test.js` (12 tests unitaires)<br>Algorithmes : Modulo 97 (ISO 7064) pour IBAN, Regex ISO 9362 (8/11 car.) pour BIC<br>Route : `PUT /api/v1/vendor/profile` | **Aucun écart**. Contrôle bloquant côté serveur avec renvoi d'erreurs normalisées, couplé à une validation interactive et un formatage automatique en temps réel côté interface utilisateur. |
| **M2-03** | **FAIT** | `backend/src/config.js`<br>`backend/src/routes/vendor.js`<br>`backend/src/services/docAnalysis.js`<br>`frontend/src/pages/VendorPortal.jsx` | Tests : `tests/documents.test.js` (7 tests), `tests/doc_content_analysis.test.js` (24 tests)<br>Contrôles : `file-type` (magic bytes), taille max **5 Mo** (`UPLOAD_MAX_MB=5`), stockage sécurisé hors racine web avec UUID | **Valeur réelle vérifiée** : Taille maximale configurée à **5 Mo** (`UPLOAD_MAX_MB=5` dans `.env` et `upload.maxMb: 5` dans `config.js`). Gestion de deux statuts distincts : format binaire (`format_status: OK / KO`) et contenu extrait (`content_status: CONFORME, NON_CONFORME, A_VERIFIER, EN_ATTENTE_DES_DONNEES`). |
| **M2-05** | **FAIT** | `backend/src/routes/vendor.js`<br>`frontend/src/pages/VendorPortal.jsx` | Tests : `tests/submission.test.js` (tests 4 & 5)<br>Route : `GET /api/v1/vendor/status`<br>Écran : Stepper 7 étapes et timeline des événements | **Aucun écart**. Stepper horizontal dynamique des 7 étapes (`DRAFT` jusqu'à `APPROVED`/`REJECTED`) avec notification temps réel via Socket.IO lors des transitions d'état. |
| **M3-01** | **FAIT** | `backend/src/routes/requester.js`<br>`backend/src/services/email.js`<br>`frontend/src/pages/RequesterDashboard.jsx` | Tests : `tests/invitations.test.js` (tests 1 & 4)<br>Route : `POST /api/v1/requester/invitations`<br>Écran : Modal d'invitation avec sélection de projet autorisé | **Aucun écart**. Génération d'un token aléatoire sécurisé, envoi d'un email formaté avec lien d'embarquement rattaché au projet du demandeur. |
| **M3-03** | **FAIT** | `backend/src/routes/requester.js`<br>`frontend/src/pages/RequesterDashboard.jsx` | Tests : `tests/requester.test.js` (tests 1, 2, 3)<br>Route : `GET /api/v1/requester/requests`<br>Écran : Tableau de bord de suivi avec filtres | **Aucun écart**. Filtrage par statut, affichage de l'étape courante, du demandeur invitant. Masquage strict de l'IBAN complet (`FR76 **** **** 0189`), des commentaires internes et du score de risque pour le Demandeur. |
| **M4-01** | **FAIT** | `backend/src/routes/agent.js`<br>`backend/src/middleware/scopeFilter.js`<br>`frontend/src/pages/AgentQueue.jsx` | Tests : `tests/agent_manager.test.js` (tests 1 & 2)<br>Route : `GET /api/v1/agent/queue`<br>Écran : `/agent/queue` | **Aucun écart**. File d'attente paginée (`page`, `limit`), tri antéchronologique par date de soumission/mise à jour, filtres par statut et par périmètre affecté. |
| **M4-02** | **FAIT** | `backend/src/routes/agent.js`<br>`backend/src/services/checklist.js`<br>`frontend/src/pages/AgentReview.jsx` | Tests : `tests/agent_manager.test.js` (test 3), `tests/services.test.js` (tests 2 & 6)<br>Route : `GET /api/v1/agent/requests/:id`<br>Écran : `/agent/review/:id` | **Enrichissement de complétude** : Interface deux colonnes (données/checklist à gauche, visionneuse de pièces à droite). La checklist calcule et signale désormais sous forme d'avertissement tout champ manquant parmi : pays, forme juridique, n° d'immatriculation, adresse, code postal, ville, contact. |
| **M4-03** | **FAIT** | `backend/src/routes/agent.js`<br>`backend/src/services/workflow.js`<br>`frontend/src/pages/AgentReview.jsx` | Tests : `tests/agent_manager.test.js` (tests 5, 6, 7)<br>Machine d'état : `backend/src/services/workflow.js`<br>Validation : Erreur 400 `COMMENT_REQUIRED` | **Écart métier (Double regard & séparation des tâches)** : L'Agent ne prononce pas l'approbation définitive. Il réalise une « validation niveau 1 » (`APPROVE_L1` faisant passer le dossier de l'étape 5 à l'étape 6 `UNDER_REVIEW`). Seul le Manager est habilité à prononcer l'approbation définitive (`APPROVE` vers étape 7 `APPROVED`). |
| **M9-01** | **FAIT** | `backend/src/routes/manager.js`<br>`backend/src/services/workflow.js`<br>`backend/src/services/erpAdapter.js`<br>`frontend/src/pages/ManagerReview.jsx` | Tests : `tests/agent_manager.test.js` (tests 9 & 11)<br>Route : `POST /api/v1/manager/requests/:id/approve`<br>Écran : `/manager/review/:id` | **Contrôle de complétude renforcé** : Approbation finale en 1 clic possible uniquement si le profil est complet. Si des champs obligatoires sont manquants (pays, forme juridique, immatriculation, adresse, CP, ville, contact), l'approbation est refusée (400 `PROFILE_INCOMPLETE`) sauf confirmation explicite « Approuver avec données incomplètes » (`confirmIncomplete: true`) avec motif obligatoire (`incompleteReason`), tracé dans `audit_logs`. L'export ERP simulé dérive automatiquement le code pays de l'IBAN si absent (jamais de pays null). |
| **M10-01** | **FAIT** | Migrations MySQL réelles (`schema_migrations`)<br>`backend/src/services/workflow.js`<br>Triggers MySQL réels : `audit_logs_no_update`, `audit_logs_no_delete` | Tests : `tests/submission.test.js` (tests 6 & 7)<br>Table : `audit_logs`<br>Triggers vérifiés : `SIGNAL SQLSTATE '45000'` | **Triggers et structure réels vérifiés** : Triggers nommés exactement `audit_logs_no_update` et `audit_logs_no_delete`. Stockage structuré JSON dans `old_data` et `new_data` avec masquage automatique des données bancaires sensibles (IBAN) conformément au RGPD. |

---

## 2. Analyse des Écarts avec le Cahier des Charges

1. **Rôle de l'Agent vs Décision Finale du Manager (M4-03 & M9-01)**
   - *Cahier des charges* : Décrit un changement de statut direct par l'Agent.
   - *Implémentation Taima (Décision métier)* : Mise en place d'un principe de séparation des tâches (*duty separation*) et de double regard :
     - L'**Agent** effectue une **validation niveau 1** (`APPROVE_L1`), qui atteste de la conformité formelle et documentaire, faisant passer le dossier de l'étape 5 à l'étape 6 (`UNDER_REVIEW`).
     - Seul le **Manager** possède le privilège d'**approbation définitive** (`APPROVE`), déclenchant l'enregistrement au référentiel Fournisseurs et l'export ERP (étape 7 `APPROVED`). En outre, la règle de séparation des tâches interdit formellement à un même utilisateur ayant validé le niveau 1 d'approuver en tant que Manager.

2. **Contrôle de Complétude avant Approbation Finale (M9-01)**
   - *Spécification initiale* : Approbation en un clic par le Manager.
   - *Implémentation Taima* : Afin de garantir la qualité des données transmises à l'ERP, un contrôle de complétude exhaustif vérifie : le pays, la forme juridique, le n° d'immatriculation, l'adresse, le code postal, la ville et le contact.
     - L'Agent visualise tout champ manquant sous forme d'avertissement dans sa checklist.
     - Le Manager ne peut approuver un dossier incomplet qu'en cochant explicitement l'option « Approuver avec données incomplètes » assortie d'un motif obligatoire de dérogation.
     - La décision de dérogation est systématiquement consignée dans `audit_logs` (`MANAGER_APPROVE_INCOMPLETE_PROFILE`).
     - Dans tous les cas, l'export ERP dérive le pays manquant à partir des 2 premières lettres de l'IBAN (ex: `FR76...` -> `FR`) pour garantir qu'aucun export ne parte avec un pays null.

3. **Accès Fournisseur : Lien Unique Expérience vs Compte Persistant (M2-01 & M1-01)**
   - *Spécification* : Accès du fournisseur par lien unique expirable rattaché à un projet.
   - *Implémentation Taima* : Le lien expirable (7 jours) sert à l'activation initiale (`/onboarding/accept?token=...`). Le fournisseur y initialise son mot de passe en transaction atomique. Cela lui permet de reprendre ultérieurement sa saisie via l'authentification e-mail / mot de passe classique (M1-01) sans regénérer de jeton, tout en garantissant le rattachement immuable au projet attribué.

4. **Politique HTTP : Codes 404 Not Found vs 403 Forbidden (M1-02 & M1-03)**
   - *Spécification* : Renvoyer 403 en cas d'accès non autorisé.
   - *Implémentation Taima* :
     - Sur les routes administratives (`/api/v1/admin/*`), les non-admins reçoivent un **404 Not Found**.
     - Pour tout accès hors périmètre projet par un Agent ou Demandeur, l'API renvoie un **404 Not Found**.
     - *Justification* : Application stricte des recommandations de sécurité OWASP (anti-énumération et dissimulation des ressources existantes).

---

## 3. Données Réelles du Système (Code Source et Base MySQL)

### 3.1. Taille Maximale des Pièces Jointes
- Variable d'environnement réelle : `UPLOAD_MAX_MB=5` (`backend/.env` ligne 19).
- Configuration serveur : `upload.maxMb: Number(process.env.UPLOAD_MAX_MB || 5)` et `fileSizeLimit: 5 * 1024 * 1024` octets (`backend/src/config.js` lignes 18 et 41).
- **Valeur réelle appliquée : 5 Mo** (rejet automatique des fichiers > 5 Mo avec code HTTP 400).

### 3.2. Migrations Appliquées Réelles (`SELECT * FROM schema_migrations`)
Requête exécutée directement sur la base de données `taimaProjet` :
```json
[
  { "id": 1, "name": "001_initial_schema.sql", "applied_at": "2026-11-14T15:56:12.000Z" },
  { "id": 2, "name": "002_seed_projects.sql", "applied_at": "2026-11-14T15:56:12.000Z" },
  { "id": 3, "name": "003_agent_manager.sql", "applied_at": "2026-11-20T13:01:30.000Z" },
  { "id": 4, "name": "004_realtime_comments_ocr.sql", "applied_at": "2026-11-21T12:07:58.000Z" }
]
```
*(Fichiers SQL complémentaires d'évolution présents dans le projet : `005_document_content_analysis.sql` et `006_comment_document_id.sql`).*

### 3.3. Déclencheurs d'Immutabilité d'Audit Réels (`SHOW TRIGGERS`)
Requête exécutée directement sur la table `audit_logs` :
- **`audit_logs_no_update`** :
  ```sql
  CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON audit_logs
  FOR EACH ROW
  BEGIN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Updates are forbidden on audit_logs table (append-only)';
  END
  ```
- **`audit_logs_no_delete`** :
  ```sql
  CREATE TRIGGER audit_logs_no_delete BEFORE DELETE ON audit_logs
  FOR EACH ROW
  BEGIN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Deletions are forbidden on audit_logs table (append-only)';
  END
  ```

---

## 4. Fonctions Simulées ou Non Réelles

1. **Adaptateur ERP (`backend/src/services/erpAdapter.js`)**
   - Mode Mock simulé : génération d'un identifiant factice `SAP-TUI-XXXXXX`, journalisation en console avec masquage de l'IBAN et dérivation du pays.
   - Aucun connecteur direct RFC SAP, connecteur SOAP ou API REST Navision de production n'est encore interfacé.

2. **Scoring de Risque Fournisseur (`backend/src/services/riskScoring.js`)**
   - Moteur heuristique interne basé sur des règles déterministes (pays, concordances d'identités, complétude).
   - Pas de liaison avec une API externe de solvabilité financière (Dun & Bradstreet, Altares, CreditSafe).

3. **Service de Messagerie E-mail (`backend/src/services/email.js`)**
   - Mode console par défaut (`[MAIL DÉVELOPPEMENT]`).
   - Nécessite la configuration d'un relais SMTP d'entreprise ou d'une API transactionnelle (SendGrid, SES) pour la distribution effective des courriels.

4. **Reconnaissance Optique de Caractères (OCR)**
   - Moteur local `tesseract.js` (dictionnaires fra+eng) et parseur PDF local `pdf-parse`.
   - Pas d'API cloud managée (Google Document AI / AWS Textract).

---

## 5. Dette Technique Identifiée

1. **Absence de Tests Frontend Automatisés** :
   - La suite de tests actuelle (124 tests) couvre intensivement le backend (API Express, services métier, workflows, sécurité, Socket.IO, MySQL).
   - **Dette** : Absence de tests unitaires (Vitest / React Testing Library) ou de bout en bout (Playwright / Cypress) automatisés pour valider les composants graphiques et flux utilisateurs de l'interface React (`taima-frontend`).

2. **Redondance des Algorithmes de Similarité Textuelle** :
   - Présence conjointe de Levenshtein / Jaro-Winkler (`similarity.js`) et du coefficient de Sørensen-Dice (`docAnalysis.js`). Unification souhaitable dans un module utilitaire transverse.

3. **Optimisation des Instances OCR Tesseract** :
   - Création et destruction d'un worker par analyse pour éviter les fuites mémoire Node.js. L'introduction d'un pool de workers persistant permettrait de réduire la latence sous forte sollicitation.

---

## 6. Progression par Module

| Module | Périmètre | Taux de réalisation | Statut |
| :--- | :--- | :---: | :---: |
| **Module 1 (M1)** | Authentification, Rôles RBAC & Filtrage de Périmètre | **100 %** | Validé |
| **Module 2 (M2)** | Espace Fournisseur, Justificatifs & Analyse Temps Réel | **100 %** | Validé |
| **Module 3 (M3)** | Espace Demandeur & Gestion des Invitations | **100 %** | Validé |
| **Module 4 (M4)** | File Agent, Examen Côte à Côte & Validation L1 | **100 %** | Validé |
| **Module 9 (M9)** | Portail Manager, Approbation & Contrôle de Complétude | **100 %** | Validé |
| **Module 10 (M10)** | Journal d'Audit Immuable MySQL (Triggers SQLSTATE 45000) | **100 %** | Validé |

---

## 7. Résultats Bruts des Commandes de Vérification

### 7.1. Exécution de `npm run lint`
```text
> taima-platform@1.0.0 lint
> npm --prefix backend run lint && npm --prefix frontend run lint


> taima-backend@1.0.0 lint
> eslint src tests --ext .js


> taima-frontend@1.0.0 lint
> eslint src --ext .js,.jsx
```
*(Code de sortie : 0 — 0 erreur de linting)*

### 7.2. Exécution de `npm run build`
```text
> taima-platform@1.0.0 build
> npm --prefix frontend run build


> taima-frontend@1.0.0 build
> vite build

vite v5.4.21 building for production...
transforming...
✓ 103 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   0.41 kB │ gzip:   0.27 kB
dist/assets/index-CpqwstlS.css   40.79 kB │ gzip:   7.52 kB
dist/assets/index-DLosik3V.js   384.79 kB │ gzip: 113.20 kB
✓ built in 2.17s
```
*(Code de sortie : 0 — Build de production Vite réussi)*

### 7.3. Exécution de `npm test`
```text
> taima-platform@1.0.0 test
> npm --prefix backend run test


> taima-backend@1.0.0 test
> vitest run --fileParallelism=false


 RUN  v2.1.9 C:/Users/user/Desktop/taiima/backend

 ✓ tests/doc_content_analysis.test.js (24 tests) 1619ms
 ✓ tests/realtime_comments_ocr.test.js (14 tests) 533ms
stdout | tests/agent_manager.test.js > Modules M4 (Agent) & M9 (Manager) Integration Tests > 9. M9-01 : Manager approuve avec données incomplètes (refusé sans confirmation, refusé sans motif, accepté avec motif + export ERP pays dérivé)
[ERP Adaptateur] Déclenchement export ERP (Mode: mock) pour dossier req_354cdd85-777b-45a4-9f3d-b956bd1e670a
[ERP Adaptateur] Données (IBAN masqué) : {"requestId":"req_354cdd85-777b-45a4-9f3d-b956bd1e670a","projectCode":"WESTERN","companyName":"Acme International SAS","legalForm":null,"vatNumber":"FR44123456789","registrationNumber":null,"address":",","country":"FR","iban":"FR76 **** **** 0189","swiftBic":"BNPAFRPPXXX","accountHolder":"Acme International SAS","bankName":null,"contactName":"","contactEmail":null,"contactPhone":null}

stdout | tests/agent_manager.test.js > Modules M4 (Agent) & M9 (Manager) Integration Tests > 11. M9-01 : Approbation finale en 1 clic sans confirmation lorsque le profil est complet
[ERP Adaptateur] Déclenchement export ERP (Mode: mock) pour dossier req_12f39067-f933-49b6-bb7a-24cb6f47b9e1
[ERP Adaptateur] Données (IBAN masqué) : {"requestId":"req_12f39067-f933-49b6-bb7a-24cb6f47b9e1","projectCode":"WESTERN","companyName":"Complete Profile SAS","legalForm":"SAS","vatNumber":"FR99887766554","registrationNumber":"987654321","address":"10 Rue de la Paix, 75002 Paris","country":"FR","iban":"FR76 **** **** 0189","swiftBic":"BNPAFRPPXXX","accountHolder":"Complete Profile SAS","bankName":null,"contactName":"Alice Martin","contactEmail":"alice@complete.com","contactPhone":null}

 ✓ tests/agent_manager.test.js (11 tests) 486ms
 ✓ tests/workflow.test.js (10 tests) 228ms
 ✓ tests/requester.test.js (8 tests) 1454ms
 ✓ tests/documents.test.js (7 tests) 1838ms
 ✓ tests/submission.test.js (7 tests) 1545ms
stdout | tests/services.test.js > Decision Services (Checklist, Similarity, Risk Scoring - Phase 3) > 7. deriveCountryFromIban et sendErp garantissent que country n'est jamais null
[ERP Adaptateur] Déclenchement export ERP (Mode: mock) pour dossier req_erp_test_country
[ERP Adaptateur] Données (IBAN masqué) : {"requestId":"req_erp_test_country","projectCode":"WESTERN","companyName":"Test ERP Country SAS","iban":"DE89 **** **** 3000","country":"DE"}

 ✓ tests/services.test.js (7 tests) 156ms
 ✓ tests/silent_refresh.test.js (5 tests) 2724ms
 ✓ tests/auth.test.js (7 tests) 4378ms
 ✓ tests/invitations.test.js (6 tests) 1446ms
 ✓ tests/validators.test.js (12 tests) 9ms
 ✓ tests/admin_users.test.js (6 tests) 1929ms

 Test Files  13 passed (13)
      Tests  124 passed (124)
   Start at  10:25:25
   Duration  53.15s (transform 649ms, setup 0ms, collect 20.58s, tests 18.35s, environment 5ms, prepare 2.47s)
```
*(Code de sortie : 0 — 13 suites de tests réussies, 124 tests passés avec succès)*

---

## 8. Conclusion de l'Audit

L'application constitue à ce jour un prototype fonctionnel complet ; ERP, scoring de risque et e-mails simulés ; pas de test de charge ni d'audit de sécurité externe.  
L'ensemble des règles métier, de la gestion des périmètres jusqu'à l'approbation du Manager avec contrôle de complétude, est rigoureusement couvert par 124 tests automatisés côté backend.  
Des étapes préalables de durcissement, d'interfaçage réel avec les systèmes d'information tiers et de couverture de tests sur le frontend restent nécessaires avant toute qualification de mise en production.
