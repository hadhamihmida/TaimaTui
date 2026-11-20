# Guide de Déploiement et Migration Base de Données — Plateforme Taima

Ce document détaille la procédure officielle de configuration, de migration, d'exploitation de la base de données MySQL locale via **XAMPP** et de parcours de test pour la plateforme **Taima** (Master Data Finance — TUI Group).

---

## 1. Prérequis & Environnement

* **XAMPP** avec service **MySQL** installé et opérationnel.
* **Node.js** (v18.x ou v20.x LTS) et **npm**.
* **Base de données cible** : `taimaProjet`.
* **Hôte** : `localhost` (port standard `3306`).
* **Utilisateur par défaut** : `root` (sans mot de passe).

---

## 2. Procédure d'Installation et d'Initialisation XAMPP

### Étape 1 : Démarrer le service MySQL
1. Ouvrez le **XAMPP Control Panel**.
2. Sur la ligne **MySQL**, cliquez sur le bouton **Start**.
3. Assurez-vous que le voyant devient vert et que le port `3306` est bien affiché.

### Étape 2 : Configuration de l'environnement (.env)
Vérifiez ou créez le fichier `backend/.env` à la racine du dossier `backend/` :

```ini
NODE_ENV=development
PORT=5000
APP_URL=http://localhost:3000
CORS_ORIGINS=http://localhost:3000

# Paramètres de connexion MySQL (XAMPP)
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=
DB_NAME=taimaProjet

# Clés de session et jetons JWT
JWT_ACCESS_SECRET=taima-jwt-access-secret-development-value-9876543210
JWT_REFRESH_SECRET=taima-jwt-refresh-secret-development-value-1234567890
JWT_ACCESS_TTL=15m
REFRESH_TTL_DAYS=7

INVITATION_TTL_DAYS=7
UPLOAD_DIR=./storage/documents
UPLOAD_MAX_MB=5

MAIL_TRANSPORT=console
MAIL_FROM=no-reply@taima.local

# Compte administrateur initialisé lors du seed
ADMIN_EMAIL=admin@taima.local
ADMIN_PASSWORD=AdminPass!2026Secure
```

> ⚠️ **Sécurité** : Aucun mot de passe ne doit être écrit en dur dans le code source ou versionné. Utilisez toujours les variables d'environnement.

---

### Étape 3 : Installation des dépendances
Depuis la racine du projet (`taiima/`) :

```powershell
npm run setup
```

---

### Étape 4 : Exécution des migrations (Idempotentes)
Le script de migration crée automatiquement la base `taimaProjet` si elle n'existe pas (encodage `utf8mb4_unicode_ci`) et applique les scripts SQL non encore joués grâce à la table de suivi `schema_migrations`.

```powershell
npm run migrate
```

*Note : Deux exécutions successives de cette commande ne produisent aucune erreur et signalent que la base est déjà à jour.*

---

### Étape 5 : Initialisation des données de référence (Seed)
Le seed peuple les projets régionaux TUI (`WESTERN`, `NORDIC`, `TGBST`) et initialise les comptes de base :
- **Admin** : `admin@taima.local` (`AdminPass!2026Secure`)
- **Agent Master Data** : `agent@taima.local` (`AgentPass!2026Secure`)
- **Manager** : `manager@taima.local` (`ManagerPass!2026Secure`)

```powershell
npm run seed
```

---

### Étape 6 : Lancement des serveurs
Lancez simultanément l'API backend (`localhost:5000`) et le frontend React (`localhost:3000`) :

```powershell
npm run dev
```

* Au démarrage, le backend vérifie la connexion MySQL. Si la base est prête, le terminal affiche :
  `[MySQL Connecté] Base de données 'taimaProjet' sur localhost:3306`

---

## 3. Architecture des Tables et Sécurité dans phpMyAdmin

1. Ouvrez votre navigateur sur [http://localhost/phpmyadmin](http://localhost/phpmyadmin).
2. Dans le panneau latéral gauche, cliquez sur la base **taimaProjet**.
3. **Structure des 15 tables** :
   * `projects` : Référentiel des projets TUI Group (`WESTERN`, `NORDIC`, `TGBST`).
   * `users` : Utilisateurs enregistrés (`admin`, `requester`, `vendor`, `agent`, `manager`).
   * `user_projects` : Habilitations multi-projets.
   * `refresh_tokens` : Sessions actives chiffrées avec rotation automatique.
   * `password_resets` : Jetons temporaires de réinitialisation de mot de passe.
   * `vendor_invitations` : Invitations fournisseurs avec jeton SHA-256 et expiration 7 jours.
   * `vendor` : Référentiel validé des fournisseurs (Master Data officiel).
   * `vendorrequest` : Dossiers de demandes d'onboarding (avec versionnage optimiste).
   * `vendor_profiles` : Données légales, administratives et coordonnées bancaires.
   * `documents` : Pièces justificatives stockées et versionnées (KBIS, RIB, etc.).
   * `request_reviews` : Historique des avis et décisions intermédiaires (Agent & Manager).
   * `erp_exports` : Journal des transferts vers le système ERP (SAP).
   * `notifications` : Système de notifications internes en temps réel avec cloche badge.
   * `audit_logs` : Journal d'audit inviolable (append-only).
   * `schema_migrations` : Historique d'application des scripts SQL.
4. **Vérification des Déclencheurs (Triggers)** :
   * Cliquez sur la table `audit_logs` > onglet **Déclencheurs** (Triggers).
   * Vous visualisez `audit_logs_no_update` et `audit_logs_no_delete`. Toute tentative d'UPDATE ou DELETE sur cette table renvoie une erreur SQL `45000`.

---

## 4. Parcours de Test Complet Multi-Rôles (5 Rôles)

L'application couvre l'intégralité du cycle de vie sans aucun mode démo ni simulation fictive.

| Rôle | URL | Identifiants par défaut | Rôle & Actions Clés |
| :--- | :--- | :--- | :--- |
| **Administrateur** | `/admin` | `admin@taima.local` / `AdminPass!2026Secure` | Validation des comptes Demandeurs (`APPROVE`) et Création d'agents / managers internes. |
| **Demandeur** | `/requester` | Crée via `/register` ou compte de test | Invitation de fournisseurs avec sélection du projet TUI et suivi du dossier. |
| **Fournisseur** | `/vendor` | Lien d'invitation reçu par email | Saisie des informations légales/bancaires, dépôt des 4 pièces justificatives et soumission (`PENDING`). |
| **Agent Master Data** | `/agent` | `agent@taima.local` / `AgentPass!2026Secure` | File d'attente (M4-01), visionneuse côte-à-côte (M4-02), contrôle Modulo 97, validation niveau 1 (`UNDER_REVIEW` étape 6). |
| **Manager** | `/manager` | `manager@taima.local` / `ManagerPass!2026Secure` | Tableau de bord KPIs (M9-01), analyse du risque & diffs IBAN, validation 1-clic avec toast d'annulation 5s, transfert SAP. |

### Déroulement du cycle de vie d'un dossier
1. **Fournisseur** remplit son dossier et clique sur **Soumettre** → Le statut passe à `PENDING` (étape 4).
2. **Agent Master Data** accède à `/agent`, clique sur **Prendre en charge** → Le statut passe à `UNDER_REVIEW` (étape 5).
3. L'Agent consulte la visionneuse PDF côte à côte, vérifie la checklist automatique (IBAN modulo 97, TVA, doublons) et clique sur **Valider (niveau 1)** → Le dossier passe à l'étape 6 (Attente Approbation Manager).
4. **Manager** accède à `/manager`, examine la fiche 360°, vérifie les éventuels diffs sur l'IBAN (UC_A3) et clique sur **Approuver définitivement** :
   - Un toast d'annulation de 5 secondes s'affiche (possibilité d'annuler).
   - À confirmation, le dossier passe au statut final `APPROVED` (étape 7), le fournisseur est inscrit dans la table `vendor`, et un export ERP (SAP) est déclenché.
5. Le **Fournisseur** et le **Demandeur** voient immédiatement le statut `APPROVED` et la référence SAP.

---

## 5. Dépannage (Troubleshooting)

### A. MySQL éteint (`ECONNREFUSED` / Impossible de joindre MySQL)
* **Symptôme** : Le backend s'arrête avec le message :
  `[ERREUR CRITIQUE] Impossible de joindre MySQL !`
* **Solution** :
  1. Ouvrez XAMPP Control Panel.
  2. Démarrez le module **MySQL**.
  3. Relancez la commande.

### B. Base absente (`ER_BAD_DB_ERROR: Unknown database 'taimaProjet'`)
* **Symptôme** : Tentative de connexion sur une base inexistante.
* **Solution** :
  Exécutez `npm run migrate`. Le script se connecte au serveur MySQL sans spécifier de base et exécute automatiquement :
  `CREATE DATABASE IF NOT EXISTS taimaProjet CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`

### C. Port occupé (`EADDRINUSE: 3306` ou `5000`)
* **Symptôme** : MySQL ne démarre pas dans XAMPP ou le backend Node.js ne peut pas lier le port `5000`.
* **Solution** :
  * Si le port 3306 est pris par un autre service MySQL existant, arrêtez ce service dans le gestionnaire de services Windows (`services.msc`).
  * Si le port 5000 est occupé, arrêtez le processus en cours ou adaptez `PORT=5001` dans `.env` et le proxy dans `frontend/vite.config.js`.

### D. Accès refusé (`ER_ACCESS_DENIED_ERROR`)
* **Symptôme** : Erreur d'authentification utilisateur `root`.
* **Solution** :
  * Si vous avez configuré un mot de passe pour `root` dans XAMPP, renseignez-le dans `backend/.env` : `DB_PASSWORD=mon_mot_de_passe`.
