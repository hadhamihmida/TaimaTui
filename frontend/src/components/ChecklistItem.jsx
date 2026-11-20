import React from 'react';

export function ChecklistItem({ label, status = 'OK', message }) {
  const statusConfig = {
    OK: {
      colorClass: 'checklist-ok',
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ),
      badgeText: 'Conforme',
    },
    WARNING: {
      colorClass: 'checklist-warning',
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
      ),
      badgeText: 'Avertissement',
    },
    ERROR: {
      colorClass: 'checklist-error',
      icon: (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <line x1="15" y1="9" x2="9" y2="15" />
          <line x1="9" y1="9" x2="15" y2="15" />
        </svg>
      ),
      badgeText: 'Erreur',
    },
  };

  const current = statusConfig[status] || statusConfig.OK;

  return (
    <div className={`checklist-item ${current.colorClass}`}>
      <div className="checklist-header">
        <span className="checklist-icon">{current.icon}</span>
        <span className="checklist-title">{label}</span>
        <span className="checklist-status-pill">{current.badgeText}</span>
      </div>
      {message && <p className="checklist-desc">{message}</p>}
    </div>
  );
}
