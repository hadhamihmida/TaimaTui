CREATE TABLE IF NOT EXISTS projects (
  id VARCHAR(64) PRIMARY KEY,
  code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(128) NOT NULL,
  countries JSON NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(64) PRIMARY KEY,
  full_name VARCHAR(255) NOT NULL,
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('REQUESTER', 'VENDOR', 'AGENT', 'MANAGER', 'ADMIN') NOT NULL,
  status ENUM('ACTIVE', 'PENDING_APPROVAL', 'LOCKED', 'DISABLED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  project_scope JSON NULL,
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  last_login_at DATETIME NULL,
  locale ENUM('fr', 'en', 'ar') NOT NULL DEFAULT 'fr',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS vendor_invitations (
  id VARCHAR(64) PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  email VARCHAR(255) NOT NULL,
  vendor_company_hint VARCHAR(255) NULL,
  project_id VARCHAR(64) NOT NULL,
  invited_by VARCHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  revoked_at DATETIME NULL,
  status ENUM('SENT', 'USED', 'EXPIRED', 'REVOKED') NOT NULL DEFAULT 'SENT',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_vendor_invitations_email_status (email, status),
  KEY idx_vendor_invitations_project_status (project_id, status)
);

CREATE TABLE IF NOT EXISTS vendor_profiles (
  id VARCHAR(64) PRIMARY KEY,
  vendor_id VARCHAR(64) NOT NULL,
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
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL
);

CREATE TABLE IF NOT EXISTS vendorrequest (
  id VARCHAR(64) PRIMARY KEY,
  vendor_id VARCHAR(64) NOT NULL,
  project_id VARCHAR(64) NOT NULL,
  invitation_id VARCHAR(64) NULL,
  status ENUM('DRAFT', 'PENDING', 'UNDER_REVIEW', 'MISSING_INFORMATION', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'DRAFT',
  current_step INT NOT NULL DEFAULT 1,
  submitted_at DATETIME NULL,
  last_status_change_at DATETIME NULL,
  missing_info_comment TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  KEY idx_vendorrequest_project_status (project_id, status),
  KEY idx_vendorrequest_vendor_id (vendor_id)
);

CREATE TABLE IF NOT EXISTS documents (
  id VARCHAR(64) PRIMARY KEY,
  request_id VARCHAR(64) NOT NULL,
  type VARCHAR(64) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  storage_path VARCHAR(512) NOT NULL,
  sha256 CHAR(64) NOT NULL,
  size_bytes BIGINT NOT NULL,
  uploaded_by VARCHAR(64) NOT NULL,
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY unique_document_version (request_id, type, version)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id VARCHAR(64) PRIMARY KEY,
  action VARCHAR(128) NOT NULL,
  old_data JSON NULL,
  new_data JSON NULL,
  actor VARCHAR(64) NULL,
  ip_address VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
