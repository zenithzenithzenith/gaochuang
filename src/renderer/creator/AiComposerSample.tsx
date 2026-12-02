import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { ATTACHMENT_POOL, SAMPLE_ATTACHMENTS } from './sample-data';
import { CreatorIcon } from './Icon';
import type { AttachmentItem, PlatformDefinition, SamplePlatformId } from './types';

interface AiComposerSampleProps {
  platforms: PlatformDefinition[];
  onOpenWorkspace: () => void;
  onNotice: (message: string) => void;
}

interface AiResult {
  instruction: string;
  platformIds: SamplePlatformId[];
  attachments: AttachmentItem[];
  createdAt: string;
}

const PROMPT_IDEAS = [
  '保留版本号，把正文压缩到 300 字以内',
  '改成更口语的小红书口吻，开头加一个提问',
  '给 CSDN 补上环境前提和排错提示'
];

function formatNow(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function attachmentIcon(kind: AttachmentItem['kind']) {
  if (kind === 'image') return 'image' as const;
  if (kind === 'link') return 'link' as const;
  return 'file' as const;
}

export const AiComposerSample = ({ platforms, onOpenWorkspace, onNotice }: AiComposerSampleProps) => {
  const [instruction, setInstruction] = useState('');
  const [selectedIds, setSelectedIds] = useState<SamplePlatformId[]>(platforms.map((platform) => platform.id));
  const [attachments, setAttachments] = useState<AttachmentItem[]>(SAMPLE_ATTACHMENTS);
  const [result, setResult] = useState<AiResult | null>(null);

  useEffect(() => {
    setSelectedIds((previous) => {
      const next = previous.filter((id) => platforms.some((platform) => platform.id === id));
      platforms.forEach((platform) => {
        if (!next.includes(platform.id)) next.push(platform.id);
      });
      return next;
    });
  }, [platforms]);

  const selectedPlatforms = platforms.filter((platform) => selectedIds.includes(platform.id));
  const canSubmit = instruction.trim().length > 0 && selectedPlatforms.length > 0;

  const togglePlatform = (id: SamplePlatformId) => {
    setSelectedIds((previous) =>
      previous.includes(id) ? previous.filter((candidate) => candidate !== id) : [...previous, id]
    );
  };

  const addAttachment = () => {
    const next = ATTACHMENT_POOL.find(
      (candidate) => !attachments.some((attachment) => attachment.id === candidate.id)
    );
    if (!next) {
      onNotice('样例附件已经全部加入。');
      return;
    }
    setAttachments((previous) => [...previous, next]);
    onNotice(`已加入附件：${next.name}（本地模拟）`);
  };

  const removeAttachment = (id: string) => {
    setAttachments((previous) => previous.filter((attachment) => attachment.id !== id));
  };

  const submit = () => {
    if (!canSubmit) return;
    const snapshot = [...attachments];
    setResult({
      instruction: instruction.trim(),
      platformIds: selectedPlatforms.map((platform) => platform.id),
      attachments: snapshot,
      createdAt: formatNow()
    });
    onNotice(
      `已模拟生成 ${selectedPlatforms.map((platform) => platform.name).join(' + ')} 草稿，未调用真实模型。`
    );
    setInstruction('');
  };

  return (
    <div className="ct-ai">
      <div className="ct-ai-canvas">
        <div className="ct-ai-heading">
          <div>
            <span className="ct-eyebrow">AI 创作 · 底部指令台</span>
            <h2>把素材交给模型之前，先确认上下文</h2>
          </div>
          <span className="ct-soft-pill">本地模拟 · 不发送请求</span>
        </div>

        {platforms.length === 0 ? (
          <div className="ct-empty-panel ct-ai-empty">
            <span className="ct-empty-icon">
              <CreatorIcon name="ai" size={28} />
            </span>
            <h3>先在工作区放入一个平台</h3>
            <p>平台勾选项和生成目标都来自工作区的动态列表。</p>
            <button type="button" className="ct-btn ct-btn-primary" onClick={onOpenWorkspace}>
              <CreatorIcon name="workspace" size={15} />
              去模拟工作区
            </button>
          </div>
        ) : (
          <>
            <div className="ct-ai-context">
              <div className="ct-ai-context-head">
                <h3>本次平台上下文</h3>
                <span>{selectedPlatforms.length} / {platforms.length} 已勾选</span>
              </div>
              <div className="ct-ai-platform-cards">
                {platforms.map((platform) => {
                  const checked = selectedIds.includes(platform.id);
                  return (
                    <div
                      key={platform.id}
                      className={`ct-ai-platform-card ${checked ? 'is-checked' : ''}`}
                      style={{ '--platform-accent': platform.accent, '--platform-soft': platform.soft } as CSSProperties}
                    >
                      <span className="ct-platform-mark">{platform.shortName}</span>
                      <div>
                        <strong>{platform.name}</strong>
                        <span>{platform.role}</span>
                      </div>
                      {checked ? (
                        <span className="ct-inline-status">
                          <CreatorIcon name="check" size={12} />
                          已选
                        </span>
                      ) : (
                        <span className="ct-inline-muted">未选</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {result ? (
              <article className="ct-ai-result" aria-live="polite">
                <header>
                  <span className="ct-result-icon">
                    <CreatorIcon name="sparkle" size={18} />
                  </span>
                  <div>
                    <strong>模拟草稿已生成</strong>
                    <span>{result.createdAt} · 仅本地状态</span>
                  </div>
                  <span className="ct-status-pill is-ok">
                    <span className="ct-status-dot" aria-hidden="true" />
                    完成
                  </span>
                </header>
                <p>{result.instruction}</p>
                <div className="ct-result-meta">
                  {result.platformIds.map((id) => {
                    const platform = platforms.find((candidate) => candidate.id === id);
                    return platform ? (
                      <span key={id} className="ct-result-chip">
                        <span className="ct-dot" style={{ background: platform.accent }} />
                        {platform.name}
                      </span>
                    ) : null;
                  })}
                  {result.attachments.map((attachment) => (
                    <span key={attachment.id} className="ct-result-chip is-muted">
                      <CreatorIcon name={attachmentIcon(attachment.kind)} size={12} />
                      {attachment.name}
                    </span>
                  ))}
                </div>
              </article>
            ) : (
              <div className="ct-ai-idea-card">
                <div className="ct-ai-idea-icon">
                  <CreatorIcon name="sparkle" size={20} />
                </div>
                <div>
                  <h3>试试一条创作指令</h3>
                  <p>下面只是固定示例文案。点击后填入底部编辑器，不会触发真实模型。</p>
                  <div className="ct-ai-idea-list">
                    {PROMPT_IDEAS.map((idea) => (
                      <button key={idea} type="button" className="ct-idea-chip" onClick={() => setInstruction(idea)}>
                        {idea}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="ct-ai-composer-wrap">
        <div className={`ct-ai-composer ${platforms.length === 0 ? 'is-disabled' : ''}`}>
          <div className="ct-attachment-row">
            <span className="ct-composer-label">
              <CreatorIcon name="attach" size={14} />
              附件
            </span>
            {attachments.map((attachment) => (
              <span key={attachment.id} className="ct-attachment-chip">
                <CreatorIcon name={attachmentIcon(attachment.kind)} size={13} />
                <span>{attachment.name}</span>
                <span className="ct-attachment-meta">{attachment.meta}</span>
                <button
                  type="button"
                  aria-label={`移除附件 ${attachment.name}`}
                  onClick={() => removeAttachment(attachment.id)}
                >
                  <CreatorIcon name="close" size={11} />
                </button>
              </span>
            ))}
            <button type="button" className="ct-attach-btn" onClick={addAttachment}>
              <CreatorIcon name="plus" size={13} />
              添加附件
            </button>
          </div>

          <div className="ct-ai-input-row">
            <textarea
              className="ct-ai-textarea"
              rows={2}
              value={instruction}
              placeholder={
                platforms.length === 0
                  ? '工作区没有平台，先加入平台再创作…'
                  : '输入创作或改写指令：保留事实、调整语气、指定平台与段落…'
              }
              aria-label="AI 创作指令"
              onChange={(event) => setInstruction(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  submit();
                }
              }}
            />
            <button
              type="button"
              className="ct-btn ct-btn-primary ct-send-btn"
              disabled={!canSubmit}
              onClick={submit}
            >
              <CreatorIcon name="sparkle" size={16} />
              开始创作
            </button>
          </div>

          <div className="ct-composer-foot">
            <div className="ct-platform-picker" role="group" aria-label="选择生成平台">
              <span className="ct-composer-label">生成到</span>
              {platforms.length === 0 ? (
                <span className="ct-inline-muted">没有平台可选</span>
              ) : (
                platforms.map((platform) => {
                  const checked = selectedIds.includes(platform.id);
                  return (
                    <label
                      key={platform.id}
                      className={`ct-platform-check ${checked ? 'is-checked' : ''}`}
                      style={{ '--platform-accent': platform.accent, '--platform-soft': platform.soft } as CSSProperties}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePlatform(platform.id)}
                      />
                      <span className="ct-check-box" aria-hidden="true">
                        <CreatorIcon name="check" size={11} />
                      </span>
                      <span className="ct-dot" style={{ background: platform.accent }} />
                      {platform.name}
                    </label>
                  );
                })
              )}
            </div>
            <span className="ct-composer-hint">Enter 发送 · Shift + Enter 换行 · 仅本地模拟</span>
          </div>
        </div>
      </div>
    </div>
  );
};
