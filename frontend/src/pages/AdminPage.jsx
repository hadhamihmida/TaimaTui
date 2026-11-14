import React, { useState, useEffect } from 'react';
import { apiRequest } from '../services/api.js';
import { useTranslation } from '../i18n/LanguageContext.jsx';
import { DataTable } from '../components/DataTable.jsx';
import { Button } from '../components/Button.jsx';
import { ToastContainer } from '../components/Modal.jsx';
import { SkeletonTable } from '../components/Skeleton.jsx';

export function AdminPage() {
  const { t } = useTranslation();

  const [pendingUsers, setPendingUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(null);
  const [toasts, setToasts] = useState([]);

  const showToast = (message, type = 'info') => {
    const id = Date.now();
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  };

  const loadPendingUsers = async () => {
    try {
      const res = await apiRequest('/admin/users?status=PENDING_APPROVAL');
      setPendingUsers(res.users || []);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPendingUsers();
  }, []);

  const handleApprove = async (userId) => {
    setActionLoading(userId);
    try {
      const res = await apiRequest(`/admin/users/${userId}/approve`, { method: 'POST' });
      showToast(res.message || t('admin.approvedSuccess'), 'success');
      await loadPendingUsers();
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
      await loadPendingUsers();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setActionLoading(null);
    }
  };

  return (
    <div className="portal-container">
      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />

      <div className="portal-header-card">
        <h1 className="portal-main-title">{t('admin.title')}</h1>
        <p className="portal-sub-title">{t('admin.subtitle')}</p>
      </div>

      <div className="card p-6 mt-4">
        {loading ? (
          <SkeletonTable rows={4} cols={5} />
        ) : (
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
                header: 'Actions',
                render: (row) => (
                  <div className="flex gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      loading={actionLoading === row.id}
                      onClick={() => handleApprove(row.id)}
                    >
                      ✓ {t('admin.approve')}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={actionLoading === row.id}
                      onClick={() => handleReject(row.id)}
                    >
                      ✕ {t('admin.reject')}
                    </Button>
                  </div>
                ),
              },
            ]}
          />
        )}
      </div>
    </div>
  );
}
