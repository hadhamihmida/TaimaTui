-- 005_document_content_analysis.sql
-- Ajout des deux statuts distincts par pièce (Format et Contenu) et de la matrice de comparaison

ALTER TABLE documents ADD COLUMN IF NOT EXISTS format_status ENUM('OK', 'KO') NOT NULL DEFAULT 'OK';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS content_status ENUM('EN_ANALYSE', 'CONFORME', 'A_VERIFIER', 'NON_CONFORME', 'EN_ATTENTE_DES_DONNEES', 'NON_VERIFIE') NOT NULL DEFAULT 'EN_ANALYSE';
ALTER TABLE documents ADD COLUMN IF NOT EXISTS content_details JSON NULL;

-- Mise à jour rétroactive des enregistrements existants
UPDATE documents
SET format_status = 'OK',
    content_status = CASE
      WHEN ocr_status = 'OK' THEN 'CONFORME'
      WHEN ocr_status = 'ERROR' THEN 'NON_CONFORME'
      WHEN ocr_status = 'UNVERIFIABLE' THEN 'A_VERIFIER'
      WHEN ocr_status = 'WARNING' THEN 'A_VERIFIER'
      ELSE 'EN_ANALYSE'
    END
WHERE content_status = 'EN_ANALYSE' AND analyzed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_doc_content_status ON documents (content_status);
