import React, { useState, useEffect, useRef } from 'react';
import { getAccessToken } from '../services/api.js';

const DOC_TYPE_LABELS = {
  RIB: 'RIB / Relevé bancaire',
  SWIFT: 'Attestation SWIFT',
  TAX_CERTIFICATE: 'Attestation fiscale',
  VAT_CERTIFICATE: 'Certificat de TVA',
  COMPANY_REGISTRATION: 'Extrait Kbis / Registre',
  OTHER: 'Autre document',
};

export function DocumentViewer({ documents = [], requestId, apiBase = '/api/v1/agent' }) {
  const currentDocs = documents.filter((d) => d.is_current !== false);
  const [selectedDocId, setSelectedDocId] = useState(null);
  const [blobUrl, setBlobUrl] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [zoom, setZoom] = useState(100);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const viewerRef = useRef(null);

  // Sélectionner le premier document par défaut
  useEffect(() => {
    if (currentDocs.length > 0 && !selectedDocId) {
      setSelectedDocId(currentDocs[0].id);
    }
  }, [currentDocs, selectedDocId]);

  const activeDoc = currentDocs.find((d) => d.id === selectedDocId);

  // Chargement authentifié du flux de fichier (Blob)
  useEffect(() => {
    if (!activeDoc || !requestId) {
      setBlobUrl(null);
      return;
    }

    let isMounted = true;
    setLoading(true);
    setError(null);

    const token = getAccessToken() || '';
    const fileUrl = `${apiBase}/requests/${requestId}/documents/${activeDoc.id}/file`;

    fetch(fileUrl, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Impossible de charger le document (HTTP ${response.status}).`);
        }
        return response.blob();
      })
      .then((blob) => {
        if (isMounted) {
          const url = URL.createObjectURL(blob);
          setBlobUrl((prev) => {
            if (prev) URL.revokeObjectURL(prev);
            return url;
          });
          setLoading(false);
        }
      })
      .catch((err) => {
        if (isMounted) {
          setError(err.message || 'Erreur lors de la lecture du document.');
          setLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [activeDoc, requestId, apiBase]);

  // Nettoyage de l'URL Blob
  useEffect(() => {
    return () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [blobUrl]);

  const handleZoomIn = () => setZoom((prev) => Math.min(200, prev + 25));
  const handleZoomOut = () => setZoom((prev) => Math.max(50, prev - 25));
  const handleZoomReset = () => setZoom(100);

  const toggleFullscreen = () => {
    if (!viewerRef.current) return;
    if (!document.fullscreenElement) {
      viewerRef.current.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  if (currentDocs.length === 0) {
    return (
      <div className="doc-viewer-empty">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="text-muted mb-2">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
        </svg>
        <p className="font-semibold">Aucun document justificatif déposé</p>
        <p className="text-muted text-sm">Le fournisseur n'a pas encore téléversé de pièces pour cette demande.</p>
      </div>
    );
  }

  const isPdf = activeDoc?.mime_type === 'application/pdf';
  const isImage = activeDoc?.mime_type?.startsWith('image/');

  return (
    <div className={`doc-viewer-container ${isFullscreen ? 'fullscreen' : ''}`} ref={viewerRef}>
      {/* Onglets des pièces */}
      <div className="doc-viewer-tabs" role="tablist" aria-label="Documents justificatifs">
        {currentDocs.map((doc) => {
          const isActive = doc.id === selectedDocId;
          const label = DOC_TYPE_LABELS[doc.type] || doc.file_name;
          return (
            <button
              key={doc.id}
              role="tab"
              aria-selected={isActive}
              className={`doc-tab-btn ${isActive ? 'active' : ''}`}
              onClick={() => {
                setSelectedDocId(doc.id);
                setZoom(100);
              }}
            >
              <span className="doc-tab-icon">
                {doc.type === 'RIB' ? '🏦' : doc.type === 'SWIFT' ? '🌐' : '📄'}
              </span>
              <span className="doc-tab-label">{label}</span>
            </button>
          );
        })}
      </div>

      {/* Barre d'outils (Zoom, Plein écran, Téléchargement) */}
      <div className="doc-viewer-toolbar">
        <div className="toolbar-left">
          <span className="doc-meta-name font-semibold text-sm">
            {activeDoc?.file_name}
          </span>
          <span className="doc-meta-size text-muted text-xs ml-2">
            ({Math.round((activeDoc?.size_bytes || 0) / 1024)} Ko)
          </span>
        </div>

        <div className="toolbar-actions">
          <button
            type="button"
            className="btn-toolbar"
            onClick={handleZoomOut}
            disabled={zoom <= 50}
            title="Zoom arrière (-)"
            aria-label="Zoom arrière"
          >
            🔍−
          </button>
          <span className="zoom-level text-xs font-mono">{zoom}%</span>
          <button
            type="button"
            className="btn-toolbar"
            onClick={handleZoomIn}
            disabled={zoom >= 200}
            title="Zoom avant (+)"
            aria-label="Zoom avant"
          >
            🔍+
          </button>
          <button
            type="button"
            className="btn-toolbar"
            onClick={handleZoomReset}
            title="Réinitialiser zoom"
            aria-label="Réinitialiser zoom"
          >
            100%
          </button>

          <button
            type="button"
            className="btn-toolbar"
            onClick={toggleFullscreen}
            title="Plein écran"
            aria-label="Basculer plein écran"
          >
            ⛶
          </button>

          {blobUrl && (
            <a
              href={blobUrl}
              download={activeDoc?.file_name}
              className="btn-toolbar btn-toolbar-primary"
              title="Télécharger le fichier"
              aria-label="Télécharger"
            >
              ⬇ Télécharger
            </a>
          )}
        </div>
      </div>

      {/* Zone de rendu de la pièce */}
      <div className="doc-viewer-canvas">
        {loading && (
          <div className="doc-loading">
            <span className="spinner spinner-lg" aria-hidden="true" />
            <p className="mt-3 text-sm text-muted">Chargement sécurisé du document...</p>
          </div>
        )}

        {error && (
          <div className="doc-error">
            <span className="text-danger text-2xl">⚠️</span>
            <p className="font-semibold mt-2 text-danger">Échec d'affichage du document</p>
            <p className="text-sm text-muted">{error}</p>
          </div>
        )}

        {!loading && !error && blobUrl && (
          <div className="doc-content-wrapper" style={{ transform: isImage ? `scale(${zoom / 100})` : 'none', transformOrigin: 'top center' }}>
            {isPdf && (
              <iframe
                src={`${blobUrl}#view=FitH&zoom=${zoom}`}
                title={activeDoc?.file_name}
                className="doc-pdf-frame"
              />
            )}

            {isImage && (
              <img
                src={blobUrl}
                alt={activeDoc?.file_name}
                className="doc-image-preview"
              />
            )}

            {!isPdf && !isImage && (
              <div className="doc-unsupported">
                <p>Aperçu non disponible pour ce type de fichier ({activeDoc?.mime_type}).</p>
                <a href={blobUrl} download={activeDoc?.file_name} className="btn btn-primary mt-3">
                  Télécharger pour l'ouvrir
                </a>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
