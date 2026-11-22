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

---

## 5. Décisions d'Architecture — Temps Réel, Visibilité Projet, Commentaires et OCR (Piliers A, B, C, D)

### 5.1 Pilier A : Temps Réel (Socket.IO & Synchronisation Multi-onglets)
- **Protocole & Architecture** : Utilisation de `Socket.IO` (serveur et client) avec transport WebSocket prioritaire et fallback polling. Proxy Vite configuré sur `/socket.io` avec activation du support websocket (`ws: true`).
- **Authentification & Gestion des Salons** :
  - Le serveur valide le jeton JWT lors de la poignée de main (`handshake.auth.token` ou en-têtes HTTP). Tout jeton absent, expiré ou invalide rejette immédiatement la connexion (`401 / connect_error`).
  - **Attribution des salons par le serveur uniquement** : Le client ne choisit jamais ses salons. Le serveur associe chaque connexion aux salles `user:<id>`, `role:<role>` et `project:<id>` d'après les droits vérifiés en base.
- **Règle stricte de non-divulgation dans les payloads** :
  - Les événements diffusés ne comportent **que des identifiants et métadonnées techniques** : `action`, `entityType`, `requestId`, `projectId`, `version`, `commentId`, `timestamp`.
  - **Aucun IBAN, aucun commentaire interne ni aucun niveau de risque n'est jamais véhiculé dans un événement temps réel.** Le client procède ensuite à un rechargement ciblé par les API REST déjà sécurisées et autorisées.
- **Résilience & Fallbacks** :
  - En cas de coupure de connexion socket : rafraîchissement automatique programmé toutes les 30 secondes (`taima:fallback_refresh`).
  - Rechargement immédiat lors du retour sur l'onglet actif (`visibilitychange` et `window.focus`).
- **Non-écrasement des saisies en cours (Fournisseur)** :
  - Si un événement temps réel de mise à jour arrive alors que le formulaire du fournisseur comporte des modifications non sauvegardées (`isDirty`), un bandeau non destructif s'affiche : *« Ce dossier a été mis à jour par l'équipe TUI »* avec deux choix : `[Recharger]` ou `[Garder mes modifications]`.
- **Indicateur « En direct »** :
  - Présent dans la barre de navigation : pastille verte pulsante quand la connexion est active, orangée en cas de reconnexion.
- **Synchronisation multi-onglets & Révocation instantanée** :
  - Déconnexion synchronisée sur tous les onglets du navigateur via `BroadcastChannel('taima_sync_channel')` et événement `storage` sur `taima_logout_sync`.
  - Si l'administrateur désactive un compte ou révoque ses droits, l'événement `auth:revoked` déconnecte immédiatement l'utilisateur sur tous ses onglets et révoque ses jetons en base.

### 5.2 Pilier B : Visibilité par Projet et « Invité par »
- **Élargissement du périmètre Demandeur** :
  - Un Demandeur a visibilité sur tous les dossiers et fournisseurs rattachés aux projets de son périmètre (`projectScope`), quel que soit le collègue Demandeur ayant émis l'invitation initiale.
  - La gestion des invitations (réexpédition, révocation) reste strictement réservée au Demandeur ayant créé l'invitation.
  - Tout accès hors de son périmètre projet renvoie une réponse HTTP `404 Not Found` avec trace d'audit d'accès non autorisé.
  - Les demandeurs ne voient jamais le risque, les commentaires internes ni l'IBAN complet (masquage systématique `FR76 **** **** 0189`).
- **Attribution & Traçabilité « Invité par »** :
  - Colonne « Invité par » avec badge « Moi » dans le tableau du Demandeur lorsque le dossier émane de ses propres invitations, ou nom du collègue.
  - Filtre à trois niveaux : `Moi` / `Tous les demandeurs` / `[Collègue X]`.
  - Encadré proéminent « Votre interlocuteur TUI » dans l'espace Fournisseur indiquant le demandeur référent.
  - Information identique disponible pour l'Agent et le Manager.
- **Migration & Rétro-compatibilité** :
  - Colonnes `invited_by_user_id` et `invitation_id` ajoutées sur `vendorrequest`.
  - Colonnes `invited_by_user_id` et `project_id` ajoutées sur `vendor`.
  - Rétro-remplissage automatique des données existantes depuis la table `vendor_invitations`.

### 5.3 Pilier C : Commentaires et Notes Internes
- **Table `request_comments`** :
  - Champs : `id`, `vendor_request_id`, `author_id`, `author_role`, `content`, `visibility`, `parent_id`, `created_at`.
  - Visibilités : `EXTERNAL` (échanges visibles par le fournisseur, le demandeur, l'agent et le manager) et `INTERNAL` (notes confidentielles réservées à l'Agent, au Manager et à l'Admin).
- **Règles d'habilitation et sécurité** :
  - Le Fournisseur peut publier des commentaires `EXTERNAL` tant que son dossier n'est pas clôturé (`APPROVED` ou `REJECTED`).
  - Le Demandeur a accès en lecture aux échanges `EXTERNAL` des dossiers de ses projets.
  - L'Agent et le Manager peuvent publier en `EXTERNAL` ou en note `INTERNAL`.
  - **Le serveur impose la visibilité** : Toute tentative de soumission d'une note `INTERNAL` par un Fournisseur ou Demandeur est convertie côté serveur ou rejetée.
  - Texte brut systématiquement échappé contre les attaques XSS. Limitation de débit à 40 messages par tranche de 5 minutes.
  - Journalisation d'audit sans recopier le texte intégral afin de préserver la confidentialité.
  - Panneau unifié « Échanges » avec fil de discussion, réponses imbriquées et compteur de nouveaux messages en direct.

### 5.4 Pilier D : Cohérence Données Saisies / Fichiers & Reconnaissance OCR
- **Extraction Documentaire Asynchrone** :
  - Exécutée en tâche de fond après chaque dépôt de pièce ou mise à jour de profil sans bloquer la requête utilisateur.
  - Extraction de flux texte pour les PDF via `pdf-parse`.
  - Reconnaissance optique de caractères (OCR) via `tesseract.js` (modèles bilingues `fra+eng`) pour les images ou documents PDF scannés.
  - Détection par expressions régulières et règles métier : IBAN avec contrôle Modulo 97 (RFC 7064), code BIC, numéro de TVA intracommunautaire, numéro d'immatriculation (SIRET/SIREN), titulaire du compte.
- **Règles de Concordance & Blocage** :
  - **IBAN formulaire ≠ IBAN extrait du RIB** : Statut `ERROR` (Bloquant). La soumission du dossier est verrouillée jusqu'à correction. Alerte forte (+40) ajoutée au score de risque de l'Agent.
  - **Code BIC et pays de l'IBAN incohérents** : Statut `ERROR` (Bloquant).
  - **Écart sur TVA, raison sociale ou titulaire de compte** : Statut `WARNING` (Non bloquant).
  - **Document scanné illisible par OCR** : Statut `UNVERIFIABLE` (Non bloquant). Ne génère jamais de faux « OK » et signale explicitement à l'Agent qu'un contrôle visuel manuel est nécessaire.
- **Mention Légale et Transparence** :
  - Mention explicite affichée sur toutes les interfaces : *« Extraction par règles et reconnaissance de texte (pas d'IA) »*.
  - Aucun masquage ni stockage en clair des IBAN dans les logs d'audit.
- **Vérification d'intégrité avant Approbation Manager** :
  - Le Manager ne peut approuver définitivement le dossier que si le profil n'a pas été modifié postérieurement à la validation de premier niveau de l'Agent Master Data. En cas de modification postérieure, le dossier requiert un nouvel examen Agent (code `409 PROFILE_MODIFIED_SINCE_VERIFICATION`).

---

## 6. Refresh Automatique & Silencieux du Token et Isolation Multi-Fenêtres

### 6.1 Refresh Proactif (Principal)
- **Minuteur adaptatif (`setTimeout`)** :
  - Dès la connexion réussie (`/login` ou acceptation d'onboarding) et après chaque rafraîchissement réussi (`/refresh`), la date d'expiration du jeton d'accès (`exp` du JWT ou `expiresIn`) est lue.
  - Pour un token classique (> 90 secondes, ex: 15 minutes), le rafraîchissement est programmé environ 60 secondes avant l'expiration.
  - Pour un token court (ex: 30 secondes en configuration de test), le minuteur se déclenche à ~67% de la durée de vie (soit ~20 secondes après le login).
  - Le minuteur est automatiquement annulé (`clearTimeout`) lors de la déconnexion locale ou au démontage des composants.
- **Retour sur onglet (`visibilitychange` et `focus`)** :
  - Les navigateurs ralentissant ou suspendant les `setTimeout` dans les onglets en arrière-plan, chaque retour de focus vérifie le temps restant.
  - Si le token expire dans moins de 2 minutes (120s) ou est déjà expiré, un rafraîchissement silencieux immédiat est déclenché.

### 6.2 Refresh Réactif (Secours) & Promesse Partagée
- **Intercepteur HTTP 401** :
  - En cas de 401 sur toute requête applicative (hors `/auth/login`, `/auth/refresh`, `/auth/logout`), un rafraîchissement silencieux est déclenché et la requête originale est rejouée une unique fois (`_retry = true`).
- **Promesse partagée (`refreshPromise`)** :
  - Toutes les requêtes concurrentes d'un même onglet attendent la même promesse de rafraîchissement au lieu de lancer des requêtes `/refresh` parallèles.

### 6.3 Protection Anti-Boucle et Résilience
- **Échec 401/403** :
  - Si le refresh échoue avec 401 ou 403 (session expirée ou révoquée), la session est nettoyée **localement** (`sessionStorage`) et redirigée vers `/login` une seule fois via un garde `isLoggingOut`.
  - **Aucun appel à `/auth/logout` n'est déclenché**, évitant définitivement la boucle infernale 401 -> refresh -> logout -> 401.
- **Échec 429 ou Réseau** :
  - En cas d'erreur de débit (HTTP 429) ou de déconnexion réseau, l'application ne déconnecte pas l'utilisateur.
  - Elle applique un backoff exponentiel (2s, 4s, 8s...) limité à 3 tentatives, puis signale un avertissement « Connexion instable » sans boucler.
- **Isolation des routes auth** :
  - Aucun refresh n'est jamais déclenché par un échec sur les endpoints `/auth/*`.

### 6.4 Isolation Multi-Fenêtres & Multi-Acteurs
- **Stockage exclusif en `sessionStorage`** :
  - L'access token, le refresh token, le profil utilisateur et l'expiration sont stockés dans le `sessionStorage` de l'onglet, garantissant une étanchéité totale entre onglets.
  - Suppression de la synchronisation de déconnexion entre onglets (`BroadcastChannel`, `storage`) : chaque onglet (Admin, Agent, Manager, Demandeur, Fournisseur) gère sa propre session sans déconnecter les autres.
- **Transmission du Refresh Token dans le corps HTTP (`body.refreshToken`)** :
  - Les cookies HTTP partagés écrasaient la session entre différents acteurs sur le même navigateur. Le backend accepte désormais le `refreshToken` directement dans le corps JSON de `/auth/refresh` et `/auth/logout` (avec fallback cookie pour rétrocompatibilité).
  - La rotation des refresh tokens est liée à chaque token individuel dans `refresh_tokens`, permettant à plusieurs acteurs de travailler simultanément sans invalidation mutuelle.

### 6.5 Backend & Rate Limiting Différencié
- **Durée des tokens** : Access token court (15m configurable via `JWT_ACCESS_TTL`), refresh token glissant de 7 jours (renouvelé à chaque refresh).
- **Endpoint `/auth/logout` idempotent** : Renvoie systématiquement HTTP 200 `{ success: true }`, même si le token est absent, déjà révoqué ou expiré.
- **Rate limiting granulaire** :
  - `/auth/login` : Limiteur strict (20 tentatives / 15 min par IP) contre les attaques par force brute.
  - `/auth/refresh` : Limiteur très souple (1000 requêtes / 15 min) évitant tout faux positif HTTP 429 lors de refreshs réguliers ou multi-onglets.
  - `/auth/logout` : Limiteur souple (500 requêtes / 15 min).

### 6.6 Synchronisation WebSocket & Notifications
- Dès qu'un rafraîchissement silencieux réussit, l'événement global `taima:token_refreshed` met à jour le token de la connexion Socket.IO (`socket.auth.token`) et reconnecte la socket si nécessaire.
- Le polling de notifications (`NotificationBell`) et la connexion WebSocket ne démarrent que si l'utilisateur est authentifié avec un token actif, avec nettoyage propre des timers au démontage.

