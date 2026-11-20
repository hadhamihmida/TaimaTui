-- 003_agent_manager.sql
-- Extension pour Modules M4 (Master Data Agent) et M9 (Manager Validation & KPI)

-- 1. Extension de la table vendorrequest
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS assigned_agent_id VARCHAR(64) NULL;
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS agent_verified_by VARCHAR(64) NULL;
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS agent_verified_at DATETIME NULL;
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS manager_decision_by VARCHAR(64) NULL;
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS manager_decision_at DATETIME NULL;
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS decision_comment TEXT NULL;
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 0;
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS sap_sync_status ENUM('NOT_SENT', 'SYNCED', 'FAILED') NOT NULL DEFAULT 'NOT_SENT';
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS sap_reference VARCHAR(128) NULL;
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS sap_synced_at DATETIME NULL;
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS sap_last_error TEXT NULL;

-- Index pour la file d'attente et les KPI
CREATE INDEX IF NOT EXISTS idx_vr_status_step ON vendorrequest (status, current_step);
CREATE INDEX IF NOT EXISTS idx_vr_assigned_agent ON vendorrequest (assigned_agent_id);
CREATE INDEX IF NOT EXISTS idx_vr_proj_submitted ON vendorrequest (project_id, submitted_at);

-- 2. Extension de la table users
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS created_by VARCHAR(64) NULL;

-- 3. Table des revues et avis de décision
CREATE TABLE IF NOT EXISTS request_reviews (
  id VARCHAR(64) PRIMARY KEY,
  vendor_request_id VARCHAR(64) NOT NULL,
  reviewer_id VARCHAR(64) NOT NULL,
  role ENUM('agent', 'manager') NOT NULL,
  decision ENUM('TAKEN', 'VERIFIED', 'INFO_REQUESTED', 'REJECTED', 'APPROVED', 'RETURNED') NOT NULL,
  comment TEXT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_reviews_request FOREIGN KEY (vendor_request_id) REFERENCES vendorrequest (id) ON DELETE CASCADE,
  CONSTRAINT fk_reviews_reviewer FOREIGN KEY (reviewer_id) REFERENCES users (id) ON DELETE RESTRICT,
  KEY idx_reviews_req_date (vendor_request_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Table des exports ERP (simulation / connexion réelle)
CREATE TABLE IF NOT EXISTS erp_exports (
  id VARCHAR(64) PRIMARY KEY,
  vendor_request_id VARCHAR(64) NOT NULL,
  payload JSON NOT NULL,
  status ENUM('SYNCED', 'FAILED', 'PENDING') NOT NULL DEFAULT 'PENDING',
  ack_reference VARCHAR(128) NULL,
  error_message TEXT NULL,
  attempt INT NOT NULL DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_erp_request FOREIGN KEY (vendor_request_id) REFERENCES vendorrequest (id) ON DELETE CASCADE,
  KEY idx_erp_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Table des notifications internes
CREATE TABLE IF NOT EXISTS notifications (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  type VARCHAR(64) NOT NULL,
  title VARCHAR(255) NOT NULL,
  body TEXT NOT NULL,
  vendor_request_id VARCHAR(64) NULL,
  read_at DATETIME NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_notif_request FOREIGN KEY (vendor_request_id) REFERENCES vendorrequest (id) ON DELETE CASCADE,
  KEY idx_notif_user_read (user_id, read_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
