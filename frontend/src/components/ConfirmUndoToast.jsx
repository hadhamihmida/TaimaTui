import React, { useState, useEffect } from 'react';

export function ConfirmUndoToast({ message, onConfirm, onCancel, durationSeconds = 5 }) {
  const [timeLeft, setTimeLeft] = useState(durationSeconds);

  useEffect(() => {
    if (timeLeft <= 0) {
      onConfirm();
      return;
    }

    const timer = setTimeout(() => {
      setTimeLeft((prev) => prev - 1);
    }, 1000);

    return () => clearTimeout(timer);
  }, [timeLeft, onConfirm]);

  const progressPercent = ((durationSeconds - timeLeft) / durationSeconds) * 100;

  return (
    <div className="confirm-undo-toast" role="alert" aria-live="assertive">
      <div className="toast-content">
        <span className="toast-icon">⏳</span>
        <div className="toast-text">
          <p className="toast-msg font-semibold">{message}</p>
          <span className="toast-countdown text-xs text-muted">
            Validation automatique dans {timeLeft} seconde{timeLeft > 1 ? 's' : ''}...
          </span>
        </div>
      </div>

      <div className="toast-actions">
        <button
          type="button"
          className="btn btn-sm btn-outline-danger"
          onClick={onCancel}
        >
          Annuler
        </button>
        <button
          type="button"
          className="btn btn-sm btn-success"
          onClick={onConfirm}
        >
          Valider immédiatement
        </button>
      </div>

      <div className="toast-progress-bar" style={{ width: `${progressPercent}%` }} />
    </div>
  );
}
