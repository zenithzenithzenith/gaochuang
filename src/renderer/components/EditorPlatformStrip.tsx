import { useEffect, useRef } from 'react';
import { KNOWN_PLATFORM_IDS, PLATFORM_DISPLAY_NAMES } from '../../shared/creator-contract';
import type { PlatformId } from '../../shared/types';
import { PlatformBrandIcon } from './PlatformBrandIcon';
import { useUtilitySelectionRail } from './utility-motion';

export function EditorPlatformStrip({
  selected, onSelect, pending = {}, platformIds = KNOWN_PLATFORM_IDS,
  label = '编辑平台', scope = 'editor', workflowTargets = [], workflowDotStates = {}
}: {
  selected: PlatformId;
  onSelect: (platform: PlatformId) => void;
  pending?: Partial<Record<PlatformId, unknown>>;
  platformIds?: readonly PlatformId[];
  label?: string;
  scope?: 'editor' | 'review';
  workflowTargets?: readonly PlatformId[];
  workflowDotStates?: Partial<Record<PlatformId, 'green' | 'yellow'>>;
}) {
  const editorRowRef = useRef<HTMLDivElement>(null);
  const { railRef, indicatorRef } = useUtilitySelectionRail(selected, '[aria-selected="true"]');
  const rowRef = scope === 'review' ? railRef : editorRowRef;
  const buttons = useRef<Partial<Record<PlatformId, HTMLButtonElement | null>>>({});

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || row.scrollWidth <= row.clientWidth) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      row.scrollLeft += delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? row.clientWidth : 1);
    };
    row.addEventListener('wheel', wheel, { passive: false });
    return () => row.removeEventListener('wheel', wheel);
  }, []);

  useEffect(() => {
    const row = rowRef.current;
    const button = buttons.current[selected];
    if (!row || !button) return;
    const rowRect = row.getBoundingClientRect();
    const rect = button.getBoundingClientRect();
    if (rect.left < rowRect.left + 5) row.scrollLeft += rect.left - rowRect.left - 5;
    else if (rect.right > rowRect.right - 5) row.scrollLeft += rect.right - rowRect.right + 5;
  }, [selected, platformIds]);

  return (
    <div
      className="dock-platform-strip"
      role="tablist"
      aria-label={label}
      ref={rowRef}
      data-utility-selection={scope === 'review' ? 'platforms' : undefined}
      onKeyDown={(event) => {
        if (platformIds.length === 0) return;
        let nextIndex = platformIds.indexOf(selected);
        switch (event.key) {
          case 'ArrowRight': nextIndex += 1; break;
          case 'ArrowLeft': nextIndex -= 1; break;
          case 'Home': nextIndex = 0; break;
          case 'End': nextIndex = platformIds.length - 1; break;
          default: return;
        }
        event.preventDefault();
        const next = platformIds[(nextIndex + platformIds.length) % platformIds.length];
        onSelect(next);
        buttons.current[next]?.focus({ preventScroll: true });
      }}
    >
      {scope === 'review' && <span className="utility-selection-indicator" ref={indicatorRef} aria-hidden="true" />}
      {platformIds.map((id) => (
        <button
          key={id}
          id={scope === 'editor' ? `dock-platform-tab-${id}` : `review-platform-tab-${id}`}
          ref={(node) => { buttons.current[id] = node; }}
          type="button"
          role="tab"
          tabIndex={id === selected ? 0 : -1}
          aria-selected={id === selected}
          aria-controls={scope === 'editor' && id === selected ? `production-edit-panel-${id}` : undefined}
          aria-label={`${PLATFORM_DISPLAY_NAMES[id]}${pending[id] ? ' · 有待接受候选稿' : ''}`}
          title={PLATFORM_DISPLAY_NAMES[id]}
          className="dock-platform-tab"
          data-workflow-target={workflowTargets.includes(id) ? "true" : undefined}
          data-workflow-dot={workflowTargets.includes(id) ? (workflowDotStates[id] ?? 'green') : undefined}
          data-platform={id}
          onClick={() => onSelect(id)}
        >
          <PlatformBrandIcon platform={id} />
          {Boolean(pending[id]) && <span className="dock-platform-pending" aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}
