import React from 'react';
import { useTranslation } from '../i18n/LanguageContext.jsx';

export function RiskBadge({ level = 'LOW', score = null, className = '', showScore = false }) {
  const { t } = useTranslation();

  const config = {
    LOW: {
      className: 'risk-badge-low',
      label: t('risk.LOW', 'Risque Faible'),
      icon: (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ),
    },
    MEDIUM: {
      className: 'risk-badge-medium',
      label: t('risk.MEDIUM', 'Risque Modéré'),
      icon: (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
      ),
    },
    HIGH: {
      className: 'risk-badge-high',
      label: t('risk.HIGH', 'Risque Élevé'),
      icon: (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
      ),
    },
  };

  const current = config[level] || config.LOW;

  return (
    <span
      className={`risk-badge ${current.className} ${className}`}
      title={score != null ? `Score de risque : ${score}% (calculé par règles)` : 'Niveau de risque'}
    >
      <span className="risk-icon">{current.icon}</span>
      <span className="risk-label">{current.label}</span>
      {showScore && score != null && <span className="risk-score">({score}%)</span>}
    </span>
  );
}
