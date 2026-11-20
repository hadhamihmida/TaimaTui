import React, { useState, useEffect, useCallback } from 'react';
import { apiRequest } from '../services/api.js';
import { useTranslation } from '../i18n/LanguageContext.jsx';
import { DataTable } from '../components/DataTable.jsx';
import { Button } from '../components/Button.jsx';
import { ToastContainer } from '../components/Modal.jsx';
import { SkeletonTable } from '../components/Skeleton.jsx';
import { Modal } from '../components/Modal.jsx';

export function AdminPage() {
  const { t } = useTranslation();

  const [activeTab, setActiveTab] = useState('pending'); // 'pending' | 'users'
  const [pendingUsers, setPendingUsers] = useState([]);
  const [allUsers, setAllUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(null);
  const [toasts, setToasts] = useState([]);

  // Modal création utilisateur interne
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    fullName: '',
    email: '',
    role: 'agent',
    projects: ['WESTERN'],
    temporaryPassword: '',
  });

  const showToast = (message, type = 'info') => {
    const id = Date.now();
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  };

  const loadPendingUsers = useCallback(async () => {
    try {
      const res = await apiRequest('/admin/users?status=PENDING_APPROVAL');
      setPendingUsers(res.users || []);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, []);

  const loadAllUsers = useCallback(async () => {
    try {
      const res = await apiRequest('/admin/users');
      setAllUsers(res.users || []);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    Promise.all([loadPendingUsers(), loadAllUsers()]).finally(() => setLoading(false));
  }, [loadPendingUsers, loadAllUsers]);

  const handleApprove = async (userId) => {
    setActionLoading(userId);
    try {
      const res = await apiRequest(`/admin/users/${userId}/approve`, { method: 'POST' });
      showToast(res.message || t('admin.approvedSuccess'), 'success');
      await Promise.all([loadPendingUsers(), loadAllUsers()]);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setActionLoading(null);
    }
  };

  const handleReject = async (userId) => {
    setActionLoading(userId);
    try {
      const res = await apiRequest(`/admin/users/${userId}/reject`, { method: 'POST' });
      showToast(res.message || t('admin.rejectedSuccess'), 'info');
      await Promise.all([loadPendingUsers(), loadAllUsers()]);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setActionLoading(null);
    }
  };

  const handleRoleChange = async (userId, newRole) => {
    try {
      await apiRequest(`/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role: newRole }),
      });
      showToast('Rôle mis à jour avec succès.', 'success');
      await loadAllUsers();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleStatusToggle = async (userId, currentStatus) => {
    const nextStatus = currentStatus === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    try {
      await apiRequest(`/admin/users/${userId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      showToast(`Statut mis à jour : ${nextStatus}`, 'success');
      await loadAllUsers();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleCreateUser = async (e) => {
    e.preventDefault();
    if (!createForm.fullName || !createForm.email || !createForm.temporaryPassword) {
      showToast('Veuillez renseigner tous les champs obligatoires.', 'warning');
      return;
    }
    if (createForm.temporaryPassword.length < 12) {
      showToast('Le mot de passe provisoire doit comporter au moins 12 caractères.', 'warning');
      return;
    }

    try {
      const res = await apiRequest('/admin/users', {
        method: 'POST',
        body: JSON.stringify(createForm),
      });
      showToast(res.message || 'Utilisateur interne créé.', 'success');
      setIsCreateModalOpen(false);
      setCreateForm({
        fullName: '',
        email: '',
        role: 'agent',
        projects: ['WESTERN'],
        temporaryPassword: '',
      });
      await loadAllUsers();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  return (
    <div className="portal-container">
      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />

      <div className="portal-header-card flex justify-between items-center flex-wrap gap-4">
        <div>
          <h1 className="portal-main-title">{t('admin.title')}</h1>
          <p className="portal-sub-title">{t('admin.subtitle')}</p>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setIsCreateModalOpen(true)}
          >
            + Créer un compte interne (Agent / Manager)
          </button>
        </div>
      </div>

      {/* Onglets */}
      <div className="tabs-nav mt-4">
        <button
          type="button"
          className={`tab-btn ${activeTab === 'pending' ? 'active' : ''}`}
          onClick={() => setActiveTab('pending')}
        >
          Demandes d'activation ({pendingUsers.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${activeTab === 'users' ? 'active' : ''}`}
          onClick={() => setActiveTab('users')}
        >
          Gestion des comptes ({allUsers.length})
        </button>
      </div>

      <div className="card p-6 mt-4">
        {loading ? (
          <SkeletonTable rows={4} cols={5} />
        ) : activeTab === 'pending' ? (
          <DataTable
            data={pendingUsers}
            emptyMessage={t('admin.empty')}
            columns={[
              {
                key: 'fullName',
                header: t('admin.name'),
                render: (row) => <strong>{row.fullName}</strong>,
              },
              {
                key: 'email',
                header: t('admin.email'),
                render: (row) => <span className="font-mono text-sm">{row.email}</span>,
              },
              {
                key: 'projects',
                header: t('admin.projects'),
                render: (row) => (
                  <div className="flex gap-1 flex-wrap">
                    {row.projects && row.projects.length > 0 ? (
                      row.projects.map((p) => (
                        <span key={p} className="badge badge-info text-xs">
                          {p}
                        </span>
                      ))
                    ) : (
                      <span className="text-muted text-sm">Aucun</span>
                    )}
                  </div>
                ),
              },
              {
                key: 'createdAt',
                header: t('admin.date'),
                render: (row) => (
                  <span className="text-sm text-muted">
                    {new Date(row.createdAt).toLocaleDateString()}
                  </span>
                ),
              },
              {
                key: 'actions',
                header: t('admin.actions'),
                render: (row) => (
                  <div className="flex gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      loading={actionLoading === row.id}
                      onClick={() => handleApprove(row.id)}
                    >
                      {t('admin.approve')}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      loading={actionLoading === row.id}
                      onClick={() => handleReject(row.id)}
                    >
                      {t('admin.reject')}
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        ) : (
          <DataTable
            data={allUsers}
            emptyMessage="Aucun utilisateur enregistré."
            columns={[
              {
                key: 'fullName',
                header: 'Nom complet',
                render: (row) => <strong>{row.fullName}</strong>,
              },
              {
                key: 'email',
                header: 'Email',
                render: (row) => <span className="font-mono text-sm">{row.email}</span>,
              },
              {
                key: 'role',
                header: 'Rôle',
                render: (row) => (
                  <select
                    className="form-select text-xs py-1"
                    value={row.role}
                    onChange={(e) => handleRoleChange(row.id, e.target.value)}
                  >
                    <option value="admin">Administrateur</option>
                    <option value="agent">Agent Master Data</option>
                    <option value="manager">Manager</option>
                    <option value="requester">Demandeur</option>
                    <option value="vendor">Fournisseur</option>
                  </select>
                ),
              },
              {
                key: 'projects',
                header: 'Projets rattachés',
                render: (row) => (
                  <div className="flex gap-1 flex-wrap">
                    {row.projects && row.projects.length > 0 ? (
                      row.projects.map((p) => (
                        <span key={p} className="scope-badge">
                          {p}
                        </span>
                      ))
                    ) : (
                      <span className="text-muted text-xs">Tous / Aucun</span>
                    )}
                  </div>
                ),
              },
              {
                key: 'status',
                header: 'Statut',
                render: (row) => (
                  <span
                    className={`badge ${row.status === 'ACTIVE' ? 'badge-success' : 'badge-danger'}`}
                  >
                    {row.status}
                  </span>
                ),
              },
              {
                key: 'actions',
                header: 'Action',
                render: (row) => (
                  <button
                    type="button"
                    className={`btn btn-sm ${row.status === 'ACTIVE' ? 'btn-outline-danger' : 'btn-outline-success'}`}
                    onClick={() => handleStatusToggle(row.id, row.status)}
                  >
                    {row.status === 'ACTIVE' ? 'Désactiver' : 'Activer'}
                  </button>
                ),
              },
            ]}
          />
        )}
      </div>

      {/* Modal Création compte interne */}
      {isCreateModalOpen && (
        <Modal
          isOpen={isCreateModalOpen}
          title="Créer un compte interne (Agent / Manager)"
          onClose={() => setIsCreateModalOpen(false)}
        >
          <form onSubmit={handleCreateUser} className="space-y-4">
            <div>
              <label className="form-label font-semibold">Nom complet</label>
              <input
                type="text"
                className="form-input"
                required
                value={createForm.fullName}
                onChange={(e) => setCreateForm({ ...createForm, fullName: e.target.value })}
                placeholder="ex: Jean Dupont"
              />
            </div>

            <div>
              <label className="form-label font-semibold">Email professionnel</label>
              <input
                type="email"
                className="form-input"
                required
                value={createForm.email}
                onChange={(e) => setCreateForm({ ...createForm, email: e.target.value })}
                placeholder="ex: agent@tui.com"
              />
            </div>

            <div>
              <label className="form-label font-semibold">Rôle attribué</label>
              <select
                className="form-select"
                value={createForm.role}
                onChange={(e) => setCreateForm({ ...createForm, role: e.target.value })}
              >
                <option value="agent">Agent Master Data (M4)</option>
                <option value="manager">Manager Validation & KPI (M9)</option>
                <option value="requester">Demandeur (M3)</option>
              </select>
            </div>

            <div>
              <label className="form-label font-semibold">Périmètres Projets</label>
              <div className="flex gap-3 mt-1">
                {['WESTERN', 'NORDIC', 'TGBST'].map((code) => {
                  const checked = createForm.projects.includes(code);
                  return (
                    <label key={code} className="flex items-center gap-1 text-sm font-semibold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? [...createForm.projects, code]
                            : createForm.projects.filter((c) => c !== code);
                          setCreateForm({ ...createForm, projects: next });
                        }}
                      />
                      {code}
                    </label>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="form-label font-semibold">Mot de passe provisoire</label>
              <input
                type="text"
                className="form-input font-mono"
                required
                minLength={12}
                value={createForm.temporaryPassword}
                onChange={(e) => setCreateForm({ ...createForm, temporaryPassword: e.target.value })}
                placeholder="Min. 12 caractères sécurisés"
              />
              <span className="text-xs text-muted">L'utilisateur devra le changer à sa première connexion.</span>
            </div>

            <div className="flex justify-end gap-2 mt-4">
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setIsCreateModalOpen(false)}
              >
                Annuler
              </button>
              <button type="submit" className="btn btn-primary">
                Créer l'utilisateur
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
