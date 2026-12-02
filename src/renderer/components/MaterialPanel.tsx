import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  KNOWN_PLATFORM_IDS,
  PLATFORM_DISPLAY_NAMES,
  type MaterialNote,
  type MaterialNoteKind,
  type WorkspacePlatformCard
} from '../../shared/creator-contract';
import {
  accentForNoteKind,
  type NoteDragCancelEvent,
  type NoteDropResult
} from '../../shared/creator-prototype';
import { extractMaterialFacts } from '../../shared/fact-check';
import type { ImageAsset, PlatformId, ReleaseMaterial } from '../../shared/types';

interface DragLogEntry {
  id: string;
  kind: 'canvas' | 'platform' | 'cancel';
  summary: string;
  payloadJson: string;
  timestamp: string;
}

export type MaterialSection = 'note' | 'images';

interface MaterialPanelProps {
  section: MaterialSection;
  material: ReleaseMaterial;
  notes: MaterialNote[];
  openPlatforms: WorkspacePlatformCard[];
  busy: boolean;
  onUpdateMaterial: (next: ReleaseMaterial) => void;
  onCreateNote: (draft: { kind: MaterialNoteKind; title: string; content: string; url?: string }) => void;
  onDeleteNote: (noteId: string) => void;
  onClearNoteCanvasPosition: (noteId: string) => void;
  onToggleNotePlatformBinding: (note: MaterialNote, platformId: PlatformId) => void;
  onImportNote: () => void;
  onImportImages: () => void;
  onLoadDemo: () => void;
  onGenerateBoth: () => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatKindLabel(kind: MaterialNoteKind): string {
  switch (kind) {
    case 'link':
      return '链接';
    case 'image':
      return '图片';
    case 'video':
      return '视频';
    case 'text':
    default:
      return '文本';
  }
}

function getNoteExcerpt(note: MaterialNote): string {
  if (note.kind === 'link') {
    return note.content.trim() || note.url || '公开链接素材（抓取留给集成阶段）';
  }
  if (note.kind === 'image') {
    return note.sourcePath || note.content || note.title;
  }
  return note.content.trim() || note.title;
}

export const MaterialPanel: React.FC<MaterialPanelProps> = ({
  section,
  material,
  notes,
  openPlatforms,
  busy,
  onUpdateMaterial,
  onCreateNote,
  onDeleteNote,
  onClearNoteCanvasPosition,
  onToggleNotePlatformBinding,
  onImportNote,
  onImportImages,
  onLoadDemo,
  onGenerateBoth
}) => {
  const facts = useMemo(() => extractMaterialFacts(material.content), [material.content]);
  const [draggingNoteId, setDraggingNoteId] = useState<string | null>(null);
  const [dragLogs, setDragLogs] = useState<DragLogEntry[]>([]);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [newKind, setNewKind] = useState<MaterialNoteKind>('text');
  const [newTitle, setNewTitle] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newContent, setNewContent] = useState('');

  const dragSessionRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    started: boolean;
    note: MaterialNote;
  } | null>(null);

  const targetPlatforms = useMemo<PlatformId[]>(() => {
    const ids = openPlatforms.map((card) => card.platform);
    return ids.length > 0 ? ids : [...KNOWN_PLATFORM_IDS];
  }, [openPlatforms]);

  useEffect(() => {
    const offDrop = window.gaoChuangApi.onNoteDropped((res: NoteDropResult) => {
      dragSessionRef.current = null;
      setDraggingNoteId(null);
      const entry: DragLogEntry =
        res.kind === 'platform-card'
          ? {
              id: `drop_${Date.now()}`,
              kind: 'platform',
              summary: `绑定至平台 · ${res.noteTitle} (${res.noteId})`,
              payloadJson: JSON.stringify(res.output),
              timestamp: res.timestamp
            }
          : {
              id: `drop_${Date.now()}`,
              kind: 'canvas',
              summary: `放置至画布 · ${res.noteTitle} (${res.noteId})`,
              payloadJson: JSON.stringify(res.output),
              timestamp: res.timestamp
            };
      setDragLogs((prev) => [entry, ...prev].slice(0, 5));
      setLiveAnnouncement(`${entry.summary}，输出 ${entry.payloadJson}`);
    });

    const offCancel = window.gaoChuangApi.onNoteDragCancelled((ev: NoteDragCancelEvent) => {
      dragSessionRef.current = null;
      setDraggingNoteId(null);
      const entry: DragLogEntry = {
        id: `cancel_${Date.now()}`,
        kind: 'cancel',
        summary: `已取消 (${ev.reason}) · ${ev.noteTitle}`,
        payloadJson: JSON.stringify({ cancelled: true, reason: ev.reason }),
        timestamp: ev.timestamp
      };
      setDragLogs((prev) => [entry, ...prev].slice(0, 5));
      setLiveAnnouncement(`便签拖放已取消，原因 ${ev.reason}`);
    });

    return () => {
      offDrop();
      offCancel();
    };
  }, []);

  const handleNotePointerDown = (e: React.PointerEvent<HTMLDivElement>, note: MaterialNote) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest('button, input, a')) {
      return;
    }
    e.preventDefault();
    dragSessionRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      started: false,
      note
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Fallback gracefully if pointer capture unavailable
    }
  };

  const handleNotePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;

    const pointer = {
      contentX: Math.round(e.clientX),
      contentY: Math.round(e.clientY + 36)
    };

    if (e.buttons === 0) {
      const wasStarted = session.started;
      dragSessionRef.current = null;
      setDraggingNoteId(null);
      if (wasStarted) {
        window.gaoChuangApi.endNoteDrag(pointer);
      }
      return;
    }

    if (!session.started) {
      const dist = Math.hypot(e.clientX - session.startX, e.clientY - session.startY);
      if (dist < 4) return;
      session.started = true;
      setDraggingNoteId(session.note.id);
      window.gaoChuangApi.startNoteDrag({
        noteId: session.note.id,
        title: session.note.title,
        kind: session.note.kind,
        excerpt: getNoteExcerpt(session.note),
        accent: accentForNoteKind(session.note.kind),
        ...pointer
      });
      return;
    }

    window.gaoChuangApi.updateNoteDrag(pointer);
  };

  const handleNotePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    const wasStarted = session.started;
    const pointer = {
      contentX: Math.round(e.clientX),
      contentY: Math.round(e.clientY + 36)
    };
    dragSessionRef.current = null;
    setDraggingNoteId(null);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
    if (wasStarted) {
      window.gaoChuangApi.endNoteDrag(pointer);
    }
  };

  const handleNotePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    // Once handed off to main/dragOverlayView (session.started === true), Chromium may fire
    // pointercancel on dockView when dragOverlayView mounts on top; let dragOverlayView and
    // main-process Esc/blur/mouseup handlers own completion & cancellation instead of aborting prematurely.
    if (!session.started) {
      dragSessionRef.current = null;
      setDraggingNoteId(null);
    }
  };

  const handleNoteLostPointerCapture = (e: React.PointerEvent<HTMLDivElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    if (e.buttons === 0) {
      const wasStarted = session.started;
      dragSessionRef.current = null;
      setDraggingNoteId(null);
      if (wasStarted) {
        window.gaoChuangApi.endNoteDrag();
      }
    }
  };

  const handleCreateNoteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() && !newContent.trim() && !newUrl.trim()) return;
    onCreateNote({
      kind: newKind,
      title: newTitle.trim() || (newKind === 'link' ? newUrl.trim().slice(0, 28) : '新建便签'),
      content: newContent.trim(),
      ...(newKind === 'link' ? { url: newUrl.trim() } : {})
    });
    setNewTitle('');
    setNewUrl('');
    setNewContent('');
    setShowAddForm(false);
  };

  const stickyNotesTray = (
    <section className="panel-card note-drag-tray" aria-label="持久化素材便签与跨视图拖放">
      <div className="panel-title-row">
        <h3 className="panel-title">素材便签（{notes.length}）</h3>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <span className="badge">不写官方页</span>
          <button
            type="button"
            className="btn btn-xs"
            aria-expanded={showAddForm}
            onClick={() => setShowAddForm((prev) => !prev)}
          >
            {showAddForm ? '收起' : '+ 新建'}
          </button>
        </div>
      </div>

      <p className="hint-text">
        拖到空白画布持久化坐标，拖到真实卡片追加多目标平台绑定（绑定不移动画布坐标，且绝不写入官网）。
      </p>

      {showAddForm && (
        <form className="note-add-form" onSubmit={handleCreateNoteSubmit}>
          <div className="note-kind-row" role="group" aria-label="选择素材类型">
            {(['text', 'link', 'video'] as MaterialNoteKind[]).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={newKind === k}
                className={`btn btn-xs ${newKind === k ? 'btn-primary' : ''}`}
                onClick={() => setNewKind(k)}
              >
                {formatKindLabel(k)}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-xs"
              onClick={onImportImages}
              title="导入本地图片文件并自动生成图片素材便签"
            >
              + 导入图片
            </button>
          </div>
          <div className="field">
            <label htmlFor="new-note-title" className="visually-hidden">便签标题</label>
            <input
              id="new-note-title"
              name="noteTitle"
              className="input"
              type="text"
              value={newTitle}
              placeholder={`输入${formatKindLabel(newKind)}便签标题...`}
              onChange={(e) => setNewTitle(e.target.value)}
            />
          </div>
          {newKind === 'link' && (
            <div className="field">
              <label htmlFor="new-note-url" className="visually-hidden">公开链接地址</label>
              <input
                id="new-note-url"
                name="noteUrl"
                className="input"
                type="url"
                value={newUrl}
                placeholder="https://example.com/...（公开链接读取留给集成）"
                onChange={(e) => setNewUrl(e.target.value)}
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="new-note-content" className="visually-hidden">便签内容</label>
            <textarea
              id="new-note-content"
              name="noteContent"
              className="textarea"
              rows={2}
              value={newContent}
              placeholder={
                newKind === 'video'
                  ? '输入视频摘要、时间点或脚本备注...'
                  : '输入正文、要点或命令说明...'
              }
              onChange={(e) => setNewContent(e.target.value)}
            />
          </div>
          <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-xs" onClick={() => setShowAddForm(false)}>
              取消
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-xs"
              disabled={!newTitle.trim() && !newContent.trim() && !newUrl.trim()}
            >
              保存便签
            </button>
          </div>
        </form>
      )}

      {notes.length === 0 ? (
        <div className="notice-box">
          暂无持久化素材便签。点击右上角「+ 新建」添加文本/链接/视频便签，或点击下方「加载示例素材」自动生成真实素材便签。
        </div>
      ) : (
        <div className="sticky-note-list">
          {notes.map((note) => {
            const accent = accentForNoteKind(note.kind);
            const excerpt = getNoteExcerpt(note);
            return (
              <div
                key={note.id}
                data-note-id={note.id}
                role="group"
                aria-label={`可拖拽素材便签：${note.title}`}
                className={`sticky-note-card accent-${accent} ${draggingNoteId === note.id ? 'is-dragging' : ''}`}
                onPointerDown={(e) => handleNotePointerDown(e, note)}
                onPointerMove={handleNotePointerMove}
                onPointerUp={handleNotePointerUp}
                onPointerCancel={handleNotePointerCancel}
                onLostPointerCapture={handleNoteLostPointerCapture}
              >
                <div className="sticky-note-head">
                  <span className="sticky-note-title" title={note.id}>{note.title}</span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <span className="sticky-note-tag">{formatKindLabel(note.kind)}</span>
                    <button
                      type="button"
                      className="sticky-note-icon-btn"
                      aria-label={`删除便签 ${note.title}`}
                      title="删除该素材便签"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => onDeleteNote(note.id)}
                    >
                      ×
                    </button>
                  </div>
                </div>
                <div className="sticky-note-excerpt">{excerpt}</div>
                <div className="sticky-note-meta-bar">
                  <div className="sticky-note-bind-row">
                    {targetPlatforms.map((pid) => {
                      const bound = note.boundPlatformIds.includes(pid);
                      return (
                        <button
                          key={pid}
                          type="button"
                          aria-pressed={bound}
                          className={`note-bind-pill platform-${pid} ${bound ? 'is-bound' : ''}`}
                          title={
                            bound
                              ? `已绑定至 ${PLATFORM_DISPLAY_NAMES[pid]}，点击取消绑定（不移动画布位置）`
                              : `绑定至 ${PLATFORM_DISPLAY_NAMES[pid]}（不移动画布位置）`
                          }
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => onToggleNotePlatformBinding(note, pid)}
                        >
                          {bound ? '✓ ' : '+ '}
                          {PLATFORM_DISPLAY_NAMES[pid]}
                        </button>
                      );
                    })}
                  </div>
                  {note.canvasPosition && (
                    <div className="sticky-note-pos-chip">
                      <span>
                        ({note.canvasPosition.canvasX}, {note.canvasPosition.canvasY})
                      </span>
                      <button
                        type="button"
                        className="sticky-note-icon-btn"
                        aria-label={`将 ${note.title} 移回托盘`}
                        title="移回托盘（保留平台绑定）"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => onClearNoteCanvasPosition(note.id)}
                      >
                        ↩
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {dragLogs.length > 0 && (
        <div className="drop-log-box" aria-label="最近拖放命中结果">
          <div className="drop-log-head">
            <span>最近命中输出</span>
            <button type="button" className="btn btn-xs" onClick={() => setDragLogs([])}>
              清空
            </button>
          </div>
          {dragLogs.map((log) => (
            <div key={log.id} className={`drop-log-row kind-${log.kind}`}>
              <div className="drop-log-summary">{log.summary}</div>
              <code className="drop-log-json">{log.payloadJson}</code>
            </div>
          ))}
        </div>
      )}
      <div className="visually-hidden" aria-live="polite">
        {liveAnnouncement}
      </div>
    </section>
  );

  const moveImage = (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= material.images.length) return;
    const copy = [...material.images];
    const [picked] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, picked);
    onUpdateMaterial({ ...material, images: copy });
  };

  const removeImage = (id: string) => {
    onUpdateMaterial({
      ...material,
      images: material.images.filter((img) => img.id !== id)
    });
  };

  const canGenerate = material.content.trim().length >= 10 || notes.length > 0;

  if (section === 'images') {
    return (
      <>
        {stickyNotesTray}
        <section className="panel-card">
          <div className="panel-title-row">
            <h2 className="panel-title">配图素材（{material.images.length} / 9）</h2>
            <button
              type="button"
              className="btn btn-xs"
              disabled={busy}
              onClick={onLoadDemo}
              title="载入内置的《稿窗 v0.1.0》发布说明与 2 张示例截图"
            >
              加载示例素材
            </button>
          </div>
          <p className="hint-text">支持导入 1–9 张产品截图，按顺序用于小红书图文上传与 CSDN 教程插图。</p>
          <div className="btn-row">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={onImportImages}>
              导入配图/截图
            </button>
          </div>
        </section>

        <section className="panel-card">
          <div className="panel-title-row">
            <h3 className="panel-title">已导入配图</h3>
            <span className="hint-text">支持调整顺序与移除</span>
          </div>

          {material.images.length === 0 ? (
            <div className="notice-box">
              尚未导入截图。小红书图文流程至少需要 1 张图片，可点击上方「导入配图/截图」或「加载示例素材」。
            </div>
          ) : (
            <div className="image-list">
              {material.images.map((img: ImageAsset, idx: number) => (
                <div key={img.id} className="image-tile">
                  {img.previewDataUrl ? (
                    <img src={img.previewDataUrl} alt={img.name} />
                  ) : (
                    <div style={{ height: 82, display: 'grid', placeItems: 'center', color: 'var(--text-muted)' }}>
                      无缩略图
                    </div>
                  )}
                  <div className="image-tile-meta">
                    <div className="image-tile-name" title={img.path}>
                      {idx + 1}. {img.name}
                    </div>
                    <div className="hint-text">
                      {img.width && img.height ? `${img.width}×${img.height} · ` : ''}
                      {formatSize(img.sizeBytes)}
                    </div>
                    <div className="btn-row">
                      <button
                        type="button"
                        className="btn btn-xs"
                        disabled={idx === 0}
                        onClick={() => moveImage(idx, -1)}
                        aria-label={`前移 ${img.name}`}
                      >
                        ←
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs"
                        disabled={idx === material.images.length - 1}
                        onClick={() => moveImage(idx, 1)}
                        aria-label={`后移 ${img.name}`}
                      >
                        →
                      </button>
                      <button
                        type="button"
                        className="btn btn-xs btn-danger-outline"
                        onClick={() => removeImage(img.id)}
                        aria-label={`移除 ${img.name}`}
                      >
                        删
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </>
    );
  }

  return (
    <>
      {stickyNotesTray}
      <section className="panel-card">
        <div className="panel-title-row">
          <h2 className="panel-title">导入真实发布说明</h2>
          <button
            type="button"
            className="btn btn-xs"
            disabled={busy}
            onClick={onLoadDemo}
            title="载入内置的《稿窗 v0.1.0》发布说明与 2 张示例截图"
          >
            加载示例素材
          </button>
        </div>
        <p className="hint-text">
          支持导入本地 `.md` / `.txt` 发布说明，也可直接在下方粘贴或修改。
        </p>
        <div className="btn-row">
          <button type="button" className="btn" disabled={busy} onClick={onImportNote}>
            导入发布说明
          </button>
        </div>
        {material.sourcePath && (
          <div className="hint-text" title={material.sourcePath}>
            来源文件：{material.sourcePath.split(/[\\/]/).slice(-2).join('/')}
          </div>
        )}
      </section>

      <section className="panel-card">
        <div className="field">
          <label htmlFor="material-title">素材标题</label>
          <input
            id="material-title"
            className="input"
            type="text"
            value={material.title}
            placeholder="例如：稿窗 v0.1.0 预览版发布说明"
            onChange={(e) => onUpdateMaterial({ ...material, title: e.target.value })}
          />
        </div>

        <div className="field">
          <div className="field-label-row">
            <label htmlFor="material-content">发布说明正文（Markdown / 纯文本）</label>
            <span className="hint-text">{Array.from(material.content).length} 字</span>
          </div>
          <textarea
            id="material-content"
            className="textarea mono"
            rows={8}
            value={material.content}
            placeholder="在此粘贴或导入真实产品发布说明（包含版本号、核心改动、命令与限制条件）..."
            onChange={(e) => onUpdateMaterial({ ...material, content: e.target.value })}
          />
        </div>
      </section>

      <details className="disclosure" open={facts.versions.length > 0 || facts.commands.length > 0}>
        <summary>
          已提取事实锚点（版本 {facts.versions.length} · 命令 {facts.commands.length} · 限制 {facts.constraints.length}）
        </summary>
        {facts.versions.length === 0 && facts.commands.length === 0 && facts.constraints.length === 0 ? (
          <p className="hint-text">输入包含版本号、代码块命令或限制说明的文本后，此处自动列出需在改写中保留的事实。</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {facts.versions.length > 0 && (
              <div>
                <div className="hint-text" style={{ marginBottom: 3 }}>版本号与环境：</div>
                <div className="chip-wrap">
                  {facts.versions.map((v) => (
                    <span key={v} className="chip">{v}</span>
                  ))}
                </div>
              </div>
            )}
            {facts.commands.length > 0 && (
              <div>
                <div className="hint-text" style={{ marginBottom: 3 }}>命令行：</div>
                <div className="chip-wrap">
                  {facts.commands.map((c) => (
                    <span key={c} className="chip" style={{ fontFamily: 'Consolas, monospace' }}>{c}</span>
                  ))}
                </div>
              </div>
            )}
            {facts.constraints.length > 0 && (
              <div>
                <div className="hint-text" style={{ marginBottom: 3 }}>适用条件与限制：</div>
                <ul style={{ margin: '2px 0 0 16px', padding: 0, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  {facts.constraints.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </details>

      <section className="panel-card subtle">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !canGenerate}
          onClick={onGenerateBoth}
          style={{ width: '100%', padding: '9px 12px' }}
        >
          {busy ? '正在生成所选平台初稿...' : '生成已打开平台初稿 →'}
        </button>
        {!canGenerate && (
          <p className="hint-text">请先导入/输入发布说明，或添加至少一条素材便签。</p>
        )}
      </section>
    </>
  );
};
