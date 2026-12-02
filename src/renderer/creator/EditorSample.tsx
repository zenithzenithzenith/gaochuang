import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { CreatorIcon } from './Icon';
import { StickyNoteCard } from './StickyNoteCard';
import type { PlatformDefinition, PlatformEdit, StickyNote } from './types';

interface EditorSampleProps {
  platforms: PlatformDefinition[];
  edits: Record<'xhs' | 'csdn', PlatformEdit>;
  notes: StickyNote[];
  onUpdateEdit: (platformId: PlatformEdit['platformId'], next: PlatformEdit) => void;
  onOpenWorkspace: () => void;
  onOpenVersions: () => void;
}

interface PlatformEditCardProps {
  platform: PlatformDefinition;
  edit: PlatformEdit;
  notes: StickyNote[];
  open: boolean;
  onToggleOpen: () => void;
  onUpdate: (next: PlatformEdit) => void;
  onPreview: () => void;
  onOpenVersions: () => void;
}

function formatSampleNow(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

const PlatformEditCard = ({
  platform,
  edit,
  notes,
  open,
  onToggleOpen,
  onUpdate,
  onPreview,
  onOpenVersions
}: PlatformEditCardProps) => {
  const [topicInput, setTopicInput] = useState('');
  const titleLength = Array.from(edit.title).length;
  const titleOverLimit = platform.id === 'xhs' && titleLength > 20;
  const reviewed = Boolean(edit.reviewedAt);
  const paragraphs = edit.body
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  const patch = (partial: Partial<PlatformEdit>) => {
    onUpdate({ ...edit, ...partial, updatedAt: formatSampleNow() });
  };

  const addTopic = () => {
    const clean = topicInput.replace(/^#+/, '').trim();
    if (!clean || edit.topics.includes(clean)) {
      setTopicInput('');
      return;
    }
    patch({ topics: [...edit.topics, clean] });
    setTopicInput('');
  };

  const removeTopic = (topic: string) => {
    patch({ topics: edit.topics.filter((candidate) => candidate !== topic) });
  };

  const toggleNote = (noteId: string) => {
    const bound = edit.noteIds.includes(noteId);
    patch({
      noteIds: bound ? edit.noteIds.filter((id) => id !== noteId) : [...edit.noteIds, noteId]
    });
  };

  return (
    <section
      className={`ct-edit-card ${open ? 'is-open' : ''}`}
      style={
        {
          '--platform-accent': platform.accent,
          '--platform-soft': platform.soft
        } as CSSProperties
      }
    >
      <header className="ct-edit-head">
        <button
          type="button"
          className="ct-edit-toggle"
          aria-expanded={open}
          aria-controls={`edit-panel-${platform.id}`}
          onClick={onToggleOpen}
        >
          <span className="ct-platform-mark">{platform.shortName}</span>
          <span className="ct-edit-head-copy">
            <span className="ct-edit-title-line">
              <strong>{platform.name}</strong>
              <span className="ct-soft-pill">{platform.role}</span>
            </span>
            <span className="ct-edit-subline">
              {edit.title || '尚未创建稿件'} · {Array.from(edit.body).length} 字 · {edit.topics.length} 个话题
            </span>
          </span>
          <span className={`ct-status-pill ${reviewed ? 'is-ok' : 'is-warn'}`}>
            <span className="ct-status-dot" aria-hidden="true" />
            {reviewed ? '已审' : '待审'}
          </span>
          <span className="ct-chevron" aria-hidden="true">
            <CreatorIcon name="arrow" size={15} />
          </span>
        </button>

        <button
          type="button"
          className="ct-btn ct-btn-ghost ct-btn-sm ct-preview-trigger"
          disabled={!reviewed}
          title={reviewed ? `预览${platform.name}已审稿件` : '完成核对后可预览已审稿件'}
          onClick={onPreview}
        >
          预览已审稿件
        </button>
      </header>

      {open && (
        <div id={`edit-panel-${platform.id}`} className="ct-edit-body">
          <div className="ct-edit-columns">
            <div className="ct-edit-main">
              <label className="ct-field">
                <span className="ct-field-label">
                  <span>{platform.id === 'xhs' ? '小红书标题（单行 ≤ 20 字）' : 'CSDN 文章标题'}</span>
                  <span className={`ct-char-count ${titleOverLimit ? 'is-over' : ''}`}>
                    {titleLength}
                    {platform.id === 'xhs' ? ' / 20' : ' 字'}
                  </span>
                </span>
                <input
                  className={`ct-input ${titleOverLimit ? 'is-invalid' : ''}`}
                  value={edit.title}
                  aria-invalid={titleOverLimit}
                  onChange={(event) => patch({ title: event.target.value })}
                />
                {titleOverLimit && (
                  <span className="ct-field-error">标题超出 20 字，填入平台前需要精简。</span>
                )}
              </label>

              <label className="ct-field">
                <span className="ct-field-label">
                  <span>{platform.id === 'xhs' ? '正文' : 'CSDN Markdown 正文'}</span>
                  <span className="ct-char-count">
                    {Array.from(edit.body).length} 字 · {paragraphs.length} 段
                  </span>
                </span>
                <textarea
                  className={`ct-textarea ${platform.id === 'csdn' ? 'is-mono' : ''}`}
                  rows={platform.id === 'xhs' ? 7 : 9}
                  value={edit.body}
                  onChange={(event) => patch({ body: event.target.value })}
                />
              </label>

              <div className="ct-field">
                <span className="ct-field-label">
                  <span>话题标签（{edit.topics.length}）</span>
                  <span className="ct-char-count">点击 × 移除</span>
                </span>
                <div className="ct-topic-row">
                  {edit.topics.map((topic) => (
                    <span key={topic} className="ct-topic-chip">
                      #{topic}
                      <button
                        type="button"
                        aria-label={`移除话题 ${topic}`}
                        onClick={() => removeTopic(topic)}
                      >
                        <CreatorIcon name="close" size={11} />
                      </button>
                    </span>
                  ))}
                  <span className="ct-topic-add">
                    <input
                      className="ct-topic-input"
                      value={topicInput}
                      placeholder="输入话题后回车"
                      onChange={(event) => setTopicInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                          addTopic();
                        }
                      }}
                    />
                    <button type="button" className="ct-icon-btn" aria-label="添加话题" onClick={addTopic}>
                      <CreatorIcon name="plus" size={13} />
                    </button>
                  </span>
                </div>
              </div>
            </div>

            <aside className="ct-edit-notes">
              <div className="ct-notes-head">
                <div>
                  <h4>素材便签</h4>
                  <p>点击便签绑定到当前稿件；文字、链接、图片和视频都可复用。</p>
                </div>
                <span className="ct-count-badge">{edit.noteIds.length} 已绑定</span>
              </div>
              <div className="ct-note-grid">
                {notes.map((note) => (
                  <StickyNoteCard
                    key={note.id}
                    note={note}
                    bound={edit.noteIds.includes(note.id)}
                    onToggle={() => toggleNote(note.id)}
                  />
                ))}
              </div>
            </aside>
          </div>

          <footer className="ct-edit-foot">
            <span>最近更新 {edit.updatedAt}{reviewed ? ` · 已审于 ${edit.reviewedAt}` : ''}</span>
            <div className="ct-inline-actions">
              <button type="button" className="ct-text-btn" onClick={onOpenVersions}>
                核对与版本
                <CreatorIcon name="arrow" size={13} />
              </button>
              <button type="button" className="ct-btn ct-btn-soft ct-btn-sm" onClick={onPreview} disabled={!reviewed}>
                <CreatorIcon name="check" size={14} />
                预览已审稿件
              </button>
            </div>
          </footer>
        </div>
      )}
    </section>
  );
};

export const EditorSample = ({
  platforms,
  edits,
  notes,
  onUpdateEdit,
  onOpenWorkspace,
  onOpenVersions
}: EditorSampleProps) => {
  const [openIds, setOpenIds] = useState<string[]>(platforms.map((platform) => platform.id));
  const [previewId, setPreviewId] = useState<PlatformEdit['platformId'] | null>(null);

  useEffect(() => {
    setOpenIds((previous) => {
      const next = previous.filter((id) => platforms.some((platform) => platform.id === id));
      platforms.forEach((platform) => {
        if (!next.includes(platform.id)) next.push(platform.id);
      });
      return next;
    });
  }, [platforms]);

  useEffect(() => {
    if (previewId && !platforms.some((platform) => platform.id === previewId)) {
      setPreviewId(null);
    }
  }, [platforms, previewId]);

  useEffect(() => {
    if (!previewId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPreviewId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewId]);

  const previewPlatform = platforms.find((platform) => platform.id === previewId);
  const previewEdit = previewId ? edits[previewId] : null;
  const previewNotes = previewEdit ? notes.filter((note) => previewEdit.noteIds.includes(note.id)) : [];
  const reviewedCount = platforms.filter((platform) => edits[platform.id].reviewedAt).length;

  return (
    <div className="ct-editor">
      <div className="ct-editor-summary">
        <div>
          <span className="ct-eyebrow">分平台稿件</span>
          <h2>
            {platforms.length === 0
              ? '没有可编辑的平台'
              : `${platforms.length} 个平台 · ${reviewedCount} 份已审稿件`}
          </h2>
        </div>
        <p>每个平台独立折叠、独立修改。便签素材可以跨平台复用，已审稿件随时预览。</p>
      </div>

      {platforms.length === 0 ? (
        <div className="ct-empty-panel">
          <span className="ct-empty-icon">
            <CreatorIcon name="editor" size={28} />
          </span>
          <h3>编辑卡片随工作区平台列表渲染</h3>
          <p>现在平台数为 0。回到工作区加入平台后，这里会自动出现对应稿件。</p>
          <button type="button" className="ct-btn ct-btn-primary" onClick={onOpenWorkspace}>
            <CreatorIcon name="workspace" size={15} />
            去模拟工作区
          </button>
        </div>
      ) : (
        <div className="ct-edit-list">
          {platforms.map((platform) => (
            <PlatformEditCard
              key={platform.id}
              platform={platform}
              edit={edits[platform.id]}
              notes={notes}
              open={openIds.includes(platform.id)}
              onToggleOpen={() =>
                setOpenIds((previous) =>
                  previous.includes(platform.id)
                    ? previous.filter((id) => id !== platform.id)
                    : [...previous, platform.id]
                )
              }
              onUpdate={(next) => onUpdateEdit(platform.id, next)}
              onPreview={() => setPreviewId(platform.id)}
              onOpenVersions={onOpenVersions}
            />
          ))}
        </div>
      )}

      {previewPlatform && previewEdit && (
        <div className="ct-preview-backdrop" role="presentation" onMouseDown={() => setPreviewId(null)}>
          <article
            className="ct-preview-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={`${previewPlatform.name}已审稿件预览`}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="ct-preview-head">
              <div>
                <span className="ct-eyebrow">已审稿件 · 只读预览</span>
                <h2>{previewPlatform.name}</h2>
              </div>
              <button
                type="button"
                className="ct-icon-btn"
                aria-label="关闭预览"
                onClick={() => setPreviewId(null)}
              >
                <CreatorIcon name="close" size={16} />
              </button>
            </header>

            <div className="ct-preview-scroll">
              <span className="ct-review-stamp">已核对 {previewEdit.reviewedAt}</span>
              <h1>{previewEdit.title}</h1>
              <div className="ct-preview-meta">
                <span>{previewPlatform.handle}</span>
                <span>{Array.from(previewEdit.body).length} 字</span>
                <span>{previewEdit.topics.length} 个话题</span>
              </div>
              <div className="ct-preview-body">
                {previewEdit.body
                  .replace(/\r\n/g, '\n')
                  .split(/\n\s*\n/)
                  .filter(Boolean)
                  .map((paragraph, index) => (
                    <p key={index}>{paragraph}</p>
                  ))}
              </div>
              <div className="ct-topic-row ct-preview-topics">
                {previewEdit.topics.map((topic) => (
                  <span key={topic} className="ct-topic-chip">
                    #{topic}
                  </span>
                ))}
              </div>
              <h3 className="ct-preview-notes-title">随稿素材（{previewNotes.length}）</h3>
              <div className="ct-note-grid">
                {previewNotes.map((note) => (
                  <StickyNoteCard key={note.id} note={note} readOnly />
                ))}
              </div>
            </div>
          </article>
        </div>
      )}
    </div>
  );
};
