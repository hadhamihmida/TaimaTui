import React, { useState, useRef, useCallback } from 'react';

export function SplitPane({ left, right, defaultLeftWidth = 50, minLeftWidth = 30, maxLeftWidth = 70 }) {
  const [leftWidth, setLeftWidth] = useState(defaultLeftWidth);
  const isDraggingRef = useRef(false);
  const containerRef = useRef(null);

  const handleMouseDown = useCallback((e) => {
    e.preventDefault();
    isDraggingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const handleMouseMove = (moveEvent) => {
      if (!isDraggingRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const newWidth = ((moveEvent.clientX - rect.left) / rect.width) * 100;
      if (newWidth >= minLeftWidth && newWidth <= maxLeftWidth) {
        setLeftWidth(newWidth);
      }
    };

    const handleMouseUp = () => {
      isDraggingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  }, [minLeftWidth, maxLeftWidth]);

  return (
    <div className="split-pane-container" ref={containerRef}>
      <div className="split-pane-left" style={{ width: `${leftWidth}%` }}>
        {left}
      </div>

      <div
        className="split-pane-divider"
        onMouseDown={handleMouseDown}
        role="separator"
        aria-orientation="vertical"
        aria-label="Redimensionner les panneaux"
        tabIndex={0}
      >
        <div className="divider-handle" />
      </div>

      <div className="split-pane-right" style={{ width: `${100 - leftWidth}%` }}>
        {right}
      </div>
    </div>
  );
}
