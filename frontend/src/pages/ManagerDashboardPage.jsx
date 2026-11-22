import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { KpiCard } from '../components/KpiCard.jsx';
import { RiskBadge } from '../components/RiskBadge.jsx';
import { Skeleton } from '../components/Skeleton.jsx';
import { useTranslation } from '../i18n/LanguageContext.jsx';
import { getAccessToken } from '../services/api.js';

export function ManagerDashboardPage() {
  const navigate = useNavigate();
  const { t } = useTranslation();

  const [selectedProject, setSelectedProject] = useState('');
  const [selectedPeriod, setSelectedPeriod] = useState('30d');
  const [kpis, setKpis] = useState(null);
  const [weeklyData, setWeeklyData] = useState([]);
  const [projectBreakdown, setProjectBreakdown] = useState([]);

  // Dossiers à approuver (étape 6)
  const [pendingRequests, setPendingRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [requestsLoading, setRequestsLoading] = useState(true);
  const [error, setError] = useState(null);

  // Chargement des KPIs
  const fetchDashboardData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (selectedProject) params.append('projectId', selectedProject);

      const res = await fetch(`/api/v1/manager/dashboard?${params.toString()}`, {
        credentials: 'include',
        headers: {
          Authorization: getAccessToken() ? `Bearer ${getAccessToken()}` : '',
        },
      });

      if (!res.ok) throw new Error('Impossible de charger les indicateurs KPI.');
      const data = await res.json();
      setKpis(data.kpis);
      setWeeklyData(data.weeklyEvolution || []);
      setProjectBreakdown(data.projectBreakdown || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [selectedProject]);

  // Chargement des dossiers à valider (étape 6)
  const fetchPendingRequests = useCallback(async () => {
    setRequestsLoading(true);
    try {
      const params = new URLSearchParams({ stage: '6' });
      if (selectedProject) params.append('projectId', selectedProject);

      const res = await fetch(`/api/v1/manager/requests?${params.toString()}`, {
        credentials: 'include',
        headers: {
          Authorization: getAccessToken() ? `Bearer ${getAccessToken()}` : '',
        },
      });

      if (!res.ok) throw new Error('Impossible de charger les dossiers à approuver.');
      const data = await res.json();
      setPendingRequests(data.items || []);
    } catch (_err) {
      // Ignorer l'erreur silencieuse pour la liste
    } finally {
      setRequestsLoading(false);
    }
  }, [selectedProject]);

  useEffect(() => {
    fetchDashboardData();
  }, [fetchDashboardData]);

  useEffect(() => {
    fetchPendingRequests();
  }, [fetchPendingRequests]);

  return (
    <div className="manager-dashboard-page">
      {/* En-tête avec filtres Projet & Période */}
      <div className="page-header flex flex-wrap justify-between items-center gap-4 mb-6">
        <div>
          <h1 className="page-title">{t('manager.title', 'Tableau de bord Managérial & KPI')}</h1>
          <p className="page-subtitle text-muted">
            {t('manager.subtitle', 'Supervision globale 360°, validation finale des dossiers et indicateurs par projet.')}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="filter-group">
            <select
              className="form-select text-sm font-semibold"
              value={selectedProject}
              onChange={(e) => setSelectedProject(e.target.value)}
              aria-label="Filtrer par projet TUI"
            >
              <option value="">Tous les projets TUI (Vue 360°)</option>
              <option value="WESTERN">Western (FR, BE, NL)</option>
              <option value="NORDIC">Nordic (SE, NO, DK, FI)</option>
              <option value="TGBST">TGBST (TN)</option>
            </select>
          </div>

          <div className="filter-group">
            <select
              className="form-select text-sm"
              value={selectedPeriod}
              onChange={(e) => setSelectedPeriod(e.target.value)}
              aria-label="Filtrer par période"
            >
              <option value="30d">30 derniers jours</option>
              <option value="90d">Ce trimestre</option>
              <option value="year">Année en cours</option>
            </select>
          </div>
        </div>
      </div>

      {/* Cartes KPI */}
      {loading ? (
        <div className="grid grid-cols-4 gap-4 mb-6">
          <Skeleton height={110} />
          <Skeleton height={110} />
          <Skeleton height={110} />
          <Skeleton height={110} />
        </div>
      ) : error ? (
        <div className="alert-banner alert-warning mb-6">{error}</div>
      ) : kpis ? (
        <div className="kpi-grid mb-6">
          <KpiCard
            title="Dossiers Totaux"
            value={kpis.totalDossiers}
            subtitle={`${kpis.inProgress} en cours de traitement`}
            color="primary"
            icon="📁"
          />
          <KpiCard
            title="Taux d'Approbation"
            value={`${kpis.approvalRate}%`}
            subtitle={`${kpis.approved} approuvés vs ${kpis.rejected} rejetés`}
            color="success"
            icon="✓"
          />
          <KpiCard
            title="Délai Moyen Décision"
            value={`${kpis.avgProcessingHours} h`}
            subtitle="Soumission → Approbation finale"
            color="info"
            icon="⏱️"
          />
          <KpiCard
            title="Dossiers en Retard (>2j)"
            value={kpis.overdueCount}
            subtitle="Nécessitent une prise en charge prioritaire"
            color={kpis.overdueCount > 0 ? 'warning' : 'primary'}
            icon="⚠️"
          />
        </div>
      ) : null}

      {/* Graphiques simples & Répartition */}
      <div className="dashboard-charts-grid mb-6">
        {/* Évolution hebdomadaire */}
        <div className="chart-card">
          <h2 className="section-title mb-4">Évolution des traitements (Semaines récentes)</h2>
          {weeklyData.length === 0 ? (
            <p className="text-muted text-sm text-center py-6">Aucune donnée historique sur la période.</p>
          ) : (
            <div className="chart-bars-container">
              {weeklyData.map((w, idx) => {
                const maxVal = Math.max(...weeklyData.map((d) => d.total || 1), 5);
                const heightPercent = Math.min(100, Math.round((w.total / maxVal) * 100));
                return (
                  <div key={idx} className="chart-bar-column">
                    <div className="bar-wrapper" style={{ height: '140px' }}>
                      <div
                        className="bar-fill bar-primary"
                        style={{ height: `${heightPercent}%` }}
                        title={`Semaine ${w.week_label}: ${w.total} dossiers (${w.approved} approuvés)`}
                      >
                        <span className="bar-tooltip-label">{w.total}</span>
                      </div>
                    </div>
                    <span className="bar-x-label font-mono text-xs">{w.week_label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Répartition par projet */}
        <div className="chart-card">
          <h2 className="section-title mb-4">Activité par Périmètre Projet</h2>
          <div className="project-breakdown-list">
            {projectBreakdown.map((p) => (
              <div key={p.code} className="project-stat-row">
                <div className="flex justify-between text-sm mb-1">
                  <span className="font-semibold text-primary-700">{p.name} ({p.code})</span>
                  <span className="font-mono text-muted">{p.total} dossiers</span>
                </div>
                <div className="progress-bar-track">
                  <div
                    className="progress-bar-fill bg-success"
                    style={{ width: `${p.total > 0 ? (p.approved / p.total) * 100 : 0}%` }}
                    title={`Approuvés : ${p.approved}`}
                  />
                  <div
                    className="progress-bar-fill bg-danger"
                    style={{ width: `${p.total > 0 ? (p.rejected / p.total) * 100 : 0}%` }}
                    title={`Refusés : ${p.rejected}`}
                  />
                </div>
                <div className="flex justify-between text-xs text-muted mt-1">
                  <span>{p.approved} validés ({p.total > 0 ? Math.round((p.approved / p.total) * 100) : 0}%)</span>
                  <span>{p.in_progress} en cours</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Liste des dossiers en attente de validation finale (Étape 6) */}
      <div className="table-card">
        <div className="table-card-header flex justify-between items-center p-4 border-b">
          <div>
            <h2 className="text-lg font-bold text-primary-700">
              Dossiers à approuver — Décision Finale Manager ({pendingRequests.length})
            </h2>
            <p className="text-xs text-muted">
              Dossiers vérifiés au niveau 1 par un Agent Master Data, classés par priorité de risque puis ancienneté.
            </p>
          </div>
        </div>

        <div className="table-responsive-wrapper">
          {requestsLoading ? (
            <div className="p-4">
              <Skeleton count={4} height={48} className="mb-2" />
            </div>
          ) : pendingRequests.length === 0 ? (
            <div className="p-8 text-center">
              <span className="text-4xl block mb-2">🎉</span>
              <p className="font-semibold text-primary-700">Aucun dossier en attente d'approbation</p>
              <p className="text-muted text-sm mt-1">
                Tous les dossiers vérifiés par les Agents ont été traités.
              </p>
            </div>
          ) : (
            <table className="data-table" role="table" aria-label="Dossiers à valider">
              <thead>
                <tr>
                  <th>Société</th>
                  <th>Projet</th>
                  <th>Agent vérificateur</th>
                  <th>Validé (L1) le</th>
                  <th>Ancienneté</th>
                  <th>Niveau de risque</th>
                  <th>Statut ERP</th>
                  <th className="text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {pendingRequests.map((item) => (
                  <tr
                    key={item.id}
                    className="table-row-hover cursor-pointer"
                    onClick={() => navigate(`/manager/requests/${item.id}`)}
                  >
                    <td>
                      <div className="font-semibold text-primary-700">{item.companyName}</div>
                      {item.vatNumber && <span className="text-xs text-muted font-mono">{item.vatNumber}</span>}
                    </td>
                    <td>
                      <span className="scope-badge font-semibold">{item.project.code}</span>
                    </td>
                    <td className="text-sm">
                      {item.agentName || 'Agent Master Data'}
                    </td>
                    <td className="text-sm">
                      {item.agentVerifiedAt ? new Date(item.agentVerifiedAt).toLocaleDateString() : '—'}
                    </td>
                    <td>
                      <span className={`age-badge ${item.ageDays > 2 ? 'age-badge-overdue' : ''}`}>
                        {item.ageDays} j
                      </span>
                    </td>
                    <td>
                      <RiskBadge level={item.risk.level} score={item.risk.score} showScore />
                    </td>
                    <td>
                      <span className={`erp-sync-badge erp-sync-${item.sapSyncStatus?.toLowerCase() || 'not_sent'}`}>
                        {item.sapSyncStatus === 'SYNCED' ? '✓ Synchronisé' : item.sapSyncStatus === 'FAILED' ? '⚠️ Échec' : 'En attente'}
                      </span>
                    </td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/manager/requests/${item.id}`);
                        }}
                      >
                        Décider →
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
