import React from 'react';

export function Skeleton({ width = '100%', height = '16px', className = '' }) {
  return (
    <div
      className={`skeleton-loader ${className}`}
      style={{ width, height }}
      aria-hidden="true"
    />
  );
}

export function SkeletonCard() {
  return (
    <div className="skeleton-card">
      <Skeleton width="40%" height="24px" className="mb-3" />
      <Skeleton width="100%" height="16px" className="mb-2" />
      <Skeleton width="80%" height="16px" className="mb-2" />
      <Skeleton width="60%" height="16px" />
    </div>
  );
}

export function SkeletonTable({ rows = 5, cols = 4 }) {
  return (
    <div className="skeleton-table">
      <div className="skeleton-table-header" style={{ display: 'flex', gap: '12px', marginBottom: '12px' }}>
        {Array.from({ length: cols }).map((_, i) => (
          <Skeleton key={i} width="100%" height="20px" />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="skeleton-table-row" style={{ display: 'flex', gap: '12px', marginBottom: '12px' }}>
          {Array.from({ length: cols }).map((_, c) => (
            <Skeleton key={c} width="100%" height="16px" />
          ))}
        </div>
      ))}
    </div>
  );
}
