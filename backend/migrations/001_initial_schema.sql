-- 001_initial_schema.sql
-- Taima Platform Master Data Finance

CREATE TABLE IF NOT EXISTS projects (
  id VARCHAR(64) PRIMARY KEY,
  code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(128) NOT NULL,
  countries JSON NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin', 'agent', 'manager', 'vendor', 'requester', 'ADMIN', 'AGENT', 'MANAGER', 'VENDOR', 'REQUESTER') NOT NULL,
  full_name VARCHAR(255) NOT NULL,
  phone VARCHAR(64) NULL,
  status ENUM('ACTIVE', 'PENDING_APPROVAL', 'LOCKED', 'DISABLED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  locale ENUM('fr', 'en', 'ar') NOT NULL DEFAULT 'fr',
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  last_login_at DATETIME NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_users_email (email),
  KEY idx_users_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_projects (
  user_id VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, project_id),
  CONSTRAINT fk_user_projects_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_user_projects_project FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  token_hash VARCHAR(64) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  revoked_at DATETIME NULL,
  replaced_by VARCHAR(64) NULL,
  ip VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_refresh_tokens_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  KEY idx_refresh_tokens_hash (token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS password_resets (
  id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  token_hash VARCHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_password_resets_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
  KEY idx_password_resets_hash (token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vendor_invitations (
  id VARCHAR(64) PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  email VARCHAR(255) NOT NULL,
  company_hint VARCHAR(255) NULL,
  project_id VARCHAR(64) NOT NULL,
  invited_by VARCHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  revoked_at DATETIME NULL,
  status ENUM('SENT', 'USED', 'EXPIRED', 'REVOKED') NOT NULL DEFAULT 'SENT',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_vendor_invitations_project FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE RESTRICT,
  CONSTRAINT fk_vendor_invitations_invited_by FOREIGN KEY (invited_by) REFERENCES users (id) ON DELETE RESTRICT,
  KEY idx_vendor_invitations_email_status (email, status),
  KEY idx_vendor_invitations_project_status (project_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vendor (
  id VARCHAR(64) PRIMARY KEY,
  vendor_request_id VARCHAR(64) NULL,
  vendor_name VARCHAR(255) NOT NULL,
  vat_number VARCHAR(64) NULL,
  registration_number VARCHAR(64) NULL,
  address VARCHAR(255) NULL,
  iban VARCHAR(64) NULL,
  bic_swift VARCHAR(16) NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vendorrequest (
  id VARCHAR(64) PRIMARY KEY,
  project_id VARCHAR(64) NOT NULL,
  invitation_id VARCHAR(64) NULL,
  vendor_user_id VARCHAR(64) NOT NULL,
  created_by VARCHAR(64) NULL,
  status ENUM('DRAFT', 'PENDING', 'UNDER_REVIEW', 'MISSING_INFORMATION', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'DRAFT',
  current_step TINYINT NOT NULL DEFAULT 1,
  draft_data JSON NULL,
  extracted_ocr_data JSON NULL,
  risk_score DECIMAL(4,3) NULL,
  review_comment TEXT NULL,
  missing_info_comment TEXT NULL,
  submitted_at DATETIME NULL,
  last_status_change_at DATETIME NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_vendorrequest_project FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE RESTRICT,
  CONSTRAINT fk_vendorrequest_vendor_user FOREIGN KEY (vendor_user_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_vendorrequest_invitation FOREIGN KEY (invitation_id) REFERENCES vendor_invitations (id) ON DELETE SET NULL,
  CONSTRAINT fk_vendorrequest_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
  KEY idx_vendorrequest_project_status (project_id, status),
  KEY idx_vendorrequest_created_by (created_by),
  KEY idx_vendorrequest_vendor_user (vendor_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vendor_profiles (
  id VARCHAR(64) PRIMARY KEY,
  vendor_request_id VARCHAR(64) NOT NULL UNIQUE,
  company_name VARCHAR(255) NULL,
  legal_form VARCHAR(255) NULL,
  vat_number VARCHAR(64) NULL,
  registration_number VARCHAR(64) NULL,
  address_line VARCHAR(255) NULL,
  postal_code VARCHAR(32) NULL,
  city VARCHAR(128) NULL,
  country CHAR(2) NULL,
  iban VARCHAR(64) NULL,
  swift_bic VARCHAR(16) NULL,
  account_holder VARCHAR(255) NULL,
  bank_name VARCHAR(255) NULL,
  contact_first_name VARCHAR(128) NULL,
  contact_last_name VARCHAR(128) NULL,
  contact_email VARCHAR(255) NULL,
  contact_phone VARCHAR(32) NULL,
  contact_job_title VARCHAR(128) NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_vendor_profiles_request FOREIGN KEY (vendor_request_id) REFERENCES vendorrequest (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS documents (
  id VARCHAR(64) PRIMARY KEY,
  vendor_request_id VARCHAR(64) NOT NULL,
  type ENUM('RIB', 'SWIFT', 'TAX_CERTIFICATE', 'VAT_CERTIFICATE', 'COMPANY_REGISTRATION', 'OTHER') NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  stored_name VARCHAR(128) NOT NULL,
  mime_type VARCHAR(128) NOT NULL,
  size_bytes BIGINT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  version INT NOT NULL DEFAULT 1,
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  uploaded_by VARCHAR(64) NOT NULL,
  uploaded_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_documents_request FOREIGN KEY (vendor_request_id) REFERENCES vendorrequest (id) ON DELETE CASCADE,
  CONSTRAINT fk_documents_uploaded_by FOREIGN KEY (uploaded_by) REFERENCES users (id) ON DELETE RESTRICT,
  UNIQUE KEY unique_document_version (vendor_request_id, type, version),
  KEY idx_documents_request_type (vendor_request_id, type, is_current)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
  id VARCHAR(64) PRIMARY KEY,
  action VARCHAR(128) NOT NULL,
  old_data JSON NULL,
  new_data JSON NULL,
  vendor_request_id VARCHAR(64) NULL,
  performed_by VARCHAR(64) NULL,
  ip VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_audit_logs_request FOREIGN KEY (vendor_request_id) REFERENCES vendorrequest (id) ON DELETE SET NULL,
  CONSTRAINT fk_audit_logs_performed_by FOREIGN KEY (performed_by) REFERENCES users (id) ON DELETE SET NULL,
  KEY idx_audit_logs_request (vendor_request_id),
  KEY idx_audit_logs_performed_by (performed_by)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TRIGGER IF EXISTS audit_logs_no_update;
CREATE TRIGGER audit_logs_no_update
BEFORE UPDATE ON audit_logs
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Updates are forbidden on audit_logs table (append-only)';
END;

DROP TRIGGER IF EXISTS audit_logs_no_delete;
CREATE TRIGGER audit_logs_no_delete
BEFORE DELETE ON audit_logs
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Deletes are forbidden on audit_logs table (append-only)';
END;
