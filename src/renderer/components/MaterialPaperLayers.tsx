import type { CSSProperties } from 'react';
import './material-paper.css';

export function MaterialPaperLayers({ sheets }: { sheets: number }) {
  return Array.from({ length: sheets - 1 }, (_, index) => {
    const depth = sheets - index - 1;
    return <span key={depth} aria-hidden="true" className="canvas-paper-under"
      style={{ '--paper-depth': depth } as CSSProperties} />;
  });
}
