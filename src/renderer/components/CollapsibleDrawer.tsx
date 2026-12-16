import React, { useEffect, useRef, useState } from 'react';
import './glass-select.css';

export interface CollapsibleDrawerProps {
  open: boolean;
  className?: string;
  exitMs?: number;
  children: React.ReactNode;
}

/**
 * Smooth CSS grid-row collapsible container that retains its last rendered
 * children during the exit transition so both expand and collapse animate.
 */
export const CollapsibleDrawer: React.FC<CollapsibleDrawerProps> = ({
  open,
  className = '',
  exitMs = 210,
  children
}) => {
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);
  const lastChildrenRef = useRef<React.ReactNode>(children);

  if (open) {
    lastChildrenRef.current = children;
  }

  useEffect(() => {
    let rafA: number | null = null;
    let rafB: number | null = null;
    let timer: number | null = null;

    if (open) {
      setMounted(true);
      rafA = window.requestAnimationFrame(() => {
        rafB = window.requestAnimationFrame(() => {
          setExpanded(true);
        });
      });
    } else {
      setExpanded(false);
      timer = window.setTimeout(() => {
        setMounted(false);
        lastChildrenRef.current = null;
      }, exitMs);
    }

    return () => {
      if (rafA !== null) window.cancelAnimationFrame(rafA);
      if (rafB !== null) window.cancelAnimationFrame(rafB);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [exitMs, open]);

  if (!mounted) return null;

  return (
    <div
      className={`gc-drawer${expanded ? ' is-open' : ''}${className ? ` ${className}` : ''}`}
      aria-hidden={!open}
    >
      <div className="gc-drawer-inner">
        {open ? children : lastChildrenRef.current}
      </div>
    </div>
  );
};
