import React, { useState, useRef } from 'react';
import { Button } from './Button.jsx';
import { useTranslation } from '../i18n/LanguageContext.jsx';
import { getAccessToken } from '../services/api.js';

export function FileDropzone({
  type,
  title,
  required = false,
  currentDoc = null,
  onUpload,
  onDelete,
  disabled = false,
}) {
  const { t } = useTranslation();
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(null);
  const fileInputRef = useRef(null);

  const handleDragOver = (e) => {
    e.preventDefault();
    if (!disabled) setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = async (e) => {
    e.preventDefault();
    setIsDragging(false);
    if (disabled) return;

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await processFile(e.dataTransfer.files[0]);
    }
  };

  const handleFileChange = async (e) => {
    if (e.target.files && e.target.files.length > 0) {
      await processFile(e.target.files[0]);
      e.target.value = '';
    }
  };

  const processFile = async (file) => {
    setError(null);

    // Contrôle taille côté client (5 Mo)
    if (file.size > 5 * 1024 * 1024) {
      setError('La taille du fichier dépasse 5 Mo.');
      return;
    }

    // Contrôle extension basique
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (!['pdf', 'png', 'jpg', 'jpeg'].includes(ext)) {
      setError('Format invalide. Seuls les fichiers PDF, PNG et JPG sont acceptés.');
      return;
    }

    try {
      setUploading(true);
      await onUpload(type, file);
    } catch (err) {
      setError(err.message || 'Échec du téléversement.');
    } finally {
      setUploading(false);
    }
  };

  const formatFileSize = (bytes) => {
    if (!bytes) return '0 Ko';
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
  };

  const handleDownload = () => {
    if (!currentDoc) return;
    const token = getAccessToken();
    // Téléchargement authentifié
    const downloadUrl = `/api/v1/vendor/request/documents/${currentDoc.id}/download`;
    fetch(downloadUrl, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => {
        if (!res.ok) throw new Error('Erreur de téléchargement.');
        return res.blob();
      })
      .then((blob) => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = currentDoc.file_name || 'document.pdf';
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        a.remove();
      })
      .catch((err) => {
        setError(err.message);
      });
  };

  return (
    <div className={`doc-card ${currentDoc ? 'doc-uploaded' : 'doc-missing'} ${error ? 'doc-has-error' : ''}`}>
      <div className="doc-card-header">
        <div className="doc-card-title-group">
          <span className="doc-type-icon" aria-hidden="true">
            {currentDoc ? '📄' : '📎'}
          </span>
          <div>
            <h4 className="doc-title">
              {title}
              {required && <span className="required-star" title="Obligatoire"> *</span>}
            </h4>
            <span className="doc-status-text">
              {currentDoc ? `Déposé (version ${currentDoc.version})` : 'Pièce manquante'}
            </span>
          </div>
        </div>

        {currentDoc && (
          <span className="badge badge-success">
            ✓ Conforme
          </span>
        )}
      </div>

      {currentDoc ? (
        <div className="doc-uploaded-info">
          <div className="doc-details">
            <span className="doc-filename" title={currentDoc.file_name}>
              {currentDoc.file_name}
            </span>
            <span className="doc-meta">
              {formatFileSize(currentDoc.size_bytes)} • {new Date(currentDoc.uploaded_at).toLocaleDateString()}
            </span>
          </div>

          <div className="doc-actions">
            <Button variant="outline" size="sm" onClick={handleDownload}>
              📥 {t('vendor.download', 'Télécharger')}
            </Button>
            {!disabled && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  loading={uploading}
                >
                  🔄 {t('vendor.replacePrompt', 'Remplacer')}
                </Button>
                {onDelete && (
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => onDelete(currentDoc.id)}
                  >
                    🗑️
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      ) : (
        <div
          className={`dropzone-area ${isDragging ? 'dropzone-active' : ''} ${disabled ? 'dropzone-disabled' : ''}`}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={() => !disabled && fileInputRef.current?.click()}
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-label={title}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.png,.jpg,.jpeg"
            style={{ display: 'none' }}
            onChange={handleFileChange}
            disabled={disabled || uploading}
          />

          <div className="dropzone-content">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <p className="dropzone-text">{t('vendor.dropzonePrompt')}</p>
            <span className="dropzone-hint">PDF, PNG ou JPG (max. 5 Mo)</span>
          </div>
        </div>
      )}

      {error && <p className="form-error mt-2">{error}</p>}
    </div>
  );
}
