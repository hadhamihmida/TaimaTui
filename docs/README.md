# Guide de Déploiement et Migration Base de Données — Plateforme Taima

Ce document détaille la procédure officielle de configuration, de migration et d'exploitation de la base de données MySQL locale via **XAMPP** pour la plateforme **Taima** (Master Data Finance — TUI Group).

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
Le seed peuple les projets régionaux TUI (`WESTERN`, `NORDIC`, `TGBST`) et crée le compte Administrateur principal déclaré dans le `.env` :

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

## 3. Vérification dans phpMyAdmin

1. Ouvrez votre navigateur sur [http://localhost/phpmyadmin](http://localhost/phpmyadmin).
2. Dans le panneau latéral gauche, cliquez sur la base **taimaProjet**.
3. **Vérification des 12 tables** :
   * `projects` : Référentiel des projets TUI Group (`WESTERN`, `NORDIC`, `TGBST`).
   * `users` : Utilisateurs enregistrés (Administrateurs, Demandeurs, Fournisseurs).
   * `user_projects` : Liaisons d'habilitation entre utilisateurs et projets.
   * `refresh_tokens` : Sessions actives chiffrées avec rotation.
   * `password_resets` : Jetons temporaires de réinitialisation de mot de passe.
   * `vendor_invitations` : Invitations avec hachage SHA-256.
   * `vendor` & `vendorrequest` : Dossiers d'onboarding fournisseurs.
   * `vendor_profiles` : Données légales, administratives et bancaires.
   * `documents` : Fichiers justificatifs téléversés et versionnés.
   * `audit_logs` : Journal d'audit inviolable.
   * `schema_migrations` : Historique des fichiers SQL appliqués.
4. **Vérification des Déclencheurs (Triggers)** :
   * Cliquez sur la table `audit_logs` > onglet **Déclencheurs** (Triggers).
   * Vous devez visualiser `audit_logs_no_update` et `audit_logs_no_delete`. Toute tentative manuelle d'UPDATE ou DELETE sur cette table renvoie une erreur SQL `45000`.

---

## 4. Dépannage (Troubleshooting)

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
  * Si le port 3306 est pris par un autre service MySQL existant (ex. MySQL Server officiel de Windows), arrêtez ce service dans le gestionnaire de services Windows (`services.msc`).
  * Si le port 5000 est occupé, tuez le processus en cours ou changez `PORT=5001` dans `.env` et adaptez le proxy dans `frontend/vite.config.js`.

### D. Accès refusé (`ER_ACCESS_DENIED_ERROR`)
* **Symptôme** : Erreur d'authentification utilisateur `root`.
* **Solution** :
  * Si vous avez configuré un mot de passe pour `root` dans XAMPP, renseignez-le dans `backend/.env` : `DB_PASSWORD=mon_mot_de_passe`.
  * Si aucun mot de passe n'est configuré (installation standard XAMPP), laissez `DB_PASSWORD=` vide.

