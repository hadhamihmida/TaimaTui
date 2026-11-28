-- Migration 006: Ajout de document_id sur request_comments pour lier des justifications
ALTER TABLE request_comments ADD COLUMN document_id VARCHAR(64) NULL AFTER parent_id;
