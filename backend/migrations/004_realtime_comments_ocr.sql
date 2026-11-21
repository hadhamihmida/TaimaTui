-- 004_realtime_comments_ocr.sql
-- Extension pour Temps Réel, Commentaires, Visibilité Projet ("Invité par") et Cohérence Documentaire / OCR

-- 1. Visibilité par projet & "Invité par" sur vendorrequest
ALTER TABLE vendorrequest ADD COLUMN IF NOT EXISTS invited_by_user_id VARCHAR(64) NULL;
CREATE INDEX IF NOT EXISTS idx_vr_invited_by ON vendorrequest (invited_by_user_id);

-- 2. "Invité par" et projet sur le référentiel vendor
ALTER TABLE vendor ADD COLUMN IF NOT EXISTS invited_by_user_id VARCHAR(64) NULL;
ALTER TABLE vendor ADD COLUMN IF NOT EXISTS project_id VARCHAR(64) NULL;
CREATE INDEX IF NOT EXISTS idx_v_invited_by ON vendor (invited_by_user_id);
CREATE INDEX IF NOT EXISTS idx_v_project ON vendor (project_id);

-- 3. Rétro-remplissage des données existantes depuis vendor_invitations
UPDATE vendorrequest vr
JOIN vendor_invitations vi ON vr.invitation_id = vi.id
SET vr.invited_by_user_id = vi.invited_by
WHERE vr.invited_by_user_id IS NULL;

UPDATE vendorrequest vr
JOIN users u ON vr.vendor_user_id = u.id
JOIN vendor_invitations vi ON vi.email = u.email AND vi.project_id = vr.project_id
SET vr.invitation_id = vi.id, vr.invited_by_user_id = vi.invited_by
WHERE vr.invited_by_user_id IS NULL;

UPDATE vendor v
JOIN vendorrequest vr ON v.vendor_request_id = vr.id
SET v.project_id = vr.project_id, v.invited_by_user_id = vr.invited_by_user_id
WHERE v.project_id IS NULL OR v.invited_by_user_id IS NULL;

-- 4. Table des commentaires contextuels (Pillar C)
CREATE TABLE IF NOT EXISTS request_comments (
  id VARCHAR(64) PRIMARY KEY,
  vendor_request_id VARCHAR(64) NOT NULL,
  author_id VARCHAR(64) NOT NULL,
  author_role ENUM('admin', 'requester', 'vendor', 'agent', 'manager') NOT NULL,
  content TEXT NOT NULL,
  visibility ENUM('EXTERNAL', 'INTERNAL') NOT NULL DEFAULT 'EXTERNAL',
  parent_id VARCHAR(64) NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_comments_request FOREIGN KEY (vendor_request_id) REFERENCES vendorrequest (id) ON DELETE CASCADE,
  CONSTRAINT fk_comments_author FOREIGN KEY (author_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT fk_comments_parent FOREIGN KEY (parent_id) REFERENCES request_comments (id) ON DELETE SET NULL,
  KEY idx_comments_request_vis (vendor_request_id, visibility, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Données d'analyse OCR et cohérence sur documents (Pillar D)
ALTER TABLE documents ADD COLUMN IF NOT EXISTS extracted_data JSON NULL;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS ocr_status ENUM('PENDING', 'OK', 'WARNING', 'ERROR', 'UNVERIFIABLE') NOT NULL DEFAULT 'PENDING';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS ocr_error TEXT NULL;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS analyzed_at DATETIME NULL;
CREATE INDEX IF NOT EXISTS idx_doc_ocr_status ON documents (ocr_status);
