import React, { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useSocket } from '../context/SocketContext.jsx';
import { DocumentViewer } from '../components/DocumentViewer.jsx';
import { ChecklistItem } from '../components/ChecklistItem.jsx';
import { RiskBadge } from '../components/RiskBadge.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { DiffView } from '../components/DiffView.jsx';
import { Modal } from '../components/Modal.jsx';
import { ConfirmUndoToast } from '../components/ConfirmUndoToast.jsx';
import { Skeleton } from '../components/Skeleton.jsx';
import { RequestCommentsPanel } from '../components/RequestCommentsPanel.jsx';
import { getAccessToken } from '../services/api.js';

export function ManagerDecisionPage() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [data, setData] = useState(null);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [conflictError, setConflictError] = useState(null);
  const [actionLoading, setActionLoading] = useState(false);

  // Validation 1-click avec temporisation d'annulation 5s (§5.3)
  const [showUndoToast, setShowUndoToast] = useState(false);

  // Modal Motif obligatoire (Rejet / Renvoi)
  const [modalAction, setModalAction] = useState(null); // 'REJECT' | 'RETURN'
  const [modalComment, setModalComment] = useState('');

  const { subscribe } = useSocket();

  const fetchRequestDetails = useCallback(async () => {
    setLoading(true);
    setError(null);
    setConflictError(null);
    try {
      const token = getAccessToken() || localStorage.getItem('token');
      const authHeader = token ? `Bearer ${token}` : '';

      const res = await fetch(`/api/v1/manager/requests/${id}`, {
        credentials: 'include',
        headers: {
          Authorization: authHeader,
        },
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error?.message || 'Impossible de charger la fiche de décision.');
      }

      const resData = await res.json();
      setData(resData);

      // Récupérer la piste d'audit pour diff view
      const auditRes = await fetch(`/api/v1/manager/requests/${id}/audit`, {
        credentials: 'include',
        headers: {
          Authorization: authHeader,
        },
      });
      if (auditRes.ok) {
        const auditData = await auditRes.json();
        setAuditLogs(auditData.logs || []);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchRequestDetails();
  }, [fetchRequestDetails]);

  // Écoute des événements temps réel (Pillar A)
  useEffect(() => {
    const unsubscribe = subscribe(
      ['request:updated', 'comment:new', 'request:approved', 'request:rejected'],
      (payload) => {
        if (!payload?.requestId || String(payload.requestId) === String(id)) {
          fetchRequestDetails();
        }
      }
    );

    const handleTabRefresh = () => fetchRequestDetails();
    window.addEventListener('taima:tab_focus_refresh', handleTabRefresh);
    window.addEventListener('taima:fallback_refresh', handleTabRefresh);

    return () => {
      unsubscribe();
      window.removeEventListener('taima:tab_focus_refresh', handleTabRefresh);
      window.removeEventListener('taima:fallback_refresh', handleTabRefresh);
    };
  }, [subscribe, id, fetchRequestDetails]);

  // Validation finale (exécution effective)
  const handleApproveFinal = async () => {
    setShowUndoToast(false);
    setActionLoading(true);
    setConflictError(null);
    try {
      const res = await fetch(`/api/v1/manager/requests/${id}/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: localStorage.getItem('token') ? `Bearer ${localStorage.getItem('token')}` : '',
        },
        credentials: 'include',
        body: JSON.stringify({
          version: data?.request?.version,
          comment: 'Approbation finale validée par le Manager.',
        }),
      });

      if (res.status === 409) {
        const err = await res.json();
        setConflictError(err.error?.message || 'Conflit de version détecté.');
        return;
      }

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error?.message || 'Échec de l\'approbation.');
      }

      await fetchRequestDetails();
    } catch (err) {
      alert(err.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Rejet ou Renvoi avec motif
  const handleDecisionWithComment = async () => {
    if (!modalAction) return;

    if (modalComment.trim().length < 10) {
      alert('Le motif doit comporter au moins 10 caractères.');
      return;
    }

    setActionLoading(true);
    setConflictError(null);
    try {
      const endpoint = modalAction === 'REJECT' ? 'reject' : 'return';
      const res = await fetch(`/api/v1/manager/requests/${id}/${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: localStorage.getItem('token') ? `Bearer ${localStorage.getItem('token')}` : '',
        },
        credentials: 'include',
        body: JSON.stringify({
          comment: modalComment.trim(),
          version: data?.request?.version,
        }),
      });

      if (res.status === 409) {
        const err = await res.json();
        setConflictError(err.error?.message || 'Conflit de version détecté.');
        setModalAction(null);
        return;
      }

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error?.message || 'Échec de l\'action.');
      }

      setModalAction(null);
      setModalComment('');
      await fetchRequestDetails();
    } catch (err) {
      alert(err.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Relance export ERP
  const handleErpRetry = async () => {
    setActionLoading(true);
    try {
      const res = await fetch(`/api/v1/manager/requests/${id}/erp-retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: localStorage.getItem('token') ? `Bearer ${localStorage.getItem('token')}` : '',
        },
        credentials: 'include',
        body: JSON.stringify({ version: data?.request?.version }),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error?.message || 'Échec de la relance ERP.');
      }

      await fetchRequestDetails();
    } catch (err) {
      alert(err.message);
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="p-6">
        <Skeleton height={50} className="mb-4" />
        <Skeleton count={6} height={40} className="mb-2" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="card text-center p-6 my-6">
        <p className="text-danger font-semibold mb-3">{error || 'Fiche introuvable.'}</p>
        <button type="button" className="btn btn-outline" onClick={() => navigate('/manager')}>
          ← Retour au tableau de bord
        </button>
      </div>
    );
  }

  const { request, profile, documents, checklist, risk } = data;
  const isPendingManager = request.currentStep === 6;
  const isApproved = request.status === 'APPROVED';
  const isRejected = request.status === 'REJECTED';
  const isErpFailed = request.sapSyncStatus === 'FAILED';

  // Construction des différences (diffs) pour la vue d'audit
  const diffs = [];
  if (checklist?.some((c) => c.id === 'iban_change_check' && c.status === 'ERROR')) {
    diffs.push({
      field: 'IBAN (Alerte Modification Référentiel)',
      oldValue: 'IBAN Référentiel Antérieur',
      newValue: profile?.iban,
      isCritical: true,
    });
  }

  return (
    <div className="manager-decision-page">
      {/* Toast d'annulation 5s (§5.3) */}
      {showUndoToast && (
        <ConfirmUndoToast
          message={`Validation finale pour '${profile?.company_name}'`}
          durationSeconds={5}
          onConfirm={handleApproveFinal}
          onCancel={() => setShowUndoToast(false)}
        />
      )}

      {/* Barre supérieure navigation */}
      <div className="flex justify-between items-center mb-4">
        <button
          type="button"
          className="btn-back-link"
          onClick={() => navigate('/manager')}
        >
          ← Retour au tableau de bord Manager
        </button>
        <span className="text-xs text-muted font-mono">Dossier ID: {request.id}</span>
      </div>

      {/* Bannière de Conflit Optimiste (409) */}
      {conflictError && (
        <div className="alert-banner alert-warning mb-4" role="alert">
          <div>
            <strong>Conflit de modification</strong>
            <p className="text-sm">{conflictError}</p>
          </div>
          <button type="button" className="btn btn-sm btn-outline" onClick={fetchRequestDetails}>
            Recharger
          </button>
        </div>
      )}

      {/* En-tête 360° du dossier */}
      <div className="decision-header-card mb-6">
        <div className="flex flex-wrap justify-between items-start gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="scope-badge font-semibold">{request.projectCode}</span>
              <StatusBadge status={request.status} />
              <span className="text-xs text-muted">Étape {request.currentStep}/7</span>
            </div>
            <h1 className="text-2xl font-bold text-primary-700">
              {profile?.company_name || 'Raison sociale non renseignée'}
            </h1>
            <p className="text-sm text-muted mt-1">
              Validé au niveau 1 par <strong>{request.agentName || 'Agent Master Data'}</strong> le{' '}
              {request.agentVerifiedAt ? new Date(request.agentVerifiedAt).toLocaleString() : '—'}
            </p>

            {/* Demandeur ayant invité le fournisseur (Pillar B) */}
            {(data.invitedBy || data.requester) && (
              <div className="mt-3 p-3 bg-sky-50 border border-sky-200 rounded-lg flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-base">✉️</span>
                  <div>
                    <span className="text-xs text-sky-800 uppercase font-semibold">Fournisseur invité par :</span>
                    <div className="text-sm font-bold text-slate-800">
                      {(data.invitedBy || data.requester).fullName}
                    </div>
                    <div className="text-xs font-mono text-slate-500">
                      {(data.invitedBy || data.requester).email}
                    </div>
                  </div>
                </div>
                <span className="badge badge-info text-xs">Demandeur TUI</span>
              </div>
            )}
          </div>

          <div className="flex flex-col items-end gap-2">
            <RiskBadge level={risk?.level} score={risk?.scorePercent} showScore />

            {/* Statut ERP SAP */}
            <div className="erp-status-box">
              <span className="text-xs text-muted">Synchronisation ERP :</span>
              <span className={`erp-sync-pill erp-sync-${request.sapSyncStatus?.toLowerCase()}`}>
                {request.sapSyncStatus === 'SYNCED'
                  ? `✓ SYNCED (${request.sapReference || 'SAP-REF'})`
                  : request.sapSyncStatus === 'FAILED'
                  ? '⚠️ FAILED'
                  : 'NOT_SENT'}
              </span>
              <span className="text-xs text-muted block text-right">(Export simulé)</span>
            </div>
          </div>
        </div>

        {/* Alerte si échec ERP avec bouton Réessayer (§5.3) */}
        {isErpFailed && (
          <div className="alert-banner alert-danger mt-4 flex justify-between items-center">
            <div>
              <strong>Échec de la synchronisation ERP</strong>
              <p className="text-xs">{request.sapLastError || 'Erreur technique lors du transfert vers SAP.'}</p>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={handleErpRetry}
              disabled={actionLoading}
            >
              🔄 Réessayer l'export ERP
            </button>
          </div>
        )}
      </div>

      {/* Grille principale : Profil 360° & Visionneuse */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
        {/* Colonne gauche : Données, Checklist, Piste d'audit */}
        <div className="space-y-6">
          {/* Piste d'audit & DiffView (§9) */}
          <div className="review-card">
            <h2 className="section-title mb-3">Piste d'audit & Contrôle des modifications</h2>
            <DiffView diffs={diffs} />
            {auditLogs && auditLogs.length > 0 && (
              <div className="mt-4 pt-3 border-t">
                <h3 className="text-xs font-bold text-muted uppercase mb-2">Historique d'audit ({auditLogs.length})</h3>
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {auditLogs.slice(0, 5).map((log) => (
                    <div key={log.id} className="text-xs bg-muted-light p-2 rounded flex justify-between items-center">
                      <span><strong>{log.action}</strong> par {log.user_email || 'Système'}</span>
                      <span className="text-muted font-mono">{new Date(log.created_at).toLocaleString()}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Avis & Checklist de l'Agent */}
          <div className="review-card">
            <h2 className="section-title mb-3">Avis de l'Agent & Checklist</h2>
            {request.decisionComment && (
              <div className="agent-opinion-quote mb-4">
                <span className="font-semibold text-xs text-primary-700">Commentaire de l'Agent :</span>
                <p className="text-sm italic mt-1">« {request.decisionComment} »</p>
              </div>
            )}
            <div className="checklist-group">
              {(checklist || []).map((item) => (
                <ChecklistItem
                  key={item.id}
                  label={item.label}
                  status={item.status}
                  message={item.message}
                />
              ))}
            </div>
          </div>

          {/* Coordonnées bancaires */}
          <div className="review-card">
            <h2 className="section-title mb-3">Données Bancaires à Valider</h2>
            <div className="data-grid-2">
              <div className="col-span-2">
                <label className="data-label">IBAN complet</label>
                <div className="font-mono text-base font-bold bg-muted-light p-2 rounded border">
                  {profile?.iban || '—'}
                </div>
              </div>
              <div>
                <label className="data-label">Titulaire</label>
                <div className="data-value font-semibold">{profile?.account_holder || '—'}</div>
              </div>
              <div>
                <label className="data-label">SWIFT / BIC</label>
                <div className="data-value font-mono">{profile?.swift_bic || '—'}</div>
              </div>
            </div>
          </div>

          {/* Données société */}
          <div className="review-card">
            <h2 className="section-title mb-3">Informations Légales & Fiscales</h2>
            <div className="data-grid-2">
              <div>
                <label className="data-label">N° TVA intracommunautaire</label>
                <div className="data-value font-mono">{profile?.vat_number || '—'}</div>
              </div>
              <div>
                <label className="data-label">N° Immatriculation</label>
                <div className="data-value font-mono">{profile?.registration_number || '—'}</div>
              </div>
              <div className="col-span-2">
                <label className="data-label">Adresse légale</label>
                <div className="data-value">
                  {profile?.address_line}, {profile?.postal_code} {profile?.city} ({profile?.country})
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Colonne droite : Visionneuse de pièces justificatives */}
        <div>
          <div className="review-card h-full">
            <h2 className="section-title mb-3">Pièces Justificatives</h2>
            <DocumentViewer
              documents={documents || []}
              requestId={id}
              apiBase="/api/v1/manager"
            />
          </div>
        </div>
      </div>

      {/* Panneau d'échanges & notes internes (Pillar C) */}
      <div className="mb-8">
        <RequestCommentsPanel
          requestId={id}
          userRole="manager"
          defaultOpen={true}
          title="Échanges & Notes internes Master Data"
        />
      </div>

      {/* Barre d'action décisionnelle Manager (M9-01) */}
      <div className="manager-action-footer">
        <div className="flex flex-wrap justify-between items-center gap-4">
          <div>
            <span className="font-bold text-sm block">Décision Managériale Finale</span>
            <span className="text-xs text-muted">
              {isPendingManager
                ? 'L\'approbation finale créera l\'entité dans le référentiel Vendor et lancera l\'export ERP.'
                : isApproved
                ? 'Dossier approuvé définitivement.'
                : isRejected
                ? 'Dossier refusé.'
                : 'Dossier clos.'}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {/* 1. Renvoyer à l'Agent */}
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => {
                setModalAction('RETURN');
                setModalComment('');
              }}
              disabled={!isPendingManager || actionLoading}
              title="Renvoyer le dossier à l'Agent pour vérifications complémentaires"
            >
              ↩ Renvoyer à l'Agent
            </button>

            {/* 2. Rejeter */}
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                setModalAction('REJECT');
                setModalComment('');
              }}
              disabled={!isPendingManager || actionLoading}
            >
              ✕ Rejeter définitivement
            </button>

            {/* 3. Valider (M9-01 en 1 clic + 5s d'annulation) */}
            <button
              type="button"
              className="btn btn-success btn-lg font-bold"
              onClick={() => setShowUndoToast(true)}
              disabled={!isPendingManager || actionLoading}
            >
              ✓ Valider le dossier
            </button>
          </div>
        </div>
      </div>

      {/* Modal Motif obligatoire (Rejet ou Renvoi) */}
      {modalAction && (
        <Modal
          isOpen={!!modalAction}
          title={modalAction === 'REJECT' ? 'Rejet définitif du dossier' : 'Renvoyer à l\'Agent Master Data'}
          onClose={() => setModalAction(null)}
        >
          <div className="p-2">
            <p className="text-sm text-muted mb-3">
              {modalAction === 'REJECT'
                ? 'Veuillez indiquer le motif du refus. Cette mention sera archivée et transmise aux demandeurs.'
                : 'Veuillez spécifier la raison pour laquelle vous retournez ce dossier à l\'Agent.'}
            </p>

            <div className="form-group">
              <label htmlFor="manager-reason" className="form-label font-semibold">
                Motif obligatoire (au moins 10 caractères)
              </label>
              <textarea
                id="manager-reason"
                className="form-textarea"
                rows={4}
                placeholder="Renseignez le motif détaillé..."
                value={modalComment}
                onChange={(e) => setModalComment(e.target.value)}
              />
              <div className="flex justify-between text-xs text-muted mt-1">
                <span>{modalComment.length} caractères</span>
                {modalComment.trim().length < 10 && (
                  <span className="text-danger font-semibold">Au moins 10 caractères requis</span>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 mt-4">
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setModalAction(null)}
                disabled={actionLoading}
              >
                Annuler
              </button>
              <button
                type="button"
                className={`btn ${modalAction === 'REJECT' ? 'btn-danger' : 'btn-warning'}`}
                onClick={handleDecisionWithComment}
                disabled={actionLoading || modalComment.trim().length < 10}
              >
                {actionLoading ? 'Envoi...' : 'Confirmer'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
