import React, { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useSocket } from '../context/SocketContext.jsx';
import { SplitPane } from '../components/SplitPane.jsx';
import { DocumentViewer } from '../components/DocumentViewer.jsx';
import { ChecklistItem } from '../components/ChecklistItem.jsx';
import { RiskBadge } from '../components/RiskBadge.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { Modal } from '../components/Modal.jsx';
import { Skeleton } from '../components/Skeleton.jsx';
import { RequestCommentsPanel } from '../components/RequestCommentsPanel.jsx';
import { getAccessToken } from '../services/api.js';

export function AgentReviewPage() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [conflictError, setConflictError] = useState(null);
  const [actionLoading, setActionLoading] = useState(false);

  // Modal commentaire (Rejet / Missing info)
  const [modalAction, setModalAction] = useState(null); // 'REJECT' | 'REQUEST_INFO' | 'APPROVE_L1'
  const [modalComment, setModalComment] = useState('');
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState(false);

  const { subscribe } = useSocket();

  const fetchRequest = useCallback(async () => {
    setLoading(true);
    setError(null);
    setConflictError(null);
    try {
      const token = getAccessToken() || localStorage.getItem('token');
      const res = await fetch(`/api/v1/agent/requests/${id}`, {
        credentials: 'include',
        headers: {
          Authorization: token ? `Bearer ${token}` : '',
        },
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error?.message || 'Impossible de charger le dossier.');
      }

      const resData = await res.json();
      setData(resData);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchRequest();
  }, [fetchRequest]);

  // Écoute des événements temps réel (Pillar A)
  useEffect(() => {
    const unsubscribe = subscribe(
      ['request:updated', 'comment:new', 'document:analyzed', 'request:status_changed'],
      (payload) => {
        if (!payload?.requestId || String(payload.requestId) === String(id)) {
          fetchRequest();
        }
      }
    );

    const handleTabRefresh = () => fetchRequest();
    window.addEventListener('taima:tab_focus_refresh', handleTabRefresh);
    window.addEventListener('taima:fallback_refresh', handleTabRefresh);

    return () => {
      unsubscribe();
      window.removeEventListener('taima:tab_focus_refresh', handleTabRefresh);
      window.removeEventListener('taima:fallback_refresh', handleTabRefresh);
    };
  }, [subscribe, id, fetchRequest]);

  const handleCopyIban = (iban) => {
    if (!iban) return;
    navigator.clipboard.writeText(iban);
    setCopyFeedback(true);
    setTimeout(() => setCopyFeedback(false), 2000);
  };

  // Action : Prendre en charge
  const handleTake = async () => {
    setActionLoading(true);
    setConflictError(null);
    try {
      const res = await fetch(`/api/v1/agent/requests/${id}/take`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: localStorage.getItem('token') ? `Bearer ${localStorage.getItem('token')}` : '',
        },
        credentials: 'include',
        body: JSON.stringify({ version: data?.request?.version }),
      });

      if (res.status === 409) {
        const err = await res.json();
        setConflictError(err.error?.message || 'Conflit de version détecté.');
        return;
      }

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error?.message || 'Échec de la prise en charge.');
      }

      await fetchRequest();
    } catch (err) {
      alert(err.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Soumission action avec commentaire
  const handleDecisionSubmit = async () => {
    if (!modalAction) return;

    if (['REJECT', 'REQUEST_INFO'].includes(modalAction) && modalComment.trim().length < 10) {
      alert('Le commentaire doit comporter au moins 10 caractères.');
      return;
    }

    setActionLoading(true);
    setConflictError(null);
    try {
      const res = await fetch(`/api/v1/agent/requests/${id}/status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: localStorage.getItem('token') ? `Bearer ${localStorage.getItem('token')}` : '',
        },
        credentials: 'include',
        body: JSON.stringify({
          action: modalAction,
          comment: modalComment.trim() || undefined,
          version: data?.request?.version,
        }),
      });

      if (res.status === 409) {
        const err = await res.json();
        setConflictError(err.error?.message || 'Ce dossier a été modifié entre-temps.');
        setModalAction(null);
        return;
      }

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error?.message || 'Échec du changement de statut.');
      }

      setModalAction(null);
      setModalComment('');
      await fetchRequest();
    } catch (err) {
      alert(err.message);
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="p-5">
        <Skeleton count={1} height={60} className="mb-4" />
        <Skeleton count={8} height={40} className="mb-2" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="card text-center p-5 my-5">
        <p className="text-danger font-semibold mb-3">{error || 'Dossier introuvable.'}</p>
        <button type="button" className="btn btn-outline" onClick={() => navigate('/agent')}>
          ← Retour à la file d'attente
        </button>
      </div>
    );
  }

  const { request, profile, documents, checklist, risk, duplicates, reviews } = data;
  const isPending = request.status === 'PENDING' && request.currentStep === 4;
  const isUnderReviewAgent = request.status === 'UNDER_REVIEW' && request.currentStep === 5;
  const isAwaitingManager = request.status === 'UNDER_REVIEW' && request.currentStep === 6;
  const isClosed = ['APPROVED', 'REJECTED'].includes(request.status);

  // Panneau gauche (Données, Contrôles, Risque, Doublons)
  const leftContent = (
    <div className="agent-review-left-pane">
      {/* Bandeau de Conflit Optimiste (409) */}
      {conflictError && (
        <div className="alert-banner alert-warning mb-4" role="alert">
          <div>
            <strong>Attention : Conflit de modification</strong>
            <p className="text-sm">{conflictError}</p>
          </div>
          <button type="button" className="btn btn-sm btn-outline" onClick={fetchRequest}>
            Recharger le dossier
          </button>
        </div>
      )}

      {/* Bandeau étape 6 : Validation Manager */}
      {isAwaitingManager && (
        <div className="alert-banner alert-info mb-4" role="alert">
          <span className="text-xl mr-2">⏳</span>
          <div>
            <strong>En attente de l'approbation du Manager</strong>
            <p className="text-sm">
              La vérification de niveau 1 a été effectuée avec succès. Le dossier est transmis pour décision finale.
            </p>
          </div>
        </div>
      )}

      {/* Cartouche synthétique Société & Risque */}
      <div className="review-card mb-4">
        <div className="review-card-header">
          <div>
            <h2 className="text-xl font-bold text-primary-700">
              {profile?.company_name || 'Raison sociale non renseignée'}
            </h2>
            <div className="mt-1 flex items-center gap-2">
              <span className="scope-badge">{request.projectCode}</span>
              <StatusBadge status={request.status} />
              <span className="text-xs text-muted">Étape {request.currentStep}/7</span>
            </div>
          </div>
          <div className="text-right">
            <span className="text-xs text-muted block mb-1">Évaluation du risque</span>
            <RiskBadge level={risk?.level} score={risk?.scorePercent} showScore />
            <span className="text-xs text-muted block mt-1">Calculé par règles</span>
          </div>
        </div>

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

        {/* Facteurs de risque identifiés */}
        {risk?.factors && risk.factors.length > 0 && (
          <div className="risk-factors-box mt-3">
            <span className="text-xs font-semibold text-danger">Facteurs d'alerte détectés :</span>
            <ul className="risk-factors-list mt-1">
              {risk.factors.map((f, i) => (
                <li key={i} className="text-xs text-danger">
                  <strong>{f.label}</strong> : {f.detail}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Alertes de doublons côte à côte */}
      {duplicates && duplicates.length > 0 && (
        <div className="review-card alert-card-warning mb-4">
          <div className="flex items-center gap-2 mb-2">
            <span className="text-warning text-lg">⚠️</span>
            <h3 className="font-semibold text-warning">Alerte Doublons Détectés ({duplicates.length})</h3>
          </div>
          <div className="duplicate-comparison-grid">
            {duplicates.map((dup, idx) => (
              <div key={idx} className="duplicate-item-box">
                <div className="font-semibold text-xs text-primary-700 mb-1">
                  Type : {dup.type} ({dup.field})
                </div>
                <div className="text-sm text-muted mb-1">{dup.message}</div>
                <div className="text-xs font-mono bg-white p-2 rounded border">
                  Valeur en doublon : <strong>{dup.matchValue}</strong>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Checklist automatique de conformité */}
      <div className="review-card mb-4">
        <h3 className="section-title mb-3">Checklist de vérification automatique & OCR</h3>
        <div className="checklist-group">
          {(checklist || []).map((item) => (
            <div key={item.id} className="mb-2">
              <ChecklistItem
                label={item.label}
                status={item.status}
                message={item.message}
              />
              {(item.formValue || item.extractedValue) && (
                <div className="ml-8 mt-1 p-2 bg-slate-50 border border-slate-200 rounded text-xs flex flex-wrap gap-4 font-mono text-slate-700">
                  {item.formValue && (
                    <div>
                      <span className="text-slate-400 font-sans">Valeur formulaire : </span>
                      <strong>{item.formValue}</strong>
                    </div>
                  )}
                  {item.extractedValue && (
                    <div>
                      <span className="text-slate-400 font-sans">Valeur extraite (pièce) : </span>
                      <strong className="text-primary-700">{item.extractedValue}</strong>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Coordonnées bancaires avec IBAN complet & Copier */}
      <div className="review-card mb-4">
        <h3 className="section-title mb-3">Coordonnées Bancaires</h3>
        <div className="data-grid-2">
          <div>
            <label className="data-label">Titulaire du compte</label>
            <div className="data-value font-semibold">{profile?.account_holder || '—'}</div>
          </div>
          <div>
            <label className="data-label">Établissement bancaire</label>
            <div className="data-value">{profile?.bank_name || '—'}</div>
          </div>
          <div className="col-span-2">
            <label className="data-label">IBAN complet</label>
            <div className="iban-copy-row">
              <span className="iban-full-value font-mono">{profile?.iban || '—'}</span>
              {profile?.iban && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-primary"
                  onClick={() => handleCopyIban(profile.iban)}
                  title="Copier l'IBAN"
                >
                  {copyFeedback ? '✓ Copié !' : 'Copier'}
                </button>
              )}
            </div>
          </div>
          <div>
            <label className="data-label">Code SWIFT / BIC</label>
            <div className="data-value font-mono">{profile?.swift_bic || '—'}</div>
          </div>
        </div>
      </div>

      {/* Informations Société & Contact */}
      <div className="review-card mb-4">
        <h3 className="section-title mb-3">Informations de l'entreprise</h3>
        <div className="data-grid-2">
          <div>
            <label className="data-label">Forme juridique</label>
            <div className="data-value">{profile?.legal_form || '—'}</div>
          </div>
          <div>
            <label className="data-label">N° TVA intracommunautaire</label>
            <div className="data-value font-mono">{profile?.vat_number || '—'}</div>
          </div>
          <div>
            <label className="data-label">N° Immatriculation / SIRET</label>
            <div className="data-value font-mono">{profile?.registration_number || '—'}</div>
          </div>
          <div>
            <label className="data-label">Pays de domiciliation</label>
            <div className="data-value">{profile?.country || '—'}</div>
          </div>
          <div className="col-span-2">
            <label className="data-label">Adresse du siège</label>
            <div className="data-value">
              {profile?.address_line} {profile?.postal_code} {profile?.city}
            </div>
          </div>
        </div>
      </div>

      {/* Contact référent */}
      <div className="review-card mb-5">
        <h3 className="section-title mb-3">Contact Fournisseur</h3>
        <div className="data-grid-2">
          <div>
            <label className="data-label">Nom et prénom</label>
            <div className="data-value font-semibold">
              {profile?.contact_first_name} {profile?.contact_last_name}
            </div>
          </div>
          <div>
            <label className="data-label">Fonction</label>
            <div className="data-value">{profile?.contact_job_title || '—'}</div>
          </div>
          <div>
            <label className="data-label">Email professionnel</label>
            <div className="data-value font-mono">{profile?.contact_email || '—'}</div>
          </div>
          <div>
            <label className="data-label">Téléphone direct</label>
            <div className="data-value font-mono">{profile?.contact_phone || '—'}</div>
          </div>
        </div>
      </div>

      {/* Panneau d'échanges & notes internes (Pillar C) */}
      <div className="mb-4">
        <RequestCommentsPanel
          requestId={id}
          userRole="agent"
          defaultOpen={true}
          title="Échanges & Notes internes Master Data"
        />
      </div>
    </div>
  );

  // Panneau droit (Visionneuse PDF & Images)
  const rightContent = (
    <div className="agent-review-right-pane">
      <DocumentViewer
        documents={documents || []}
        requestId={id}
        apiBase="/api/v1/agent"
      />
    </div>
  );

  return (
    <div className="agent-review-view">
      {/* Navigation retour & Bouton Historique */}
      <div className="review-top-bar">
        <button
          type="button"
          className="btn-back-link"
          onClick={() => navigate('/agent')}
        >
          ← Retour à la file d'attente
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn btn-sm btn-outline"
            onClick={() => setIsHistoryOpen(true)}
          >
            📋 Historique du dossier ({reviews?.length || 0})
          </button>
        </div>
      </div>

      {/* Vue en deux volets redimensionnables */}
      <SplitPane left={leftContent} right={rightContent} defaultLeftWidth={52} />

      {/* Barre d'actions fixe en bas (M4-03) */}
      <div className="sticky-action-bar">
        <div className="action-bar-container">
          <div className="action-bar-info">
            <span className="font-semibold text-sm">Action requise :</span>
            <span className="text-xs text-muted ml-2">
              {isPending
                ? 'Dossier soumis par le fournisseur, à prendre en charge pour examen.'
                : isUnderReviewAgent
                ? 'Dossier sous votre responsabilité. Vérifiez les pièces avant validation niveau 1.'
                : isAwaitingManager
                ? 'Dossier validé niveau 1, en attente de l\'approbation finale du Manager.'
                : isClosed
                ? 'Dossier clôturé.'
                : 'Dossier en attente.'}
            </span>
          </div>

          <div className="action-bar-buttons">
            {/* 1. Prendre en charge */}
            {isPending && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleTake}
                disabled={actionLoading}
              >
                Prendre en charge
              </button>
            )}

            {/* 2. Valider (niveau 1) (§2) */}
            <button
              type="button"
              className="btn btn-success"
              onClick={() => {
                setModalAction('APPROVE_L1');
                setModalComment('Vérification niveau 1 effectuée, pièces et banque conformes.');
              }}
              disabled={!isUnderReviewAgent || actionLoading}
              title={
                !isUnderReviewAgent
                  ? 'La validation niveau 1 n\'est possible qu\'en cours d\'examen Agent.'
                  : 'Valider et transmettre au Manager'
              }
            >
              ✓ Valider (niveau 1)
            </button>

            {/* 3. Missing Information */}
            <button
              type="button"
              className="btn btn-warning"
              onClick={() => {
                setModalAction('REQUEST_INFO');
                setModalComment('');
              }}
              disabled={!isUnderReviewAgent || actionLoading}
              title={
                !isUnderReviewAgent
                  ? 'La demande de complément nécessite que le dossier soit en cours d\'examen.'
                  : 'Demander un complément au Fournisseur'
              }
            >
              Demander un complément
            </button>

            {/* 4. Rejeter */}
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                setModalAction('REJECT');
                setModalComment('');
              }}
              disabled={!isUnderReviewAgent || actionLoading}
              title={
                !isUnderReviewAgent
                  ? 'Le refus n\'est possible que sur un dossier pris en charge.'
                  : 'Refuser le dossier'
              }
            >
              ✕ Rejeter
            </button>
          </div>
        </div>
      </div>

      {/* Modal de décision avec commentaire obligatoire */}
      {modalAction && (
        <Modal
          isOpen={!!modalAction}
          title={
            modalAction === 'APPROVE_L1'
              ? 'Valider le dossier (niveau 1)'
              : modalAction === 'REQUEST_INFO'
              ? 'Demande de complément d\'information'
              : 'Refus du dossier fournisseur'
          }
          onClose={() => setModalAction(null)}
        >
          <div className="modal-decision-content">
            <p className="text-sm text-muted mb-3">
              {modalAction === 'APPROVE_L1'
                ? 'Cette action atteste de la conformité des pièces au premier niveau et transmet le dossier au Manager pour validation finale.'
                : modalAction === 'REQUEST_INFO'
                ? 'Le dossier sera retourné au Fournisseur. Le commentaire ci-dessous lui sera affiché sur son portail pour qu\'il corrige ses informations.'
                : 'Attention : le refus est définitif et clôture le dossier.'}
            </p>

            <div className="form-group">
              <label htmlFor="action-comment" className="form-label font-semibold">
                Commentaire {modalAction !== 'APPROVE_L1' ? '(obligatoire, 10 caractères min.)' : '(facultatif)'}
              </label>
              <textarea
                id="action-comment"
                className="form-textarea"
                rows={4}
                placeholder="Renseignez le motif ou les instructions pour le fournisseur..."
                value={modalComment}
                onChange={(e) => setModalComment(e.target.value)}
              />
              <div className="flex justify-between text-xs text-muted mt-1">
                <span>{modalComment.length} caractère{modalComment.length > 1 ? 's' : ''}</span>
                {modalAction !== 'APPROVE_L1' && modalComment.length < 10 && (
                  <span className="text-danger font-semibold">Minimum 10 caractères requis</span>
                )}
              </div>
            </div>

            <div className="modal-actions mt-4 flex justify-end gap-2">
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
                className={`btn ${modalAction === 'APPROVE_L1' ? 'btn-success' : modalAction === 'REQUEST_INFO' ? 'btn-warning' : 'btn-danger'}`}
                onClick={handleDecisionSubmit}
                disabled={actionLoading || (modalAction !== 'APPROVE_L1' && modalComment.trim().length < 10)}
              >
                {actionLoading ? 'Traitement en cours...' : 'Confirmer la décision'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal Historique du dossier */}
      {isHistoryOpen && (
        <Modal
          isOpen={isHistoryOpen}
          title="Historique et chronologie du dossier"
          onClose={() => setIsHistoryOpen(false)}
        >
          <div className="history-timeline-modal">
            {(!reviews || reviews.length === 0) ? (
              <p className="text-muted text-center py-4">Aucun événement enregistré.</p>
            ) : (
              <div className="timeline-list">
                {reviews.map((rev) => (
                  <div key={rev.id} className="timeline-item pb-3 mb-3 border-b">
                    <div className="flex justify-between text-xs text-muted mb-1">
                      <span className="font-semibold text-primary-700">{rev.reviewer_name} ({rev.role})</span>
                      <span>{new Date(rev.created_at).toLocaleString()}</span>
                    </div>
                    <div className="font-semibold text-sm">Décision : {rev.decision}</div>
                    {rev.comment && (
                      <p className="text-xs bg-muted-light p-2 rounded mt-1">{rev.comment}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
