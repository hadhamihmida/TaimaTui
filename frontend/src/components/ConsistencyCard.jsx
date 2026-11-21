import React from 'react';

export function ConsistencyCard({ consistency, showTitle = true }) {
  if (!consistency || !consistency.checks || consistency.checks.length === 0) {
    return null;
  }

  const { canSubmit, blockingErrors = [], warnings = [], checks = [], notice } = consistency;

  const getStatusBadge = (status) => {
    switch (status) {
      case 'OK':
        return <span className="badge badge-success">✓ Conforme</span>;
      case 'WARNING':
        return <span className="badge badge-warning">⚠️ Écart</span>;
      case 'ERROR':
        return <span className="badge badge-danger">✕ Bloquant</span>;
      case 'UNVERIFIABLE':
        return <span className="badge badge-secondary">🔍 Contrôle manuel</span>;
      default:
        return <span className="badge badge-secondary">{status}</span>;
    }
  };

  return (
    <div className="consistency-card">
      {showTitle && (
        <div className="consistency-header">
          <div>
            <h3 className="text-base font-bold text-slate-900 m-0">
              Cohérence de votre dossier & Pièces justificatives
            </h3>
            <p className="text-xs text-slate-500 m-0 mt-1">
              {notice || 'Extraction par règles et reconnaissance de texte (pas d\'IA).'}
            </p>
          </div>
          <div>
            {canSubmit ? (
              <span className="badge badge-success text-xs">Dossier prêt pour soumission</span>
            ) : (
              <span className="badge badge-danger text-xs">Correction requise</span>
            )}
          </div>
        </div>
      )}

      {/* Alertes d'incohérences bloquantes */}
      {blockingErrors.length > 0 && (
        <div className="alert alert-danger mb-4 p-3 rounded text-sm bg-red-50 text-red-800 border border-red-200">
          <strong>Action requise avant soumission :</strong>
          <ul className="list-disc pl-5 mt-1 space-y-1">
            {blockingErrors.map((err, idx) => (
              <li key={idx}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Avertissements non bloquants */}
      {warnings.length > 0 && (
        <div className="alert alert-warning mb-4 p-3 rounded text-sm bg-amber-50 text-amber-800 border border-amber-200">
          <strong>Avertissement documentaire (non bloquant) :</strong>
          <ul className="list-disc pl-5 mt-1 space-y-1">
            {warnings.map((warn, idx) => (
              <li key={idx}>{warn}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Liste détaillée des points de contrôle */}
      <div className="consistency-list">
        {checks.map((chk) => (
          <div key={chk.id} className={`consistency-item status-${chk.status}`}>
            <div className="flex-1">
              <div className="flex items-center justify-between mb-1">
                <span className="font-semibold text-sm text-slate-800">{chk.label}</span>
                {getStatusBadge(chk.status)}
              </div>
              <p className="text-xs text-slate-600 m-0">{chk.message}</p>
              {(chk.formValue || chk.extractedValue) && (
                <div className="mt-2 text-xs flex flex-wrap gap-4 text-slate-500 font-mono bg-white p-2 rounded border border-slate-200">
                  {chk.formValue && (
                    <div>
                      <span className="font-sans text-slate-400">Saisi : </span>
                      <span className="text-slate-800">{chk.formValue}</span>
                    </div>
                  )}
                  {chk.extractedValue && (
                    <div>
                      <span className="font-sans text-slate-400">Extrait de la pièce : </span>
                      <span className="text-slate-800 font-semibold">{chk.extractedValue}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
