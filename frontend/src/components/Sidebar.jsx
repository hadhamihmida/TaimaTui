import React from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useTranslation } from '../i18n/LanguageContext.jsx';

export function Sidebar() {
  const { user } = useAuth();
  const { t } = useTranslation();

  if (!user) return null;

  return (
    <aside className="app-sidebar" aria-label="Navigation principale">
      <nav className="sidebar-nav">
        {user.role === 'requester' && (
          <>
            <NavLink
              to="/requester"
              className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
            >
              <span className="sidebar-icon">📊</span>
              <span>{t('nav.requester')}</span>
            </NavLink>
          </>
        )}

        {user.role === 'vendor' && (
          <>
            <NavLink
              to="/vendor"
              className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
            >
              <span className="sidebar-icon">🏢</span>
              <span>{t('nav.vendor')}</span>
            </NavLink>
          </>
        )}

        {user.role === 'admin' && (
          <>
            <NavLink
              to="/admin"
              className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
            >
              <span className="sidebar-icon">🛡️</span>
              <span>{t('nav.admin')}</span>
            </NavLink>
          </>
        )}

        {user.role === 'agent' && (
          <>
            <NavLink
              to="/agent"
              className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
            >
              <span className="sidebar-icon">📑</span>
              <span>{t('nav.agent', 'File d\'attente (Agent)')}</span>
            </NavLink>
          </>
        )}

        {user.role === 'manager' && (
          <>
            <NavLink
              to="/manager"
              className={({ isActive }) => `sidebar-link ${isActive ? 'active' : ''}`}
            >
              <span className="sidebar-icon">⚖️</span>
              <span>{t('nav.manager', 'Validation & KPI (Manager)')}</span>
            </NavLink>
          </>
        )}
      </nav>

      {user.projectScope && user.projectScope.length > 0 && (
        <div className="sidebar-scope-footer">
          <span className="scope-title">Périmètre TUI :</span>
          <div className="scope-badges">
            {user.projectScope.map((code) => (
              <span key={code} className="scope-badge">
                {code}
              </span>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}
