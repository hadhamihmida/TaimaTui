import React from 'react';
import { useTranslation } from '../i18n/LanguageContext.jsx';

export function Stepper({ currentStep = 1, className = '' }) {
  const { t } = useTranslation();

  const steps = [
    { number: 1, key: '1' },
    { number: 2, key: '2' },
    { number: 3, key: '3' },
    { number: 4, key: '4' },
    { number: 5, key: '5' },
    { number: 6, key: '6' },
    { number: 7, key: '7' },
  ];

  return (
    <div className={`stepper-container ${className}`} role="region" aria-label="Progression du dossier">
      <ol className="stepper-track">
        {steps.map((s, index) => {
          const isDone = s.number < currentStep;
          const isCurrent = s.number === currentStep;
          const statusClass = isDone ? 'step-done' : isCurrent ? 'step-current' : 'step-upcoming';

          return (
            <li key={s.number} className={`stepper-item ${statusClass}`}>
              <div className="stepper-marker">
                {isDone ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                ) : (
                  <span>{s.number}</span>
                )}
              </div>
              <div className="stepper-content">
                <span className="stepper-title">{t(`steps.${s.key}`)}</span>
              </div>
              {index < steps.length - 1 && <div className="stepper-connector" aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function MiniStepper({ currentStep = 1 }) {
  const { t } = useTranslation();

  return (
    <div className="mini-stepper" title={t(`steps.${currentStep}`)}>
      <span className="mini-stepper-dots">
        {[1, 2, 3, 4, 5, 6, 7].map((num) => (
          <span
            key={num}
            className={`mini-dot ${num <= currentStep ? 'active' : ''}`}
          />
        ))}
      </span>
      <span className="mini-stepper-label">{t(`steps.${currentStep}`)}</span>
    </div>
  );
}
