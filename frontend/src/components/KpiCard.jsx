import React from 'react';

export function KpiCard({ title, value, subtitle, icon, variation = null, color = 'primary' }) {
  return (
    <div className={`kpi-card kpi-card-${color}`}>
      <div className="kpi-card-inner">
        <div className="kpi-card-content">
          <span className="kpi-card-title">{title}</span>
          <div className="kpi-card-value font-mono">{value}</div>
          {subtitle && <span className="kpi-card-sub">{subtitle}</span>}
          {variation && (
            <div className={`kpi-card-trend ${variation.type === 'positive' ? 'trend-up' : 'trend-down'}`}>
              <span>{variation.text}</span>
            </div>
          )}
        </div>
        {icon && <div className="kpi-card-icon" aria-hidden="true">{icon}</div>}
      </div>
    </div>
  );
}
