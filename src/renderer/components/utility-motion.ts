import { useLayoutEffect, useRef } from 'react';

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Move a real selection surface, not just the button that received the click. */
export function useUtilitySelectionRail(selected: string, activeSelector: string) {
  const railRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const rail = railRef.current;
    const indicator = indicatorRef.current;
    const active = rail?.querySelector<HTMLElement>(activeSelector);
    if (!rail?.closest('.creator-native-dock') || !indicator || !active) return;

    const position = (animate: boolean) => {
      const { offsetLeft: x, offsetTop: y, offsetWidth: w, offsetHeight: h } = active;
      if (!w || !h) return;
      const { style } = indicator;
      const previous = [style.left, style.top, style.width, style.height].map(parseFloat);
      if ([x, y, w, h].every((value, i) => value === previous[i])) return;
      // If selection changes mid-flight, pick up at the visible position.
      const transform = getComputedStyle(indicator).transform;
      const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform);
      for (const running of indicator.getAnimations()) running.cancel();
      Object.assign(style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
      if (!animate || !previous.every(Number.isFinite) || reducedMotion()) return;

      const dx = previous[0] + matrix.e - x;
      const dy = previous[1] + matrix.f - y;
      const direction = Math.sign(dx);
      const spring = indicator.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(${previous[2] * matrix.a / w}, ${previous[3] * matrix.d / h})`, easing: 'cubic-bezier(.21,.76,.29,1)' },
        { transform: `translateX(${-direction * 6}px) scale(1.045, .96)`, offset: .66, easing: 'ease-out' },
        { transform: `translateX(${direction * 1.5}px) scale(.991, 1.016)`, offset: .85, easing: 'ease-out' },
        { transform: 'none' }
      ], { duration: 430 });
      spring.id = 'utility-selection-slide';
    };

    position(true);
    const observer = new ResizeObserver(() => position(false));
    observer.observe(rail);
    observer.observe(active);
    return () => observer.disconnect();
  }, [selected, activeSelector]);

  return { railRef, indicatorRef };
}

export function useUtilityContentMotion<T extends HTMLElement>(selection: string | null) {
  const ref = useRef<T>(null);
  const previous = useRef(selection);

  useLayoutEffect(() => {
    const changed = previous.current !== selection;
    previous.current = selection;
    const region = ref.current;
    if (!changed || !region?.closest('.creator-native-dock') || reducedMotion()) return;
    for (const running of region.getAnimations()) {
      if (running.id === 'utility-content-arrive') running.cancel();
    }
    const spring = region.animate([
      { opacity: .56, translate: '0 7px', easing: 'cubic-bezier(.2,.75,.26,1)' },
      { opacity: 1, translate: '0 -2px', offset: .63, easing: 'ease-out' },
      { opacity: 1, translate: '0 0' }
    ], { duration: 330 });
    spring.id = 'utility-content-arrive';
  }, [selection]);

  return ref;
}
