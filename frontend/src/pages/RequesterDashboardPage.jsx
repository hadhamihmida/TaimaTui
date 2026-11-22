import React, { useState, useEffect, useCallback } from 'react';
import { apiRequest } from '../services/api.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useSocket } from '../context/SocketContext.jsx';
import { useTranslation } from '../i18n/LanguageContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { MiniStepper } from '../components/Stepper.jsx';
import { DataTable } from '../components/DataTable.jsx';
import { Input, Select } from '../components/Input.jsx';
import { Button } from '../components/Button.jsx';
import { Modal, ToastContainer } from '../components/Modal.jsx';
import { SkeletonCard } from '../components/Skeleton.jsx';
import { RequestCommentsPanel } from '../components/RequestCommentsPanel.jsx';

export function RequesterDashboardPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { subscribe } = useSocket();

  const [activeTab, setActiveTab] = useState('dossiers');
  const [loading, setLoading] = useState(true);
  const [dashboardData, setDashboardData] = useState(null);
  const [toasts, setToasts] = useState([]);

  // Dossiers
  const [requests, setRequests] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 10, total: 0, totalPages: 0 });
  const [filterProject, setFilterProject] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterInvitedBy, setFilterInvitedBy] = useState('all');
  const [colleagues, setColleagues] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingRequests, setLoadingRequests] = useState(false);

  // Détail dossier
  const [selectedDossier, setSelectedDossier] = useState(null);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Invitations
  const [invitations, setInvitations] = useState([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteProject, setInviteProject] = useState('');
  const [inviteCompany, setInviteCompany] = useState('');
  const [inviting, setInviting] = useState(false);
  const [generatedInvite, setGeneratedInvite] = useState(null);

  const showToast = (message, type = 'info') => {
    const id = Date.now();
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  };

  const loadDashboard = async () => {
    try {
      const data = await apiRequest('/requester/dashboard');
      setDashboardData(data);
      if (data?.requester?.projectScope?.length > 0 && !inviteProject) {
        setInviteProject(data.requester.projectScope[0]);
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const loadRequests = useCallback(async (page = 1) => {
    setLoadingRequests(true);
    try {
      const queryParams = new URLSearchParams({
        page: String(page),
        pageSize: '10',
      });
      if (filterProject) queryParams.set('projectId', filterProject);
      if (filterStatus) queryParams.set('status', filterStatus);
      if (filterInvitedBy && filterInvitedBy !== 'all') queryParams.set('invitedBy', filterInvitedBy);
      if (searchQuery) queryParams.set('q', searchQuery);

      const res = await apiRequest(`/requester/requests?${queryParams.toString()}`);
      setRequests(res.requests || []);
      setPagination(res.pagination || { page: 1, pageSize: 10, total: 0, totalPages: 0 });
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoadingRequests(false);
    }
  }, [filterProject, filterStatus, filterInvitedBy, searchQuery]);

  const loadInvitations = async () => {
    try {
      const res = await apiRequest('/invitations');
      setInvitations(res.invitations || []);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const loadColleagues = async () => {
    try {
      const res = await apiRequest('/requester/colleagues');
      setColleagues(res.colleagues || []);
    } catch (_err) {
      // Ignorer
    }
  };

  useEffect(() => {
    async function init() {
      await Promise.all([loadDashboard(), loadRequests(1), loadInvitations(), loadColleagues()]);
      setLoading(false);
    }
    init();
  }, [loadRequests]);

  // Écoute des notifications temps réel (Pillar A)
  useEffect(() => {
    const unsubscribe = subscribe(
      [
        'request:submitted',
        'request:status_changed',
        'request:approved',
        'request:rejected',
        'request:missing_info',
        'invitation:new',
        'invitation:accepted',
        'comment:new',
      ],
      () => {
        loadDashboard();
        loadRequests(pagination.page);
        loadInvitations();
      }
    );

    const handleTabRefresh = () => {
      loadDashboard();
      loadRequests(pagination.page);
      loadInvitations();
    };
    window.addEventListener('taima:tab_focus_refresh', handleTabRefresh);
    window.addEventListener('taima:fallback_refresh', handleTabRefresh);

    return () => {
      unsubscribe();
      window.removeEventListener('taima:tab_focus_refresh', handleTabRefresh);
      window.removeEventListener('taima:fallback_refresh', handleTabRefresh);
    };
  }, [subscribe, pagination.page, loadRequests]);

  const handleApplyFilters = (e) => {
    e.preventDefault();
    loadRequests(1);
  };

  const handleOpenDetail = async (requestId) => {
    setLoadingDetail(true);
    setDetailModalOpen(true);
    try {
      const data = await apiRequest(`/requester/requests/${requestId}`);
      setSelectedDossier(data);
    } catch (err) {
      showToast(err.message, 'error');
      setDetailModalOpen(false);
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleSendInvite = async (e) => {
    e.preventDefault();
    setInviting(true);
    setGeneratedInvite(null);

    try {
      const res = await apiRequest('/invitations', {
        method: 'POST',
        body: {
          email: inviteEmail,
          projectId: inviteProject,
          companyHint: inviteCompany,
        },
      });

      showToast('Invitation envoyée avec succès !', 'success');
      setGeneratedInvite(res.invitation);
      setInviteEmail('');
      setInviteCompany('');
      await loadInvitations();
      await loadDashboard();
    } catch (err) {
      showToast(err.message || 'Erreur lors de l\'envoi.', 'error');
    } finally {
      setInviting(false);
    }
  };

  const handleResendInvite = async (id) => {
    try {
      const res = await apiRequest(`/invitations/${id}/resend`, { method: 'POST' });
      showToast(res.message || 'Invitation renvoyée.', 'success');
      await loadInvitations();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleRevokeInvite = async (id) => {
    try {
      await apiRequest(`/invitations/${id}/revoke`, { method: 'POST' });
      showToast('Invitation révoquée.', 'info');
      await loadInvitations();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const copyToClipboard = (text) => {
    navigator.clipboard.writeText(text);
    showToast(t('requester.invite.copied', 'Lien copié dans le presse-papiers !'), 'success');
  };

  if (loading) {
    return (
      <div className="portal-container">
        <SkeletonCard />
        <SkeletonCard />
      </div>
    );
  }

  const byStatus = dashboardData?.byStatus || {};
  const byProject = dashboardData?.byProject || {};

  return (
    <div className="portal-container">
      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />

      {/* Titre & Résumé KPI */}
      <div className="portal-header-card">
        <div className="portal-title-row">
          <div>
            <h1 className="portal-main-title">{t('requester.title')}</h1>
            <p className="portal-sub-title">{t('requester.subtitle')}</p>
          </div>
        </div>

        {/* Grille des KPI */}
        <div className="kpi-grid">
          <div className="kpi-card">
            <span className="kpi-label">{t('requester.kpi.pending')}</span>
            <strong className="kpi-number text-info">{byStatus.PENDING || 0}</strong>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">{t('requester.kpi.underReview')}</span>
            <strong className="kpi-number text-info">{byStatus.UNDER_REVIEW || 0}</strong>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">{t('requester.kpi.missingInfo')}</span>
            <strong className="kpi-number text-warning">{byStatus.MISSING_INFORMATION || 0}</strong>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">{t('requester.kpi.approved')}</span>
            <strong className="kpi-number text-success">{byStatus.APPROVED || 0}</strong>
          </div>
          <div className="kpi-card">
            <span className="kpi-label">{t('requester.kpi.total')}</span>
            <strong className="kpi-number">{dashboardData?.totalRequests || 0}</strong>
          </div>
        </div>

        {/* Répartition par Projet */}
        {Object.keys(byProject).length > 0 && (
          <div className="project-stats-row">
            <span className="text-sm font-semibold text-muted">Répartition par projet :</span>
            {Object.entries(byProject).map(([code, p]) => (
              <span key={code} className="badge badge-info">
                {p.name} ({code}) : <strong>{p.count}</strong>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Navigation Onglets */}
      <div className="portal-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'dossiers'}
          className={`tab-btn ${activeTab === 'dossiers' ? 'active' : ''}`}
          onClick={() => setActiveTab('dossiers')}
        >
          📂 {t('requester.tabs.dossiers')} ({pagination.total})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'invite'}
          className={`tab-btn ${activeTab === 'invite' ? 'active' : ''}`}
          onClick={() => setActiveTab('invite')}
        >
          ✉️ {t('requester.tabs.invite')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'invitations'}
          className={`tab-btn ${activeTab === 'invitations' ? 'active' : ''}`}
          onClick={() => setActiveTab('invitations')}
        >
          📋 {t('requester.tabs.invitations')} ({invitations.length})
        </button>
      </div>

      {/* ======================================================== */}
      {/* ONGLET 1 : MES DOSSIERS */}
      {/* ======================================================== */}
      {activeTab === 'dossiers' && (
        <div className="tab-pane">
          {/* Filtres de recherche */}
          <form onSubmit={handleApplyFilters} className="filter-bar-card">
            <div className="filter-inputs-row">
              <Input
                placeholder={t('requester.filters.search')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="filter-search-input"
              />

              <Select
                value={filterProject}
                onChange={(e) => setFilterProject(e.target.value)}
                placeholder={t('requester.filters.allProjects')}
                options={Object.entries(byProject).map(([code, p]) => ({
                  value: code,
                  label: `${p.name} (${code})`,
                }))}
                className="filter-select"
              />

              <Select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                placeholder={t('requester.filters.allStatuses')}
                options={[
                  { value: 'DRAFT', label: 'Brouillon' },
                  { value: 'PENDING', label: 'En attente' },
                  { value: 'UNDER_REVIEW', label: 'En cours d\'examen' },
                  { value: 'MISSING_INFORMATION', label: 'Informations manquantes' },
                  { value: 'APPROVED', label: 'Validé' },
                  { value: 'REJECTED', label: 'Refusé' },
                ]}
                className="filter-select"
              />

              <Select
                value={filterInvitedBy}
                onChange={(e) => setFilterInvitedBy(e.target.value)}
                placeholder="Invité par : Tous"
                options={[
                  { value: 'all', label: 'Invité par : Tous les demandeurs' },
                  { value: 'me', label: 'Invité par : Mes dossiers (Moi)' },
                  ...colleagues.map((c) => ({
                    value: c.id,
                    label: `Invité par : ${c.full_name}`,
                  })),
                ]}
                className="filter-select"
              />

              <Button type="submit" variant="secondary" loading={loadingRequests}>
                Filtrer
              </Button>
            </div>
          </form>

          {/* Tableau paginé des dossiers */}
          <DataTable
            loading={loadingRequests}
            data={requests}
            columns={[
              {
                key: 'id',
                header: t('requester.table.dossierId'),
                render: (row) => <span className="font-mono text-sm">{row.id.slice(-8)}</span>,
              },
              {
                key: 'vendor',
                header: t('requester.table.vendor'),
                render: (row) => (
                  <div>
                    <strong>{row.vendor.companyName}</strong>
                    <div className="text-sm text-muted">{row.vendor.fullName} ({row.vendor.email})</div>
                  </div>
                ),
              },
              {
                key: 'invitedBy',
                header: 'Invité par',
                render: (row) => {
                  if (!row.invitedBy) return <span className="text-muted">—</span>;
                  const isMe = row.invitedBy.id === user?.id;
                  return isMe ? (
                    <span className="badge badge-primary font-semibold">Moi</span>
                  ) : (
                    <div>
                      <span className="text-sm font-medium text-slate-700">{row.invitedBy.fullName}</span>
                      <div className="text-xs text-muted font-mono">{row.invitedBy.email}</div>
                    </div>
                  );
                },
              },
              {
                key: 'project',
                header: t('requester.table.project'),
                render: (row) => <span className="badge badge-info">{row.projectCode}</span>,
              },
              {
                key: 'status',
                header: t('requester.table.status'),
                render: (row) => <StatusBadge status={row.status} />,
              },
              {
                key: 'currentStep',
                header: t('requester.table.step'),
                render: (row) => <MiniStepper currentStep={row.currentStep} />,
              },
              {
                key: 'updatedAt',
                header: t('requester.table.lastUpdate'),
                render: (row) => (
                  <span className="text-sm text-muted">
                    {new Date(row.updatedAt || row.createdAt).toLocaleDateString()}
                  </span>
                ),
              },
              {
                key: 'actions',
                header: t('requester.table.actions'),
                render: (row) => (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => handleOpenDetail(row.id)}
                  >
                    🔍 {t('requester.table.view')}
                  </Button>
                ),
              },
            ]}
          />

          {/* Pagination */}
          {pagination.totalPages > 1 && (
            <div className="pagination-bar">
              <Button
                variant="outline"
                size="sm"
                disabled={pagination.page <= 1}
                onClick={() => loadRequests(pagination.page - 1)}
              >
                Précédent
              </Button>
              <span className="pagination-info">
                Page {pagination.page} sur {pagination.totalPages} ({pagination.total} dossiers)
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => loadRequests(pagination.page + 1)}
              >
                Suivant
              </Button>
            </div>
          )}
        </div>
      )}

      {/* ======================================================== */}
      {/* ONGLET 2 : INVITER UN FOURNISSEUR */}
      {/* ======================================================== */}
      {activeTab === 'invite' && (
        <div className="tab-pane max-w-xl">
          <div className="section-intro">
            <h2>{t('requester.invite.title')}</h2>
            <p>Le fournisseur recevra un e-mail avec un lien unique valable 7 jours pour initialiser son dossier.</p>
          </div>

          <form onSubmit={handleSendInvite} className="card p-6">
            <Input
              id="invite-email"
              type="email"
              label={t('requester.invite.email')}
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="fournisseur@societe.com"
              required
              dir="ltr"
            />

            <Select
              id="invite-project"
              label={t('requester.invite.project')}
              value={inviteProject}
              onChange={(e) => setInviteProject(e.target.value)}
              options={Object.entries(byProject).map(([code, p]) => ({
                value: code,
                label: `${p.name} (${code})`,
              }))}
              required
            />

            <Input
              id="invite-company"
              label={t('requester.invite.companyHint')}
              value={inviteCompany}
              onChange={(e) => setInviteCompany(e.target.value)}
              placeholder="Ex: Fournisseur Méditerranée SARL"
            />

            <Button type="submit" variant="primary" loading={inviting} className="w-full mt-3">
              ✉️ {t('requester.invite.button')}
            </Button>
          </form>

          {/* Aperçu du lien généré */}
          {generatedInvite && (
            <div className="alert-card alert-success-card mt-4">
              <h4>{t('requester.invite.previewTitle')}</h4>
              <p className="text-sm mb-2">Vous pouvez copier ce lien pour le transmettre directement au fournisseur :</p>
              <div className="invite-link-copy-box">
                <input
                  type="text"
                  readOnly
                  value={generatedInvite.acceptUrl}
                  className="font-mono text-sm"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => copyToClipboard(generatedInvite.acceptUrl)}
                >
                  📋 {t('requester.invite.copyLink')}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ======================================================== */}
      {/* ONGLET 3 : MES INVITATIONS */}
      {/* ======================================================== */}
      {activeTab === 'invitations' && (
        <div className="tab-pane">
          <DataTable
            data={invitations}
            columns={[
              {
                key: 'email',
                header: t('requester.invitationsTable.email'),
                render: (row) => (
                  <div>
                    <strong>{row.companyHint || '—'}</strong>
                    <div className="text-sm text-muted">{row.email}</div>
                  </div>
                ),
              },
              {
                key: 'project',
                header: t('requester.invitationsTable.project'),
                render: (row) => <span className="badge badge-info">{row.projectCode}</span>,
              },
              {
                key: 'status',
                header: t('requester.invitationsTable.status'),
                render: (row) => <StatusBadge status={row.status} />,
              },
              {
                key: 'expiresAt',
                header: t('requester.invitationsTable.expiresAt'),
                render: (row) => (
                  <span className="text-sm">
                    {new Date(row.expiresAt).toLocaleDateString()}
                  </span>
                ),
              },
              {
                key: 'actions',
                header: 'Actions',
                render: (row) => (
                  <div className="flex gap-2">
                    {row.status === 'SENT' && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleResendInvite(row.id)}
                        >
                          🔄 {t('requester.invitationsTable.resend')}
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => handleRevokeInvite(row.id)}
                        >
                          🛑 {t('requester.invitationsTable.revoke')}
                        </Button>
                      </>
                    )}
                    {row.status === 'USED' && (
                      <span className="text-sm text-success font-semibold">✓ Compte créé</span>
                    )}
                  </div>
                ),
              },
            ]}
          />
        </div>
      )}

      {/* ======================================================== */}
      {/* MODAL : DÉTAIL EN LECTURE SEULE DU DOSSIER */}
      {/* ======================================================== */}
      <Modal
        isOpen={detailModalOpen}
        onClose={() => setDetailModalOpen(false)}
        title={`Dossier ${selectedDossier?.request?.id || ''}`}
        footer={
          <Button variant="outline" onClick={() => setDetailModalOpen(false)}>
            {t('common.close')}
          </Button>
        }
      >
        {loadingDetail || !selectedDossier ? (
          <SkeletonCard />
        ) : (
          <div className="dossier-detail-view">
            <div className="detail-status-banner">
              <div>
                <strong>Projet : {selectedDossier.request.projectName} ({selectedDossier.request.projectCode})</strong>
                <p className="text-sm text-muted">Étape : {selectedDossier.request.stepLabel}</p>
              </div>
              <StatusBadge status={selectedDossier.request.status} />
            </div>

            {/* Profil entreprise */}
            <div className="detail-section">
              <h4>🏢 Informations Fournisseur</h4>
              <div className="detail-grid-2">
                <p><strong>Raison sociale :</strong> {selectedDossier.profile?.company_name || '—'}</p>
                <p><strong>Forme juridique :</strong> {selectedDossier.profile?.legal_form || '—'}</p>
                <p><strong>TVA :</strong> {selectedDossier.profile?.vat_number || '—'}</p>
                <p><strong>Immatriculation :</strong> {selectedDossier.profile?.registration_number || '—'}</p>
                <p><strong>Contact :</strong> {selectedDossier.profile?.contact_first_name} {selectedDossier.profile?.contact_last_name}</p>
                <p><strong>Email :</strong> {selectedDossier.profile?.contact_email}</p>
              </div>
            </div>

            {/* Coordonnées bancaires avec IBAN Masqué (§8.4) */}
            <div className="detail-section">
              <h4>🏦 Données Bancaires</h4>
              <div className="detail-grid-2">
                <p><strong>Titulaire :</strong> {selectedDossier.profile?.account_holder || '—'}</p>
                <p><strong>IBAN masqué :</strong> <span className="font-mono">{selectedDossier.profile?.iban_masked || '—'}</span></p>
                <p><strong>BIC / SWIFT :</strong> <span className="font-mono">{selectedDossier.profile?.swift_bic || '—'}</span></p>
                <p><strong>Banque :</strong> {selectedDossier.profile?.bank_name || '—'}</p>
              </div>
            </div>

            {/* Justificatifs */}
            <div className="detail-section">
              <h4>📁 Justificatifs déposés ({selectedDossier.documents?.length || 0})</h4>
              {selectedDossier.documents?.length === 0 ? (
                <p className="text-sm text-muted">Aucune pièce justificative déposée.</p>
              ) : (
                <ul className="detail-doc-list">
                  {selectedDossier.documents.map((d) => (
                    <li key={d.id} className="detail-doc-item">
                      <span>📄 <strong>{d.type}</strong> : {d.file_name} (v{d.version})</span>
                      <span className="text-sm text-muted">{new Date(d.uploaded_at).toLocaleDateString()}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Timeline */}
            <div className="detail-section">
              <h4>🕒 Historique & Audit</h4>
              <ul className="timeline-mini-list">
                {selectedDossier.timeline?.map((evt) => (
                  <li key={evt.id} className="timeline-mini-item">
                    <span className="timeline-mini-time">{new Date(evt.timestamp).toLocaleString()}</span>
                    <strong className="timeline-mini-action">{evt.action}</strong>
                    <span className="timeline-mini-actor">par {evt.actorName}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Échanges & Commentaires (Pillar C) */}
            {selectedDossier?.request?.id && (
              <RequestCommentsPanel
                requestId={selectedDossier.request.id}
                userRole="requester"
                defaultOpen={true}
                title="Échanges sur le dossier"
              />
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
