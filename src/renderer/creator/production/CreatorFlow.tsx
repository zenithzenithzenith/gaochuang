import { useLayoutEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import { CREATOR_DROP, CREATOR_SHADOW_INSET, PANEL_HOVER_LEAVE_DWELL_MS } from '../../../shared/creator-prototype';
import './creator-flow.css';

// Rounded shoulders leave a short, level crown between the two arcs.
const shoulderPercent = 28;
const dropRadius = `${shoulderPercent}% ${shoulderPercent}% 0 0 / 100% 100% 0 0`;

function smooth(start: number, end: number, t: number) {
  const u = Math.max(0, Math.min(1, (t - start) / (end - start)));
  return u * u * (3 - 2 * u);
}

interface FlowProps {
  open: boolean;
  preview: boolean;
  motionId?: number;
  onExpand: () => void;
  onPreview: (open: boolean) => void;
  onPin: () => void;
  children: ReactNode;
}

export function CreatorFlow({ open, preview, motionId, onExpand, onPreview, onPin, children }: FlowProps) {
  const sheet = useRef<HTMLDivElement>(null);
  const position = useRef(open ? 0 : 1);
  const leaveTimer = useRef<number | undefined>(undefined);
  const autoClosing = useRef(false);
  const moving = motionId != null;
  const resting = !open && !moving;

  function cancelLeave() {
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = undefined;
  }

  function previewOnReturn(event: PointerEvent<HTMLDivElement>) {
    if (open || event.pointerType !== 'mouse' || event.buttons !== 0) return;
    if (moving) {
      // The native view is still full size. Only reverse a hover dismissal
      // when the pointer actually reaches the shrinking surface or its base.
      if (!autoClosing.current) return;
      const rect = sheet.current!.getBoundingClientRect();
      if (event.clientY < rect.top || event.clientX < rect.left || event.clientX > rect.right) return;
    }
    autoClosing.current = false;
    onPreview(true);
  }

  useLayoutEffect(() => cancelLeave, []);
  useLayoutEffect(() => {
    if (open && !preview) cancelLeave();
  }, [open, preview]);

  useLayoutEffect(() => {
    const target = open ? 0 : 1;
    if (motionId == null) {
      position.current = target;
      return;
    }
    const panel = sheet.current!;
    const from = position.current;
    const duration = (open ? (preview ? 340 : 480) : 440) * Math.abs(target - from);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const start = performance.now();
    let frame = 0;

    // The flat bottom stays anchored as the shoulders and height change.
    const draw = (now: number) => {
      const fraction = !duration || reduced.matches ? 1 : Math.min(1, Math.max(0, (now - start) / duration));
      const t = position.current = from + (target - from) * fraction;
      const { offsetWidth: width, offsetHeight: height } = panel;
      if (width && height) {
        const fall = smooth(.02, .88, t);
        const gather = smooth(.14, 1, t);
        const round = smooth(.1, .9, t);
        const sx = 1 - gather * (1 - Math.min(1, CREATOR_DROP.width / width));
        const sy = 1 - fall * (1 - CREATOR_DROP.height / height);
        const rx = 22 * (1 - round) + width * shoulderPercent / 100 * round;
        const ry = 22 * (1 - round) + height * round;
        panel.style.transform = `scale(${sx}, ${sy})`;
        panel.style.setProperty('--motion-radius', `${rx}px ${rx}px 0 0 / ${ry}px ${ry}px 0 0`);
        panel.style.setProperty('--handle-light', String(smooth(.62, .96, t)));
        panel.style.setProperty('--content-opacity', String(1 - smooth(.1, .62, t)));
      }
      if (fraction < 1) frame = requestAnimationFrame(draw);
      else window.gaoChuangApi.finishCreatorMotion(motionId);
    };

    draw(start);
    return () => {
      cancelAnimationFrame(frame);
      panel.style.removeProperty('transform');
      panel.style.removeProperty('--motion-radius');
      panel.style.removeProperty('--handle-light');
      panel.style.removeProperty('--content-opacity');
    };
  }, [open, motionId, preview]);

  return (
    <div
      className={`creator-flow${moving ? ' is-moving' : ''}${resting ? ' is-resting' : ''}`}
      style={{ inset: `${CREATOR_SHADOW_INSET}px ${CREATOR_SHADOW_INSET}px 0` }}
      onPointerEnter={(event) => {
        cancelLeave();
        previewOnReturn(event);
      }}
      onPointerMove={moving && !open ? previewOnReturn : undefined}
      onPointerLeave={(event) => {
        if (event.pointerType !== 'mouse' || (open && !preview)) return;
        cancelLeave();
        // Allow a quick return and cover a leave before the preview IPC reply.
        leaveTimer.current = window.setTimeout(() => {
          leaveTimer.current = undefined;
          autoClosing.current = true;
          onPreview(false);
        }, PANEL_HOVER_LEAVE_DWELL_MS);
      }}
      onPointerDownCapture={(event) => {
        if (event.button !== 0) return;
        cancelLeave();
        autoClosing.current = false;
        if (preview && !(event.target as Element).closest('.ct-composer-close')) onPin();
      }}
    >
      <div
        ref={sheet}
        className="creator-sheet"
        inert={!open}
        style={resting ? { ...CREATOR_DROP, borderRadius: dropRadius } : undefined}
      >
        {children}
      </div>
      <button
        type="button"
        hidden={open}
        className="creator-water-pill"
        style={{ ...CREATOR_DROP, borderRadius: dropRadius }}
        aria-label="展开 AI 创作输入器"
        aria-keyshortcuts="Control+J"
        aria-expanded={open}
        aria-controls="creator-production-composer"
        onClick={onExpand}
      />
    </div>
  );
}
