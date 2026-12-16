import { useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { CreatorIcon } from '../Icon';
import { useUtilityContentMotion, useUtilitySelectionRail } from '../../components/utility-motion';
import { PlatformBrandIcon } from '../../components/PlatformBrandIcon';
import { GlassSelect } from '../../components/GlassSelect';
import { CollapsibleDrawer } from '../../components/CollapsibleDrawer';
import type { PlatformId } from '../../../shared/types';
import type {
  MaterialsModuleProps,
  NoteDragStartEvent,
  NoteDraftInput,
  WorkbenchNote,
  WorkbenchNoteKind,
  WorkbenchNoteTone
} from './types';
import { NOTE_DRAG_MIME } from './types';
import './production.css';
import './materials-theme.css';

type NoteFilter = 'all' | WorkbenchNoteKind;

interface NoteFormState {
  id: string | null;
  kind: WorkbenchNoteKind;
  title: string;
  content: string;
  href: string;
  meta: string;
  tone: WorkbenchNoteTone;
}

const FILTERS: Array<{ id: NoteFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'text', label: '文字' },
  { id: 'link', label: '链接' },
  { id: 'image', label: '图片' },
  { id: 'video', label: '视频' }
];

const TONES: WorkbenchNoteTone[] = ['amber', 'blue', 'mint', 'rose', 'violet'];

function emptyForm(tone: WorkbenchNoteTone): NoteFormState {
  return {
    id: null,
    kind: 'text',
    title: '',
    content: '',
    href: '',
    meta: '',
    tone
  };
}

function noteIcon(kind: WorkbenchNoteKind) {
  if (kind === 'link') return 'link' as const;
  if (kind === 'image') return 'image' as const;
  if (kind === 'video') return 'video' as const;
  return 'text' as const;
}

function placementLabel(note: WorkbenchNote): string {
  if (note.placement.kind === 'tray') return '左侧素材托盘';
  if (note.placement.kind === 'canvas') {
    return `画布落点 ${Math.round(note.placement.x)}, ${Math.round(note.placement.y)}`;
  }
  return `绑定在 ${note.placement.platformId}`;
}

function isLikelyAddress(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  return (
    /^(https?:\/\/|file:\/\/|data:)/i.test(trimmed) ||
    /^[A-Za-z]:[\\/]/.test(trimmed) ||
    /^(\/|~\/|\.\.?\/)/.test(trimmed) ||
    /^[^\s]+\.(png|jpe?g|webp|gif|bmp|svg|avif)$/i.test(trimmed)
  );
}

function resolveImageAddress(note: WorkbenchNote): string {
  if (note.sourcePath?.trim()) return note.sourcePath.trim();
  if (note.href?.trim()) return note.href.trim();
  if (note.kind === 'image' && isLikelyAddress(note.content)) {
    return note.content.trim();
  }
  return '';
}

function shouldShowNoteBody(note: WorkbenchNote, imageAddress: string): boolean {
  const trimmed = note.content.trim();
  if (!trimmed) return false;
  if (note.kind === 'image') {
    if (trimmed === imageAddress || isLikelyAddress(trimmed)) {
      return false;
    }
  }
  return true;
}

export const MaterialsModule = ({
  notes,
  platforms,
  selectedPlatformId,
  onSelectTargetPlatform,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  onToggleBinding,
  onNoteDragStart,
  onNoteDragMove,
  onNoteDragEnd,
  onPreviewVideo,
  onOpenEditor
}: MaterialsModuleProps) => {
  const [filter, setFilter] = useState<NoteFilter>('all');
  const [form, setForm] = useState<NoteFormState | null>(null);
  const [formError, setFormError] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [openAddressId, setOpenAddressId] = useState<string | null>(null);
  const [openBindingId, setOpenBindingId] = useState<string | null>(null);
  const [copiedAddressId, setCopiedAddressId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const pointerDrag = useRef<{ id: number; x: number; y: number; started: boolean } | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const copyAddress = async (noteId: string, address: string) => {
    try {
      if (window.gaoChuangApi) {
        if (!await window.gaoChuangApi.copyText(address)) return;
      } else {
        await navigator.clipboard.writeText(address);
      }
    } catch {
      return;
    }
    setCopiedAddressId(noteId);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedAddressId((current) => (current === noteId ? null : current));
      copyTimerRef.current = null;
    }, 1600);
  };

  const filtered = useMemo(
    () => (filter === 'all' ? notes : notes.filter((note) => note.kind === filter)),
    [filter, notes]
  );

  const openCreateForm = () => {
    setForm(emptyForm(TONES[notes.length % TONES.length]));
    setFormError('');
  };

  const openEditForm = (note: WorkbenchNote) => {
    setForm({
      id: note.id,
      kind: note.kind,
      title: note.title,
      content: note.content,
      href: note.href ?? '',
      meta: note.meta ?? '',
      tone: note.tone
    });
    setFormError('');
  };

  const submitForm = () => {
    if (!form) return;
    if (!form.title.trim()) {
      setFormError('请先填写便签标题。');
      return;
    }
    if (form.kind === 'link' && !form.href.trim()) {
      setFormError('链接便签需要填写 URL。');
      return;
    }
    const input: NoteDraftInput = {
      kind: form.kind,
      title: form.title.trim(),
      content: form.content.trim(),
      href: form.href.trim() || null,
      meta: form.meta.trim() || undefined,
      tone: form.tone
    };
    if (form.id) {
      onUpdateNote(form.id, input);
    } else {
      onCreateNote(input);
    }
    setForm(null);
    setFormError('');
  };

  const handleDragStart = (event: DragEvent<HTMLElement>, note: WorkbenchNote) => {
    const payload = JSON.stringify({
      noteId: note.id,
      title: note.title,
      kind: note.kind,
      boundPlatformIds: note.boundPlatformIds
    });
    event.dataTransfer.setData(NOTE_DRAG_MIME, payload);
    event.dataTransfer.setData('text/plain', note.title);
    event.dataTransfer.effectAllowed = 'copy';
    setDraggingId(note.id);
    const dragEvent: NoteDragStartEvent = {
      noteId: note.id,
      kind: note.kind,
      title: note.title,
      pointer: { x: event.clientX, y: event.clientY },
      placement: note.placement,
      boundPlatformIds: note.boundPlatformIds,
      transport: 'drag-event'
    };
    onNoteDragStart(dragEvent);
  };

  const { railRef, indicatorRef } = useUtilitySelectionRail(filter, '[aria-pressed="true"]');
  const resultRef = useUtilityContentMotion<HTMLDivElement>(filter);

  return (
    <div className="ct-materials">
      <div className="ct-material-topbar">
        <span className="ct-material-count" aria-live="polite">{filtered.length} 张便签</span>
        <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" onClick={openCreateForm}>
          <CreatorIcon name="plus" size={14} />
          新建便签
        </button>
      </div>

      <div className="ct-material-toolbar">
        <div className="ct-material-filters" ref={railRef} data-utility-selection="filters" role="group" aria-label="素材类型筛选">
          <span className="utility-selection-indicator" ref={indicatorRef} aria-hidden="true" />
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={filter === item.id ? 'is-active' : ''}
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
            >
              {item.label}
              <small>
                {item.id === 'all' ? notes.length : notes.filter((note) => note.kind === item.id).length}
              </small>
            </button>
          ))}
        </div>
        <label className="ct-material-target-field">
          <span>键盘绑定目标</span>
          <GlassSelect
            size="sm"
            ariaLabel="键盘绑定目标平台"
            minMenuWidth={156}
            value={selectedPlatformId ?? ''}
            options={[
              { value: '', label: '不指定' },
              ...platforms.map(({ platform, displayName }) => ({
                value: platform,
                label: displayName
              }))
            ]}
            onChange={(nextValue) => onSelectTargetPlatform((nextValue || null) as PlatformId | null)}
          />
        </label>
      </div>

      <CollapsibleDrawer open={Boolean(form)}>
      {form && (
        <section className="ct-note-form" aria-label={form.id ? '编辑素材便签' : '新建素材便签'}>
          <header className="ct-note-form-head">
            <div>
              <strong>{form.id ? '编辑素材便签' : '新建素材便签'}</strong>
            </div>
            <button
              type="button"
              className="ct-icon-btn"
              aria-label="关闭便签表单"
              onClick={() => setForm(null)}
            >
              <CreatorIcon name="close" size={15} />
            </button>
          </header>

          <div className="ct-note-form-grid">
            <label className="ct-field">
              <span className="ct-field-label">类型</span>
              <GlassSelect
                ariaLabel="素材类型"
                value={form.kind}
                options={[
                  { value: 'text', label: '文字' },
                  { value: 'link', label: '链接' },
                  { value: 'image', label: '图片' },
                  { value: 'video', label: '视频' }
                ]}
                onChange={(nextValue) =>
                  setForm((previous) =>
                    previous ? { ...previous, kind: nextValue as WorkbenchNoteKind } : previous
                  )
                }
              />
            </label>

            <label className="ct-field">
              <span className="ct-field-label">标题</span>
              <input
                className="ct-input"
                value={form.title}
                placeholder="例如：开场钩子 / 官方草稿说明"
                onChange={(event) =>
                  setForm((previous) => (previous ? { ...previous, title: event.target.value } : previous))
                }
              />
            </label>
          </div>

          {form.kind === 'link' && (
            <label className="ct-field">
              <span className="ct-field-label">URL</span>
              <input
                className="ct-input"
                value={form.href}
                placeholder="https://…"
                onChange={(event) =>
                  setForm((previous) => (previous ? { ...previous, href: event.target.value } : previous))
                }
              />
            </label>
          )}

          <label className="ct-field">
            <span className="ct-field-label">{form.kind === 'text' ? '正文' : '说明 / 摘要'}</span>
            <textarea
              className="ct-textarea"
              rows={3}
              value={form.content}
              onChange={(event) =>
                setForm((previous) => (previous ? { ...previous, content: event.target.value } : previous))
              }
            />
          </label>

          <label className="ct-field">
            <span className="ct-field-label">附注</span>
            <input
              className="ct-input"
              value={form.meta}
              placeholder="例如：1440 × 900 · 截图"
              onChange={(event) =>
                setForm((previous) => (previous ? { ...previous, meta: event.target.value } : previous))
              }
            />
          </label>

          {formError && <div className="ct-field-error">{formError}</div>}

          <footer className="ct-note-form-foot">
            <button type="button" className="ct-btn ct-btn-ghost ct-btn-sm" onClick={() => setForm(null)}>
              取消
            </button>
            <button type="button" className="ct-btn ct-btn-primary ct-btn-sm" onClick={submitForm}>
              <CreatorIcon name="check" size={14} />
              {form.id ? '保存修改' : '添加便签'}
            </button>
          </footer>
        </section>
      )}
      </CollapsibleDrawer>

      {filtered.length === 0 ? (
        <div className="ct-empty-panel" ref={resultRef}>
          <span className="ct-empty-icon">
            <CreatorIcon name="image" size={28} />
          </span>
          <h3>这个筛选下还没有便签</h3>
          <p>新建一条图文、链接或视频便签，再用拖放或键盘绑定到平台。</p>

        </div>
      ) : (
        <div className="ct-material-grid" ref={resultRef}>
          {filtered.map((note) => {
            const bound = note.boundPlatformIds.length > 0;
            const imageAddress = note.kind === 'image' ? resolveImageAddress(note) : '';
            const showBody = shouldShowNoteBody(note, imageAddress);
            const addressOpen = openAddressId === note.id;
            const bindingOpen = openBindingId === note.id;
            const compactBindings = note.boundPlatformIds.slice(0, 4);
            return (
              <article
                key={note.id}
                className={`ct-note ct-material-card tone-${note.tone} kind-${note.kind} ${
                  bound ? 'is-bound' : ''
                } ${draggingId === note.id ? 'is-dragging' : ''}`}
                draggable={!onNoteDragMove}
                tabIndex={0}
                role="group"
                aria-label={`${note.title}。${selectedPlatformId ? '按 Enter 或空格切换绑定' : '先在顶部选择键盘绑定目标平台'}`}
                onDragStart={(event) => handleDragStart(event, note)}
                onDragEnd={() => setDraggingId(null)}
                onPointerDown={(event) => {
                  if (!onNoteDragMove || event.button !== 0 ||
                    (event.target as HTMLElement).closest('button, input, a')) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  pointerDrag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, started: false };
                }}
                onPointerMove={(event) => {
                  const drag = pointerDrag.current;
                  if (!drag || drag.id !== event.pointerId || !event.buttons) return;
                  if (drag.started) {
                    onNoteDragMove?.(event.clientX, event.clientY);
                  } else if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 4) {
                    drag.started = true;
                    onNoteDragStart({
                      noteId: note.id, kind: note.kind, title: note.title,
                      pointer: { x: event.clientX, y: event.clientY }, placement: note.placement,
                      boundPlatformIds: note.boundPlatformIds, transport: 'pointer'
                    });
                  }
                }}
                onPointerUp={(event) => {
                  const drag = pointerDrag.current;
                  if (!drag || drag.id !== event.pointerId) return;
                  pointerDrag.current = null;
                  if (drag.started) onNoteDragEnd?.(event.clientX, event.clientY);
                }}
                onPointerCancel={() => { pointerDrag.current = null; }}
                onKeyDown={(event) => {
                  if ((event.target as HTMLElement).closest('button, input, textarea, select, a')) return;
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  if (event.nativeEvent.isComposing) return;
                  if (!selectedPlatformId) return;
                  event.preventDefault();
                  onToggleBinding(note.id, selectedPlatformId);
                }}
              >
                <span className="ct-note-pin" aria-hidden="true" />
                <span className="ct-note-head">
                  <span className="ct-note-kind">
                    <CreatorIcon name={noteIcon(note.kind)} size={14} />
                    <span>{note.meta || FILTERS.find((item) => item.id === note.kind)?.label}</span>
                  </span>
                  <span className="ct-material-drag" title="拖动发起宿主拖拽">
                    <CreatorIcon name="attach" size={12} />
                    拖动
                  </span>
                </span>

                {note.kind === 'image' && (
                  <span
                    className={`ct-note-media ${note.thumbnail ? 'has-thumbnail' : ''}`}
                    aria-hidden="true"
                  >
                    {note.thumbnail ? (
                      <>
                        <img
                          className="ct-note-thumbnail"
                          src={note.thumbnail}
                          alt=""
                          draggable={false}
                        />
                        <span className="ct-note-media-badge">IMG</span>
                      </>
                    ) : (
                      <>
                        <span className="ct-note-media-glow" />
                        <span className="ct-note-media-badge">IMG</span>
                        <span className="ct-note-media-label">素材图片</span>
                      </>
                    )}
                  </span>
                )}
                {note.kind === 'video' && (
                  <span className="ct-note-media is-video" aria-hidden="true">
                    <span className="ct-note-media-glow" />
                    <span className="ct-note-play">
                      <CreatorIcon name="play" size={22} />
                    </span>
                    <span className="ct-note-media-badge">MP4</span>
                  </span>
                )}
                {note.kind === 'video' && note.sourcePath && onPreviewVideo && (
                  <button className="ct-btn ct-btn-sm" type="button" onClick={() => onPreviewVideo(note.id)}>预览视频</button>
                )}

                <span className="ct-note-title">{note.title}</span>
                {showBody && <div className="ct-note-body"><span>{note.content}</span></div>}
                {note.kind === 'link' && note.href && (
                  <span className="ct-note-link" title={note.href}>
                    <CreatorIcon name="link" size={13} />
                    <span>{note.href.replace(/^https?:\/\//, '')}</span>
                  </span>
                )}

                <span className="ct-material-placement">{placementLabel(note)}</span>

                <div className="ct-material-binding-row">
                  <button
                    type="button"
                    className="ct-material-binding-toggle"
                    aria-expanded={bindingOpen}
                    aria-controls={bindingOpen ? `material-bind-${note.id}` : undefined}
                    aria-label={`${note.title}：绑定平台（已绑定 ${note.boundPlatformIds.length} 个）`}
                    disabled={platforms.length === 0}
                    onClick={() => setOpenBindingId((current) => current === note.id ? null : note.id)}
                  >
                    <CreatorIcon name="link" size={13} />
                    <span>绑定平台</span>
                    {compactBindings.map((id) => <PlatformBrandIcon key={id} platform={id} />)}
                    {note.boundPlatformIds.length > compactBindings.length && <small>+{note.boundPlatformIds.length - compactBindings.length}</small>}
                  </button>
                </div>
                {bindingOpen && platforms.length > 0 && (
                  <div className="ct-material-bind ct-material-binding-grid" id={`material-bind-${note.id}`} role="group" aria-label="选择绑定平台">
                    {platforms.map(({ platform, displayName }) => {
                      const active = note.boundPlatformIds.includes(platform);
                      return (
                        <button
                          key={platform}
                          type="button"
                          className={active ? 'is-bound' : ''}
                          title={displayName}
                          aria-label={displayName}
                          aria-pressed={active}
                          onClick={() => onToggleBinding(note.id, platform)}
                        >
                          <PlatformBrandIcon platform={platform} />
                          {active && <CreatorIcon name="check" size={10} />}
                        </button>
                      );
                    })}
                  </div>
                )}

                {note.kind === 'image' && addressOpen && imageAddress && (
                  <div className="ct-material-address-panel" role="region" aria-label="图片完整地址">
                    <code className="ct-material-address-text" title={imageAddress}>
                      {imageAddress}
                    </code>
                    <button
                      type="button"
                      className="ct-material-address-copy"
                      onClick={() => void copyAddress(note.id, imageAddress)}
                    >
                      {copiedAddressId === note.id ? '已复制' : '复制'}
                    </button>
                  </div>
                )}

                <div className="ct-material-actions">
                  {note.kind === 'image' && (
                    <button
                      type="button"
                      className={`ct-text-btn ct-material-address-btn ${addressOpen ? 'is-active' : ''}`}
                      disabled={!imageAddress}
                      aria-expanded={imageAddress ? addressOpen : undefined}
                      title={imageAddress ? '查看或复制图片地址' : '暂无图片地址'}
                      onClick={() =>
                        setOpenAddressId((current) => (current === note.id ? null : note.id))
                      }
                    >
                      地址
                    </button>
                  )}
                  <button type="button" className="ct-text-btn" onClick={() => openEditForm(note)}>
                    编辑
                  </button>
                  <button type="button" className="ct-text-btn" onClick={() => onDeleteNote(note.id)}>
                    删除
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {platforms.length > 0 && onOpenEditor && (
        <div className="ct-material-footer">
          <button
            type="button"
            className="ct-text-btn"
            onClick={() => onOpenEditor(platforms[0].platform)}
          >
            去编辑
            <CreatorIcon name="arrow" size={13} />
          </button>
        </div>
      )}

      <span className="visually-hidden" aria-live="polite">
        {draggingId ? '已开始拖动便签' : ''}
      </span>
    </div>
  );
};
