import { getNotePaperSheetCount } from '../../../shared/creator-contract';
import { MaterialPaperLayers } from '../../components/MaterialPaperLayers';
import { CreatorIcon } from '../Icon';
import type { WorkbenchNote, WorkbenchNoteKind } from './types';
import './material-preview-card.css';

export interface MaterialPreviewCardProps {
  note: WorkbenchNote;
  selected: boolean;
  onToggle: () => void;
  appearance?: 'mini' | 'paper';
  className?: string;
}

function kindLabel(kind: WorkbenchNoteKind): string {
  if (kind === 'link') return '链接';
  if (kind === 'image') return '图片';
  if (kind === 'video') return '视频';
  return '文字';
}

function formatLinkHost(href: string | null): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.hostname.replace(/^www\./, '') || trimmed;
  } catch {
    return trimmed.replace(/^https?:\/\//, '').split('/')[0] || trimmed;
  }
}

export const MaterialPreviewCard = ({
  note,
  selected,
  onToggle,
  appearance = 'mini',
  className = ''
}: MaterialPreviewCardProps) => {
  const host = note.kind === 'link' ? formatLinkHost(note.href) : null;
  const tooltip = host ? `${note.title} · ${host}` : note.title;
  const hasThumbnail = Boolean(note.thumbnail);
  const isPaper = appearance === 'paper' && (note.kind === 'text' || note.kind === 'link');
  const excerpt = note.content || note.href || '';

  return (
    <button
      type="button"
      className={`ct-material-mini tone-${note.tone} kind-${note.kind} ${
        selected ? 'is-selected' : ''
      } ${hasThumbnail ? 'has-thumb' : ''} ${isPaper ? 'is-paper-preview' : ''} ${className}`.trim()}
      aria-pressed={selected}
      aria-label={`${note.title}（${kindLabel(note.kind)}）${selected ? '，已关联' : ''}`}
      title={tooltip}
      onClick={onToggle}
    >
      {isPaper ? (
        <span className="canvas-paper-scene" data-paper-tone={note.paperTone ?? (note.kind === 'link' ? 'blue' : 'rose')} aria-hidden="true">
          <span className="canvas-paper-stack">
            <MaterialPaperLayers sheets={getNotePaperSheetCount(excerpt)} />
            <span className="canvas-paper-front">
              <span className="ct-paper-preview-title">
                <CreatorIcon name={note.kind === 'link' ? 'link' : 'text'} size={11} />
                <span>{note.title}</span>
              </span>
              {excerpt && <span className="ct-paper-preview-excerpt">{excerpt}</span>}
            </span>
          </span>
        </span>
      ) : note.kind === 'text' ? (
        <span className="ct-material-mini-notebook" aria-hidden="true">
          <span className="ct-material-mini-spine" />
          <span className="ct-material-mini-cover">
            <CreatorIcon name="text" size={11} />
            <span>文字</span>
          </span>
          <span className="ct-material-mini-paper">
            <span className="ct-material-mini-title">{note.title}</span>
          </span>
        </span>
      ) : hasThumbnail ? (
        <>
          <img
            className="ct-material-mini-img"
            src={note.thumbnail}
            alt=""
            draggable={false}
          />
          {note.kind === 'video' && (
            <span className="ct-material-mini-play" aria-hidden="true">
              <CreatorIcon name="play" size={15} />
            </span>
          )}
          {note.kind !== 'image' && (
            <span className="ct-material-mini-badge" aria-hidden="true">
              {note.kind === 'video' ? 'MP4' : 'URL'}
            </span>
          )}
          <span className="ct-material-mini-scrim" aria-hidden="true">
            <span className="ct-material-mini-title">{note.title}</span>
          </span>
        </>
      ) : (
        <span className={`ct-material-mini-placeholder is-${note.kind}`} aria-hidden="true">
          <span className="ct-material-mini-badge">
            {note.kind === 'video' ? 'MP4' : note.kind === 'link' ? 'URL' : 'IMG'}
          </span>
          <span className="ct-material-mini-placeholder-icon">
            <CreatorIcon
              name={note.kind === 'video' ? 'play' : note.kind === 'link' ? 'link' : 'image'}
              size={17}
            />
          </span>
          <span className="ct-material-mini-title">{note.title}</span>
          {host && <span className="ct-material-mini-sub">{host}</span>}
        </span>
      )}

      <span className="ct-material-mini-check" aria-hidden="true">
        <CreatorIcon name={selected ? 'check' : 'plus'} size={10} />
      </span>
    </button>
  );
};
