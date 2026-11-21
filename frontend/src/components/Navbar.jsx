import React from 'react';
import { useAuth } from '../context/AuthContext.jsx';
import { useSocket } from '../context/SocketContext.jsx';
import { useTranslation } from '../i18n/LanguageContext.jsx';
import { Button } from './Button.jsx';
import { NotificationBell } from './NotificationBell.jsx';

export function Navbar() {
  const { user, logout } = useAuth();
  const { isConnected } = useSocket();
  const { lang, setLang, t } = useTranslation();

  return (
    <header className="app-header">
      <div className="header-left">
        <span className="brand-logo">Taima</span>
        <span className="brand-tagline">TUI Group</span>
        {user && (
          <div className="ml-4">
            {isConnected ? (
              <span className="live-status-pill connected" title="Connexion temps réel active">
                <span className="pulse-dot" /> En direct
              </span>
            ) : (
              <span className="live-status-pill disconnected" title="Reconnexion en cours (actualisation 30s)">
                <span className="offline-dot" /> Reconnexion...
              </span>
            )}
          </div>
        )}
      </div>

      <div className="header-right">
        {/* Sélecteur de langue */}
        <div className="language-selector" role="group" aria-label="Langues disponibles">
          <span className="lang-icon" aria-hidden="true">🌐</span>
          <button
            type="button"
            className={`lang-btn ${lang === 'fr' ? 'active' : ''}`}
            onClick={() => setLang('fr')}
            title="Français"
          >
            FR
          </button>
          <span className="lang-divider">|</span>
          <button
            type="button"
            className={`lang-btn ${lang === 'en' ? 'active' : ''}`}
            onClick={() => setLang('en')}
            title="English"
          >
            EN
          </button>
          <span className="lang-divider">|</span>
          <button
            type="button"
            className={`lang-btn ${lang === 'ar' ? 'active' : ''}`}
            onClick={() => setLang('ar')}
            title="العربية"
          >
            AR
          </button>
        </div>

        {/* Profil utilisateur connecté */}
        {user && (
          <div className="flex items-center gap-3">
            <NotificationBell />
            <div className="user-profile-widget">
              <div className="user-details-summary">
                <span className="user-name">{user.fullName || user.email}</span>
                <span className="user-role-badge">{t(`roles.${user.role}`, user.role)}</span>
              </div>
              <Button variant="outline" size="sm" onClick={logout} className="logout-btn">
                {t('nav.logout')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
