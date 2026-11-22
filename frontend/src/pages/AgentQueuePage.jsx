import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { RiskBadge } from '../components/RiskBadge.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { Skeleton } from '../components/Skeleton.jsx';
import { EmptyState } from '../components/EmptyState.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useTranslation } from '../i18n/LanguageContext.jsx';
import { getAccessToken } from '../services/api.js';

export function AgentQueuePage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const { t } = useTranslation();

  // Filtres synchronisés avec l'URL
  const currentStatus = searchParams.get('status') || '';
  const currentProject = searchParams.get('projectId') || '';
  const currentRisk = searchParams.get('risk') || '';
  const currentSearch = searchParams.get('q') || '';
  const currentSort = searchParams.get('sort') || 'submitted_at:asc';
  const currentPage = parseInt(searchParams.get('page') || '1', 10);

  const [dashboardCounts, setDashboardCounts] = useState({
    toProcessCount: 0,
    underReviewCount: 0,
    missingInfoCount: 0,
    verifiedL1Count: 0,
  });

  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selectedRowIndex, setSelectedRowIndex] = useState(0);

  const updateFilters = useCallback(
    (newFilters) => {
      const nextParams = new URLSearchParams(searchParams);
      Object.entries(newFilters).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') {
          nextParams.set(key, value);
        } else {
          nextParams.delete(key);
        }
      });
      // Réinitialiser à la page 1 si on change un filtre
      if (!newFilters.page) {
        nextParams.set('page', '1');
      }
      setSearchParams(nextParams);
    },
    [searchParams, setSearchParams]
  );

  // Chargement des compteurs du dashboard
  const fetchDashboard = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/agent/dashboard', {
        credentials: 'include',
        headers: {
          Authorization: getAccessToken() ? `Bearer ${getAccessToken()}` : '',
        },
      });
      if (res.ok) {
        const data = await res.json();
        setDashboardCounts(data);
      }
    } catch (_err) {
      // ignore dashboard count errors
    }
  }, []);

  // Chargement de la file d'attente
  const fetchQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams({
        status: currentStatus,
        projectId: currentProject,
        risk: currentRisk,
        q: currentSearch,
        sort: currentSort,
        page: currentPage.toString(),
        pageSize: '10',
      }).toString();

      const res = await fetch(`/api/v1/agent/queue?${query}`, {
        credentials: 'include',
        headers: {
          Authorization: getAccessToken() ? `Bearer ${getAccessToken()}` : '',
        },
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error?.message || 'Erreur lors du chargement de la file d\'attente.');
      }

      const data = await res.json();
      setItems(data.items || []);
      setPagination(data.pagination || { page: 1, totalPages: 1, total: 0 });
      setSelectedRowIndex(0);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [currentStatus, currentProject, currentRisk, currentSearch, currentSort, currentPage]);

  useEffect(() => {
    fetchDashboard();
  }, [fetchDashboard]);

  useEffect(() => {
    fetchQueue();
  }, [fetchQueue]);

  // Navigation clavier (flèches haut/bas + Entrée)
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedRowIndex((prev) => Math.min(items.length - 1, prev + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedRowIndex((prev) => Math.max(0, prev - 1));
      } else if (e.key === 'Enter') {
        if (items[selectedRowIndex]) {
          navigate(`/agent/requests/${items[selectedRowIndex].id}`);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [items, selectedRowIndex, navigate]);

  return (
    <div className="agent-queue-page">
      {/* Header */}
      <div className="page-header">
        <div>
          <h1 className="page-title">{t('agent.title', 'File d\'attente — Master Data Agent')}</h1>
          <p className="page-subtitle text-muted">
            {t('agent.subtitle', 'Traitement et vérification de premier niveau des dossiers fournisseurs.')}
          </p>
        </div>
      </div>

      {/* Cartes KPI / Filtres rapides */}
      <div className="agent-dashboard-cards">
        <button
          type="button"
          className={`dash-kpi-btn ${currentStatus === 'PENDING' ? 'active' : ''}`}
          onClick={() => updateFilters({ status: currentStatus === 'PENDING' ? '' : 'PENDING' })}
        >
          <span className="dash-kpi-count font-mono text-primary-600">
            {dashboardCounts.toProcessCount}
          </span>
          <span className="dash-kpi-label">À traiter (Nouveau)</span>
        </button>

        <button
          type="button"
          className={`dash-kpi-btn ${currentStatus === 'UNDER_REVIEW' ? 'active' : ''}`}
          onClick={() => updateFilters({ status: currentStatus === 'UNDER_REVIEW' ? '' : 'UNDER_REVIEW' })}
        >
          <span className="dash-kpi-count font-mono text-info">
            {dashboardCounts.underReviewCount}
          </span>
          <span className="dash-kpi-label">En cours d'examen</span>
        </button>

        <button
          type="button"
          className={`dash-kpi-btn ${currentStatus === 'MISSING_INFORMATION' ? 'active' : ''}`}
          onClick={() => updateFilters({ status: currentStatus === 'MISSING_INFORMATION' ? '' : 'MISSING_INFORMATION' })}
        >
          <span className="dash-kpi-count font-mono text-warning">
            {dashboardCounts.missingInfoCount}
          </span>
          <span className="dash-kpi-label">Complément demandé</span>
        </button>

        <button
          type="button"
          className={`dash-kpi-btn ${currentStatus === 'VERIFIED_L1' ? 'active' : ''}`}
          onClick={() => updateFilters({ status: currentStatus === 'VERIFIED_L1' ? '' : 'VERIFIED_L1' })}
        >
          <span className="dash-kpi-count font-mono text-success">
            {dashboardCounts.verifiedL1Count}
          </span>
          <span className="dash-kpi-label">Validés (Niveau 1)</span>
        </button>
      </div>

      {/* Barre de recherche et filtres */}
      <div className="filter-bar-card">
        <div className="filter-grid">
          {/* Recherche texte */}
          <div className="filter-group">
            <label htmlFor="search-input" className="filter-label">Recherche</label>
            <input
              id="search-input"
              type="text"
              className="form-input"
              placeholder="Société, TVA, IBAN..."
              value={currentSearch}
              onChange={(e) => updateFilters({ q: e.target.value })}
            />
          </div>

          {/* Filtre Projet */}
          <div className="filter-group">
            <label htmlFor="project-select" className="filter-label">Périmètre TUI</label>
            <select
              id="project-select"
              className="form-select"
              value={currentProject}
              onChange={(e) => updateFilters({ projectId: e.target.value })}
            >
              <option value="">Tous mes projets</option>
              {(user?.projectScope || []).map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>

          {/* Filtre Statut */}
          <div className="filter-group">
            <label htmlFor="status-select" className="filter-label">Statut</label>
            <select
              id="status-select"
              className="form-select"
              value={currentStatus}
              onChange={(e) => updateFilters({ status: e.target.value })}
            >
              <option value="">Tous les statuts</option>
              <option value="PENDING">À traiter (PENDING)</option>
              <option value="UNDER_REVIEW">En cours d'examen</option>
              <option value="VERIFIED_L1">Validés (Niveau 1)</option>
              <option value="MISSING_INFORMATION">Complément demandé</option>
              <option value="APPROVED">Validé définitivement</option>
              <option value="REJECTED">Refusé</option>
            </select>
          </div>

          {/* Filtre Risque */}
          <div className="filter-group">
            <label htmlFor="risk-select" className="filter-label">Niveau de risque</label>
            <select
              id="risk-select"
              className="form-select"
              value={currentRisk}
              onChange={(e) => updateFilters({ risk: e.target.value })}
            >
              <option value="">Tous les risques</option>
              <option value="LOW">Faible (LOW)</option>
              <option value="MEDIUM">Modéré (MEDIUM)</option>
              <option value="HIGH">Élevé (HIGH)</option>
            </select>
          </div>

          {/* Tri par date */}
          <div className="filter-group">
            <label htmlFor="sort-select" className="filter-label">Tri par date</label>
            <select
              id="sort-select"
              className="form-select"
              value={currentSort}
              onChange={(e) => updateFilters({ sort: e.target.value })}
            >
              <option value="submitted_at:asc">Ancien d'abord (recommandé)</option>
              <option value="submitted_at:desc">Plus récent d'abord</option>
              <option value="company_name:asc">Raison sociale (A-Z)</option>
            </select>
          </div>
        </div>
      </div>

      {/* Tableau de la file d'attente */}
      <div className="table-responsive-wrapper">
        {loading ? (
          <div className="p-4">
            <Skeleton count={6} height={48} className="mb-2" />
          </div>
        ) : error ? (
          <div className="p-4 text-center">
            <p className="text-danger font-semibold mb-2">{error}</p>
            <button type="button" className="btn btn-outline" onClick={fetchQueue}>
              Réessayer
            </button>
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title="Aucun dossier dans la file d'attente"
            description="Aucun dossier ne correspond à vos filtres de recherche actuels."
            actionLabel="Réinitialiser les filtres"
            onAction={() => setSearchParams(new URLSearchParams())}
          />
        ) : (
          <table className="data-table" role="table" aria-label="File d'attente des dossiers">
            <thead>
              <tr>
                <th>Société</th>
                <th>Projet</th>
                <th>Soumis le</th>
                <th>Ancienneté</th>
                <th>Niveau de risque</th>
                <th>Statut</th>
                <th>Agent assigné</th>
                <th className="text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item, idx) => {
                const isSelected = idx === selectedRowIndex;
                return (
                  <tr
                    key={item.id}
                    className={`table-row-selectable ${isSelected ? 'row-selected' : ''}`}
                    onClick={() => navigate(`/agent/requests/${item.id}`)}
                    onMouseEnter={() => setSelectedRowIndex(idx)}
                    tabIndex={0}
                  >
                    <td>
                      <div className="company-cell font-semibold text-primary-700">
                        {item.companyName}
                      </div>
                      {item.vatNumber && (
                        <span className="text-xs text-muted font-mono">{item.vatNumber}</span>
                      )}
                    </td>
                    <td>
                      <span className="scope-badge font-semibold">{item.project.code}</span>
                    </td>
                    <td className="text-sm">
                      {item.submittedAt ? new Date(item.submittedAt).toLocaleDateString() : '—'}
                    </td>
                    <td>
                      <span className={`age-badge ${item.isOverdue ? 'age-badge-overdue' : ''}`}>
                        {item.ageDays} j
                      </span>
                    </td>
                    <td>
                      <RiskBadge level={item.risk.level} score={item.risk.score} showScore />
                    </td>
                    <td>
                      <StatusBadge status={item.status} />
                      {item.currentStep === 6 && (
                        <span className="step-tag-pill ml-1">Étape 6 (Manager)</span>
                      )}
                    </td>
                    <td className="text-sm text-muted">
                      {item.assignedAgent || '—'}
                    </td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="btn btn-sm btn-outline-primary"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/agent/requests/${item.id}`);
                        }}
                      >
                        Vérifier →
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination */}
      {!loading && pagination.totalPages > 1 && (
        <div className="pagination-bar">
          <span className="pagination-info text-sm text-muted">
            Affichage de la page {pagination.page} sur {pagination.totalPages} ({pagination.total} dossiers)
          </span>
          <div className="pagination-actions">
            <button
              type="button"
              className="btn btn-sm btn-outline"
              disabled={pagination.page <= 1}
              onClick={() => updateFilters({ page: (pagination.page - 1).toString() })}
            >
              ← Précédent
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline"
              disabled={pagination.page >= pagination.totalPages}
              onClick={() => updateFilters({ page: (pagination.page + 1).toString() })}
            >
              Suivant →
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
