import React, { useMemo } from 'react';
import { extractMaterialFacts } from '../../shared/fact-check';
import type { ImageAsset, ReleaseMaterial } from '../../shared/types';

export type MaterialSection = 'note' | 'images';

interface MaterialPanelProps {
  section: MaterialSection;
  material: ReleaseMaterial;
  busy: boolean;
  onUpdateMaterial: (next: ReleaseMaterial) => void;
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

export const MaterialPanel: React.FC<MaterialPanelProps> = ({
  section,
  material,
  busy,
  onUpdateMaterial,
  onImportNote,
  onImportImages,
  onLoadDemo,
  onGenerateBoth
}) => {
  const facts = useMemo(() => extractMaterialFacts(material.content), [material.content]);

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

  const canGenerate = material.content.trim().length >= 10;

  if (section === 'images') {
    return (
      <>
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
          {busy ? '正在生成双平台初稿...' : '生成小红书图文 + CSDN 教程初稿 →'}
        </button>
        {!canGenerate && (
          <p className="hint-text">请先导入或输入至少 10 个字的发布说明，再生成双平台稿件。</p>
        )}
      </section>
    </>
  );
};
