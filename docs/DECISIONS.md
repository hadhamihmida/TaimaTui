# Journal des Décisions d'Architecture (docs/DECISIONS.md)

Projet : Taima — Plateforme Master Data Finance (TUI Group)  
Version : 2.0  
Date : 14 Novembre 2026  

---

## 1. Contexte et Socle Existant
Le projet Taima s'inscrit dans le cadre de la fiabilisation du Master Data Fournisseurs pour TUI Group. Un premier socle existait sous forme de monorepo (`backend/` Express et `frontend/` React Vite), mais fonctionnait avec un stockage transitoire en mémoire (`backend/src/db/store.js`).
La mission consiste à livrer les modules **M2 (Portail Fournisseur)** et **M3 (Espace Demandeur)** avec un raccordement complet, robuste et sécurisé à MySQL (`taimaProjet`).

---

## 2. Décisions par Défaut et Règles Techniques

### 2.1 Base de données et Persistance
- **SGBD** : MySQL (MariaDB 10.4.x via XAMPP) sur `localhost:3306`, base de données `taimaProjet`, charset `utf8mb4`, collation `utf8mb4_unicode_ci`, moteur `InnoDB`.
- **Accès aux données** : Utilisation exclusive du driver `mysql2/promise` avec requêtes SQL paramétrées (Prepared Statements). Aucune concaténation de chaînes dans les requêtes afin de prévenir toute injection SQL.
- **Gestion des migrations** : Runner dédié `backend/scripts/migrate.js` exécutant les fichiers SQL ordonnés `backend/migrations/NNN_nom.sql` et enregistrant l'historique dans la table `schema_migrations`. Le script est idempotent et crée automatiquement la base `taimaProjet` si elle n'existe pas.
- **Initialisation (Seed)** : Script `backend/scripts/seed.js` alimentant les projets référentiels (`WESTERN`, `NORDIC`, `TGBST`) et créant le premier compte Administrateur à partir des variables d'environnement `ADMIN_EMAIL` et `ADMIN_PASSWORD` sans aucun secret codé en dur.
- **Piste d'audit (Audit Trail)** : Table `audit_logs` strictement append-only protégée au niveau base de données par des triggers MySQL interdisant toute instruction `UPDATE` ou `DELETE`.

### 2.2 Authentification, Sessions et RBAC
- **Fournisseur (Vendor)** : Création de compte strictement réservée au parcours d'invitation avec jeton sécurisé expirable (7 jours). Inscription publique interdite. L'adresse email est scellée dès l'invitation. Activation immédiate après définition du mot de passe.
- **Demandeur (Requester)** : Inscription ouverte via `/register` avec sélection des projets demandés. Le compte est initialement à l'état `PENDING_APPROVAL`. Il ne peut se connecter ni inviter de fournisseurs tant qu'il n'est pas activé par un Administrateur via l'écran Admin.
- **Sessions** : Jetons JWT d'accès courts (15 minutes) transmis dans le header `Authorization: Bearer <token>`, couplés à des refresh tokens rotatifs stockés dans la table `refresh_tokens` sous forme de hash SHA-256 et délivrés par cookie `httpOnly`, `SameSite=Strict` (`Secure` en production).
- **Sécurité des mots de passe** : Hachage avec `bcrypt` (facteur de coût 12). Politique forte (au moins 12 caractères, majuscule, minuscule, chiffre et caractère spécial). Verrouillage automatique de 15 minutes après 5 échecs consécutifs.
- **Réinitialisation de mot de passe** : Jeton à usage unique transmis par email, durée de validité 30 minutes, stocké haché en base de données.
- **Isolation des données (Multi-tenant contextuel)** : Refus par défaut. Tout accès hors périmètre projet pour un Demandeur ou tentative d'accès à un dossier tiers par un Fournisseur renvoie une réponse HTTP `404 Not Found` (et non 403) avec journalisation dans l'audit, afin d'éviter toute énumération de ressources.

### 2.3 Portail Fournisseur (M2)
- **Gestion du profil** : Sauvegarde progressive en brouillon (`draft_data` et table relationnelle synchronisée `vendor_profiles`).
- **Validation bancaire et fiscale** :
  - **IBAN** : Nettoyage des espaces, validation stricte de la longueur par pays (FR, BE, NL, SE, NO, DK, FI, TN, etc.), et vérification de la clé de contrôle modulo 97 (RFC 7064). Formatage standard par blocs de 4 caractères.
  - **SWIFT/BIC** : Expression régulière normalisée ISO 9362 (8 ou 11 caractères). Contrôle de cohérence automatique entre le code pays du BIC (caractères 5 et 6) et le pays de l'IBAN.
  - **TVA Intracommunautaire** : Vérification des syntaxes nationales avec normalisation automatique.
- **Dépôt des documents (M2-03)** :
  - Pièces obligatoires requises pour la soumission : `RIB` (IBAN), `SWIFT`, `TAX_CERTIFICATE` (Attestation fiscale), `VAT_CERTIFICATE` (Certificat TVA).
  - Formats acceptés : PDF, JPG/JPEG, PNG. Limite de taille : 5 Mo.
  - Sécurité des fichiers : Vérification systématique des octets magiques (signature binaire réelle, pas uniquement l'extension), nom de stockage généré en UUID, stockage hors racine web (`backend/storage/documents`), calcul de l'empreinte SHA-256 (rejet des doublons stricts pour une même demande).
  - Téléchargement sécurisé avec authentification, vérification des droits et headers `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`.
  - Point d'extension `scanFile()` implémenté sous forme no-op documentée pour future liaison avec un service antivirus.
- **Soumission et cycle de vie (M2-05)** :
  - Passage de l'état `DRAFT` à `PENDING` lors de la soumission complète avec verrouillage du formulaire en lecture seule.
  - En cas de demande de complément (`MISSING_INFORMATION`), affichage proéminent des commentaires de l'agent et réouverture ciblée de la modification.
  - Historique des statuts accessible via timeline dédiée.

### 2.4 Espace Demandeur (M3)
- **Invitations Fournisseurs (M3-01)** : Génération d'un jeton aléatoire cryptographique fort (`crypto.randomBytes(32)` en base64url). Seul le hash SHA-256 est persisté. Contrôle strict de non-duplication d'une invitation active pour un couple (email, projet).
- **Suivi des dossiers (M3-03)** : Dashboard avec métriques par statut et par projet. Table paginée, filtrable par projet, statut et recherche textuelle, affichant l'étape courante du workflow (1: Invitation envoyée -> 2: Profil en cours -> 3: Documents déposés -> 4: Soumis -> 5: En revue Agent -> 6: Approbation Manager -> 7: Clôturé).

### 2.5 Support Administrateur Minimal
- Route et écran minimal `/admin` permettant de lister les comptes Demandeurs en attente (`PENDING_APPROVAL`) avec actions immédiates d'approbation (`APPROVE`) ou de refus (`REJECT`) et envoi d'un email de notification.

### 2.6 Interface Utilisateur et Design System
- Palette de couleurs professionnelle bleue et blanche respectant scrupuleusement les 12 tokens CSS imposés.
- Composants ergonomiques, retour d'état immédiat (loading skeletons, empty states, toasts de confirmation, messages d'erreurs contextuels).
- Internationalisation native (FR, EN, AR) avec bascule instantanée, support RTL complet pour l'arabe tout en maintenant l'IBAN et les montants en LTR, et absence totale de texte en dur dans les composants.

### 2.7 Modules M4 (Master Data Agent) & M9 (Manager) — Décision Métier d'Orchestration (§2)
- **Arbitrage M4-03 / M9-01** :
  - **Action de l'Agent `Valider (niveau 1)` (anciennement libellé Approved)** : L'Agent vérifie l'intégrité des pièces et des données. Lors de sa validation, le dossier passe à l'étape 6 (« Approbation Manager ») tout en maintenant son statut technique à `UNDER_REVIEW`. Il n'est **pas** définitivement approuvé. Un bandeau « En attente de l'approbation du Manager » est affiché.
  - **Action de l'Agent `Rejected`** : Le dossier passe à l'état `REJECTED`, étape 7 (Clôturé). Commentaire obligatoire d'au moins 10 caractères.
  - **Action de l'Agent `Missing Information`** : Le dossier passe à l'état `MISSING_INFORMATION`, renvoyé au Fournisseur pour modification et réouverture du formulaire. Commentaire obligatoire d'au moins 10 caractères.
  - **Décision finale réservée au Manager (M9-01)** : Seul le Manager est habilité à prononcer le statut final `APPROVED` (étape 7), avec écriture automatique dans la table `vendor` et déclenchement de l'export ERP simulé.
- **Séparation stricte des tâches** : L'Agent qui a effectué la vérification niveau 1 ne peut pas valider le dossier en tant que Manager.
- **Verrouillage optimiste** : Chaque dossier possède un champ `version` incrémenté lors de toute transition d'état. Tout conflit de révision renvoie une erreur HTTP `409 Conflict`.
- **Visibilité et non-divulgation** : Le score et niveau de risque (LOW/MEDIUM/HIGH) ainsi que les commentaires internes entre Agent et Manager sont strictement réservés aux rôles `agent` et `manager` et ne sont jamais divulgués au Fournisseur ou au Demandeur.

---

## 3. Plan des Migrations SQL
1. `001_initial_schema.sql` : Tables `projects`, `users`, `user_projects`, `refresh_tokens`, `password_resets`, `vendor_invitations`, `vendorrequest`, `vendor_profiles`, `vendor`, `documents`, `audit_logs`, contraintes, clés étrangères et triggers anti-suppression sur l'audit.
2. `002_seed_projects.sql` : Insertion idempotente des 3 projets TUI (`WESTERN`, `NORDIC`, `TGBST`).
3. `003_agent_manager.sql` : Extensions schéma M4/M9 : colonnes `assigned_agent_id`, `agent_verified_by`, `agent_verified_at`, `manager_decision_by`, `manager_decision_at`, `decision_comment`, `version`, `sap_sync_status`, `sap_reference`, `sap_synced_at`, `sap_last_error` sur `vendorrequest` ; tables `request_reviews`, `erp_exports`, `notifications` ; attributs `must_change_password`, `created_by` sur `users` ; index de performance.

---

## 4. Stratégie de Test et Qualité
- **Tests unitaires (Vitest)** : Couverture exhaustive des validateurs (IBAN, BIC, TVA, mots de passe), des jetons (hachage, expiration) et des transitions d'états.
- **Tests d'intégration API (Supertest)** : Scénarios complets sur chaque endpoint avec assertions de sécurité (tentative d'accès transverse, réutilisation de jeton, fichier corrompu ou falsifié, protection CSRF/cookie).
- **Tests E2E (Playwright)** : Parcours complet utilisateur de bout en bout (Inscription Demandeur -> Validation Admin -> Invitation Fournisseur -> Acceptation -> Saisie profil -> Upload pièces justificatives -> Soumission -> Contrôle dans l'espace Demandeur).
