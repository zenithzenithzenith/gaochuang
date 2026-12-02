import { CreatorIcon } from './Icon';
import type { StickyNote } from './types';

interface StickyNoteCardProps {
  note: StickyNote;
  bound?: boolean;
  onToggle?: () => void;
  readOnly?: boolean;
}

function noteIcon(kind: StickyNote['kind']) {
  switch (kind) {
    case 'link':
      return 'link';
    case 'image':
      return 'image';
    case 'video':
      return 'video';
    case 'text':
    default:
      return 'text';
  }
}

export const StickyNoteCard = ({ note, bound = false, onToggle, readOnly = false }: StickyNoteCardProps) => {
  const interactive = typeof onToggle === 'function' && !readOnly;
  const className = [
    'ct-note',
    `tone-${note.tone}`,
    `kind-${note.kind}`,
    bound ? 'is-bound' : '',
    interactive ? 'is-interactive' : ''
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      <span className="ct-note-pin" aria-hidden="true" />
      <span className="ct-note-head">
        <span className="ct-note-kind">
          <CreatorIcon name={noteIcon(note.kind)} size={14} />
          <span>{note.meta || note.kind}</span>
        </span>
        {interactive && (
          <span className={`ct-note-check ${bound ? 'is-on' : ''}`} aria-hidden="true">
            <CreatorIcon name="check" size={12} />
          </span>
        )}
      </span>

      {note.kind === 'image' && (
        <span className="ct-note-media" aria-hidden="true">
          <span className="ct-note-media-glow" />
          <span className="ct-note-media-badge">PNG</span>
          <span className="ct-note-media-label">稿件截图</span>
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

      <span className="ct-note-title">{note.title}</span>
      {note.body && <span className="ct-note-body">{note.body}</span>}
      {note.kind === 'link' && note.href && (
        <span className="ct-note-link" title={note.href}>
          <CreatorIcon name="link" size={13} />
          <span>{note.href.replace(/^https?:\/\//, '')}</span>
        </span>
      )}
    </>
  );

  if (interactive) {
    return (
      <button
        type="button"
        className={className}
        aria-pressed={bound}
        aria-label={`${bound ? '取消绑定' : '绑定'}素材：${note.title}`}
        onClick={onToggle}
      >
        {content}
      </button>
    );
  }

  return <div className={className}>{content}</div>;
};
