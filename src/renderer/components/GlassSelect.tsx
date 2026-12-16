import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './glass-select.css';

export interface GlassSelectOption {
  value: string;
  label: string;
  badge?: string;
  description?: string;
  disabled?: boolean;
}

export interface GlassSelectProps {
  value: string;
  options: GlassSelectOption[];
  onChange: (value: string) => void;
  id?: string;
  className?: string;
  ariaLabel?: string;
  title?: string;
  placeholder?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  searchable?: boolean;
  searchPlaceholder?: string;
  minMenuWidth?: number;
}

interface MenuMetrics {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
}

const EXIT_DURATION_MS = 190;
const MARGIN_PX = 8;
const GAP_PX = 6;
const MAX_MENU_HEIGHT = 276;

export const GlassSelect: React.FC<GlassSelectProps> = ({
  value,
  options,
  onChange,
  id,
  className = '',
  ariaLabel,
  title,
  placeholder = '请选择…',
  disabled = false,
  size = 'md',
  searchable,
  searchPlaceholder = '搜索选项…',
  minMenuWidth
}) => {
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

  const [open, setOpen] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [visible, setVisible] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [metrics, setMetrics] = useState<MenuMetrics>({
    top: 0,
    left: 0,
    width: 180,
    maxHeight: MAX_MENU_HEIGHT,
    placement: 'bottom'
  });

  const showSearch = searchable ?? options.length >= 10;

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!showSearch || !trimmed) return options;
    return options.filter((opt) => {
      const hay = `${opt.label} ${opt.badge ?? ''} ${opt.description ?? ''} ${opt.value}`.toLowerCase();
      return hay.includes(trimmed);
    });
  }, [options, query, showSearch]);

  const computePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const searchHeight = showSearch ? 44 : 0;
    const estimatedItemsHeight = Math.min(options.length, 7) * 34 + 12;
    const desiredHeight = Math.min(MAX_MENU_HEIGHT, estimatedItemsHeight + searchHeight);

    const spaceBelow = vh - rect.bottom - MARGIN_PX - GAP_PX;
    const spaceAbove = rect.top - MARGIN_PX - GAP_PX;
    const flipUp = spaceBelow < Math.min(desiredHeight, 170) && spaceAbove > spaceBelow;

    const targetWidth = Math.min(
      Math.max(120, vw - MARGIN_PX * 2),
      Math.max(rect.width, minMenuWidth ?? 0)
    );
    const left = Math.max(MARGIN_PX, Math.min(rect.left, vw - targetWidth - MARGIN_PX));

    if (flipUp) {
      setMetrics({
        bottom: Math.max(MARGIN_PX, vh - rect.top + GAP_PX),
        left,
        width: targetWidth,
        maxHeight: Math.max(120, Math.min(MAX_MENU_HEIGHT, spaceAbove)),
        placement: 'top'
      });
    } else {
      setMetrics({
        top: Math.max(MARGIN_PX, rect.bottom + GAP_PX),
        left,
        width: targetWidth,
        maxHeight: Math.max(120, Math.min(MAX_MENU_HEIGHT, spaceBelow)),
        placement: 'bottom'
      });
    }
  }, [minMenuWidth, options.length, showSearch]);

  const clearTimers = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  const closeMenu = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    setVisible(false);
    clearTimers();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setRendered(false);
      setQuery('');
    }, EXIT_DURATION_MS);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        triggerRef.current?.focus({ preventScroll: true });
      });
    }
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    clearTimers();
    setQuery('');
    const currentIdx = options.findIndex((opt) => opt.value === value && !opt.disabled);
    const firstEnabled = options.findIndex((opt) => !opt.disabled);
    setActiveIndex(currentIdx >= 0 ? currentIdx : firstEnabled);
    computePosition();
    setRendered(true);
    setOpen(true);
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        setVisible(true);
      });
    });
  }, [computePosition, disabled, options, value]);

  const toggleMenu = useCallback(() => {
    if (open) {
      closeMenu(true);
    } else {
      openMenu();
    }
  }, [closeMenu, open, openMenu]);

  const selectOption = useCallback(
    (option: GlassSelectOption) => {
      if (option.disabled) return;
      onChange(option.value);
      closeMenu(true);
    },
    [closeMenu, onChange]
  );

  useEffect(() => () => clearTimers(), []);

  useEffect(() => {
    if (disabled && open) {
      closeMenu(false);
    }
  }, [closeMenu, disabled, open]);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
  }, [computePosition, open, filteredOptions.length]);

  useEffect(() => {
    if (!open) return;
    if (showSearch) {
      const idTimer = window.setTimeout(() => {
        searchInputRef.current?.focus({ preventScroll: true });
      }, 30);
      return () => window.clearTimeout(idTimer);
    }
    return undefined;
  }, [open, showSearch]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      closeMenu(false);
    };
    const handleScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      computePosition();
    };
    const handleResize = () => computePosition();
    const handleWindowBlur = () => closeMenu(false);

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [closeMenu, computePosition, open]);

  useEffect(() => {
    if (!open) return;
    if (activeIndex < 0 || activeIndex >= filteredOptions.length) {
      const next = filteredOptions.findIndex((opt) => !opt.disabled);
      setActiveIndex(next);
    }
  }, [activeIndex, filteredOptions, open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const listEl = listRef.current;
    if (!listEl) return;
    const itemEl = listEl.querySelector<HTMLElement>(`[data-option-index="${activeIndex}"]`);
    itemEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const moveActive = useCallback(
    (delta: 1 | -1) => {
      const count = filteredOptions.length;
      if (count === 0) return;
      let next = activeIndex;
      for (let step = 0; step < count; step += 1) {
        next = (next + delta + count) % count;
        if (!filteredOptions[next]?.disabled) {
          setActiveIndex(next);
          return;
        }
      }
    },
    [activeIndex, filteredOptions]
  );

  const jumpEdge = useCallback(
    (edge: 'start' | 'end') => {
      const count = filteredOptions.length;
      if (count === 0) return;
      if (edge === 'start') {
        const idx = filteredOptions.findIndex((opt) => !opt.disabled);
        if (idx >= 0) setActiveIndex(idx);
      } else {
        for (let idx = count - 1; idx >= 0; idx -= 1) {
          if (!filteredOptions[idx]?.disabled) {
            setActiveIndex(idx);
            return;
          }
        }
      }
    },
    [filteredOptions]
  );

  const handleKeyDown = (event: React.KeyboardEvent, inSearchInput = false) => {
    if (disabled) return;
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openMenu();
      }
      return;
    }

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        moveActive(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveActive(-1);
        break;
      case 'Home':
        if (!inSearchInput) {
          event.preventDefault();
          jumpEdge('start');
        }
        break;
      case 'End':
        if (!inSearchInput) {
          event.preventDefault();
          jumpEdge('end');
        }
        break;
      case 'Enter': {
        event.preventDefault();
        const chosen = filteredOptions[activeIndex];
        if (chosen && !chosen.disabled) {
          selectOption(chosen);
        }
        break;
      }
      case ' ':
        if (!inSearchInput) {
          event.preventDefault();
          const chosen = filteredOptions[activeIndex];
          if (chosen && !chosen.disabled) {
            selectOption(chosen);
          }
        }
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
        break;
      case 'Tab':
        closeMenu(false);
        break;
      default:
        break;
    }
  };

  const displayLabel = selectedOption ? selectedOption.label : placeholder;
  const isPlaceholder = !selectedOption || (selectedOption.value === '' && !selectedOption.label);

  const portalMenu = rendered
    ? createPortal(
        <div
          ref={menuRef}
          className={`gc-select-popover ${visible ? 'is-open' : 'is-closing'} is-${metrics.placement}`}
          style={{
            top: metrics.top !== undefined ? `${metrics.top}px` : undefined,
            bottom: metrics.bottom !== undefined ? `${metrics.bottom}px` : undefined,
            left: `${metrics.left}px`,
            width: `${metrics.width}px`,
            maxHeight: `${metrics.maxHeight}px`
          }}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          {showSearch && (
            <div className="gc-select-search-wrap">
              <svg className="gc-select-search-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.5" />
                <path d="M10.8 10.8L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <input
                ref={searchInputRef}
                type="text"
                className="gc-select-search-input"
                value={query}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                onKeyDown={(event) => handleKeyDown(event, true)}
              />
              {query && (
                <button
                  type="button"
                  className="gc-select-search-clear"
                  aria-label="清空搜索"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                >
                  ×
                </button>
              )}
            </div>
          )}

          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            className="gc-select-list"
            aria-label={ariaLabel}
          >
            {filteredOptions.length === 0 ? (
              <div className="gc-select-empty">无匹配选项</div>
            ) : (
              filteredOptions.map((option, index) => {
                const isSelected = option.value === value;
                const isActive = index === activeIndex;
                return (
                  <button
                    key={`${option.value}::${index}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    data-option-index={index}
                    aria-selected={isSelected}
                    disabled={option.disabled}
                    className={`gc-select-option${isSelected ? ' is-selected' : ''}${isActive ? ' is-active' : ''}${option.disabled ? ' is-disabled' : ''}`}
                    onMouseEnter={() => {
                      if (!option.disabled) setActiveIndex(index);
                    }}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      selectOption(option);
                    }}
                  >
                    <span className="gc-select-option-copy">
                      <span className="gc-select-option-label">
                        <span className="gc-select-option-text">{option.label}</span>
                        {option.badge && <span className="gc-select-option-badge">{option.badge}</span>}
                      </span>
                      {option.description && (
                        <span className="gc-select-option-desc">{option.description}</span>
                      )}
                    </span>
                    <span className="gc-select-check" aria-hidden="true">
                      {isSelected && (
                        <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                          <path
                            d="M3.5 8.4L6.6 11.4L12.7 4.9"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>,
        document.body
      )
    : null;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        title={title ?? selectedOption?.label}
        disabled={disabled}
        className={`gc-select-trigger is-${size}${open ? ' is-open' : ''}${isPlaceholder ? ' is-placeholder' : ''}${className ? ` ${className}` : ''}`}
        onClick={(event) => {
          event.preventDefault();
          toggleMenu();
        }}
        onKeyDown={(event) => handleKeyDown(event, false)}
      >
        <span className="gc-select-trigger-label">
          {displayLabel}
          {selectedOption?.badge && (
            <span className="gc-select-trigger-badge">{selectedOption.badge}</span>
          )}
        </span>
        <span className="gc-select-chevron" aria-hidden="true">
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
            <path
              d="M4.2 6.2L8 10L11.8 6.2"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </button>
      {portalMenu}
    </>
  );
};
