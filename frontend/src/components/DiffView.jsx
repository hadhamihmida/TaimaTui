import React from 'react';

export function DiffView({ diffs = [] }) {
  if (!diffs || diffs.length === 0) {
    return (
      <div className="diff-view-empty">
        <p className="text-muted">Aucune modification de champ sensible détectée.</p>
      </div>
    );
  }

  return (
    <div className="diff-view-container" role="region" aria-label="Différences détectées">
      <div className="diff-table-header">
        <div className="diff-col-field">Champ</div>
        <div className="diff-col-old">Valeur précédente</div>
        <div className="diff-col-arrow" aria-hidden="true" />
        <div className="diff-col-new">Nouvelle valeur</div>
      </div>
      <div className="diff-table-body">
        {diffs.map((item, idx) => (
          <div key={idx} className={`diff-row ${item.isCritical ? 'diff-row-critical' : ''}`}>
            <div className="diff-col-field font-semibold">
              {item.field}
              {item.isCritical && (
                <span className="diff-alert-tag" title="Modification à haut risque">
                  Critique
                </span>
              )}
            </div>
            <div className="diff-col-old">
              <span className="diff-deleted font-mono">{item.oldValue || '—'}</span>
            </div>
            <div className="diff-col-arrow font-bold text-muted" aria-hidden="true">
              →
            </div>
            <div className="diff-col-new">
              <span className="diff-added font-mono">{item.newValue || '—'}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
