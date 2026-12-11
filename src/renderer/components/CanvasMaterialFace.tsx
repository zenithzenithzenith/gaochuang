import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  getNotePaperSheetCount,
  NOTE_PAPER_TONES,
  PLATFORM_DISPLAY_NAMES,
  type MaterialNote,
  type NotePaperTone
} from '../../shared/creator-contract';
import type { ImageAsset } from '../../shared/types';

const TONE_LABELS: Record<NotePaperTone, string> = {
  rose: '樱粉', amber: '奶油黄', mint: '薄荷绿', blue: '雾蓝', lilac: '浅紫'
};

interface Props {
  note: MaterialNote;
  image?: ImageAsset;
  width: number;
  height: number;
  scale: number;
  contentZoom: number;
  onChangeTone: (tone: NotePaperTone) => void;
  onReturn: () => void;
}

export function CanvasMaterialFace({ note, image, width, height, scale, contentZoom, onChangeTone, onReturn }: Props) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [video, setVideo] = useState<{ id: string; url: string } | null>(null);
  const [mediaSize, setMediaSize] = useState<{ source: string; ratio: number } | null>(null);
  const toneButton = useRef<HTMLButtonElement>(null);
  const paletteRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (note.kind !== 'video') return;
    let active = true;
    void window.gaoChuangApi.getVideoPreviewUrl(note.id).then((result) => {
      if (active) setVideo(result.ok && result.url ? { id: note.id, url: result.url } : null);
    }).catch(() => { if (active) setVideo(null); });
    return () => { active = false; };
  }, [note.id, note.kind, note.sourcePath]);

  useEffect(() => {
    if (!paletteOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !paletteRef.current?.contains(event.target)) setPaletteOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside, true);
    return () => document.removeEventListener('pointerdown', closeOutside, true);
  }, [paletteOpen]);

  const isMedia = note.kind === 'image' || note.kind === 'video';
  const closeLabel = `移回托盘：${note.title}`;
  const returnButton = (
    <button type="button" className="canvas-sticky-close" title="移回素材托盘（保留内容和绑定）"
      aria-label={closeLabel} onClick={onReturn}>×</button>
  );

  if (isMedia) {
    const videoUrl = video?.id === note.id ? video.url : null;
    const source = (note.kind === 'image' ? image?.previewDataUrl : videoUrl) ?? '';
    const ratio = mediaSize && mediaSize.source === source ? mediaSize.ratio : undefined;
    const rememberSize = (w: number, h: number) => {
      if (w > 0 && h > 0) setMediaSize({ source, ratio: w / h });
    };
    return (
      <div className="canvas-media-face" aria-label={note.title}>
        {source ? (
          <div className="canvas-media-plate" data-sized={ratio ? 'true' : undefined}
            style={ratio ? { '--media-ratio': ratio } as CSSProperties : undefined}>
            {note.kind === 'image' ? (
              <img src={source} alt={note.title} draggable={false}
                onLoad={({ currentTarget: img }) => rememberSize(img.naturalWidth, img.naturalHeight)} />
            ) : (
              <video key={source} src={source} aria-label={note.title} muted playsInline preload="metadata"
                onLoadedMetadata={({ currentTarget: media }) => rememberSize(media.videoWidth, media.videoHeight)} />
            )}
          </div>
        ) : (
          <span className="canvas-media-missing">{note.kind === 'video' ? '暂无视频预览' : '暂无图片预览'}</span>
        )}
        <div className="canvas-media-actions">
          {note.kind === 'video' && videoUrl && (
            <button type="button" title="播放视频" aria-label={`播放视频：${note.title}`}
              onClick={() => void window.gaoChuangApi.previewMaterialVideo(note.id)}>▶</button>
          )}
          {returnButton}
        </div>
      </div>
    );
  }

  const excerpt = note.content || note.url || '';
  const sheets = getNotePaperSheetCount(excerpt);
  const tone = note.paperTone ?? (note.kind === 'link' ? 'blue' : 'rose');
  const closePalette = () => {
    setPaletteOpen(false);
    toneButton.current?.focus();
  };
  return (
    <div className="canvas-paper-scene" data-paper-tone={tone} data-sheet-count={sheets}
      style={{ width, height, transform: `scale(${scale})` }}>
      <div className="canvas-paper-stack">
        {Array.from({ length: sheets - 1 }, (_, i) => sheets - i - 1).map((depth) => (
          <span key={depth} aria-hidden="true" className="canvas-paper-under"
            style={{ '--paper-depth': depth } as CSSProperties} />
        ))}
        <div className="canvas-paper-front">
          <header className="canvas-paper-head">
            <div className="canvas-paper-palette" ref={paletteRef} onKeyDown={(event) => {
              if (event.key === 'Escape' && paletteOpen) {
                event.stopPropagation();
                closePalette();
              }
            }}>
              <button type="button" className="canvas-paper-swatch" ref={toneButton}
                aria-expanded={paletteOpen} aria-label={`便签颜色：${TONE_LABELS[tone]}`}
                title="调整便签颜色" onClick={() => setPaletteOpen(!paletteOpen)} />
              {paletteOpen && (
                <div className="canvas-paper-colors" role="group" aria-label="便签颜色">
                  {NOTE_PAPER_TONES.map((value) => (
                    <button type="button" key={value} data-paper-tone={value} className="canvas-paper-choice"
                      title={TONE_LABELS[value]} aria-label={TONE_LABELS[value]} aria-pressed={tone === value}
                      onClick={() => { onChangeTone(value); closePalette(); }} />
                  ))}
                </div>
              )}
            </div>
            <strong title={note.title}>{note.title}</strong>
            {returnButton}
          </header>
          <div className="canvas-sticky-body" tabIndex={0} aria-label="便签正文" style={{ fontSize: 13 * contentZoom }}>
            <p className="canvas-sticky-excerpt">{excerpt}</p>
          </div>
          <footer className="canvas-paper-footer">
            {note.boundPlatformIds.length > 0
              ? note.boundPlatformIds.map((platform) => PLATFORM_DISPLAY_NAMES[platform]).join(' · ')
              : note.kind === 'link' ? '链接' : '便签'}
          </footer>
        </div>
      </div>
    </div>
  );
}
