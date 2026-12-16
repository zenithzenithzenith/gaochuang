import React from 'react';
import type { AgentSettings, BootstrapInfo, PerfMetricEvent } from '../../shared/types';
import { GlassSelect } from './GlassSelect';

interface SettingsPanelProps {
  settings: AgentSettings;
  bootstrap: BootstrapInfo | null;
  perfMetrics: PerfMetricEvent[];
  savedNotice: string;
  onChangeSettings: (next: AgentSettings) => void;
  onSaveSettings: () => void;
  onOpenPath: (dirPath: string) => void;
  onProbeInputEcho: (platform: 'xhs' | 'csdn') => void;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  settings,
  bootstrap,
  perfMetrics,
  savedNotice,
  onChangeSettings,
  onSaveSettings,
  onOpenPath,
  onProbeInputEcho
}) => {
  const showRequested = perfMetrics.find((m) => m.event === 'window_show_requested');
  const firstFrame = perfMetrics.find((m) => m.event === 'ui_first_frame');
  const xhsDom = perfMetrics.find((m) => m.event === 'editor_dom_visible' && m.platform === 'xhs');
  const csdnDom = perfMetrics.find((m) => m.event === 'editor_dom_visible' && m.platform === 'csdn');
  const xhsEcho = perfMetrics.find((m) => m.event === 'editor_input_echo' && m.platform === 'xhs');
  const csdnEcho = perfMetrics.find((m) => m.event === 'editor_input_echo' && m.platform === 'csdn');

  return (
    <>
      <section className="panel-card">
        <h2 className="panel-title">Agent 模型与生成模式</h2>
        <p className="hint-text">
          只向模型发送你选中的发布说明与改稿指令；平台登录态、Cookie 与浏览器配置绝不外发。未填写 Key 时将透明使用「本地结构化生成器」。
        </p>

        <div className="field">
          <label htmlFor="agent-mode-select">运行模式</label>
          <GlassSelect
            id="agent-mode-select"
            ariaLabel="运行模式"
            value={settings.mode}
            options={[
              {
                value: 'auto',
                label: '自动',
                description: '有 Key 调外部模型，无 Key 或失败降级本地结构化'
              },
              {
                value: 'structured-local',
                label: '仅本地结构化生成器',
                description: '离线零配置，不发送网络请求'
              },
              {
                value: 'llm',
                label: '强制外部大模型',
                description: '失败不静默降级'
              }
            ]}
            onChange={(nextValue) =>
              onChangeSettings({ ...settings, mode: nextValue as AgentSettings['mode'] })
            }
          />
        </div>

        <div className="field">
          <label htmlFor="agent-provider-select">接口协议</label>
          <GlassSelect
            id="agent-provider-select"
            ariaLabel="接口协议"
            value={settings.provider}
            options={[
              {
                value: 'openai-compatible',
                label: 'OpenAI 兼容接口',
                description: 'DeepSeek / 通义 / OpenAI / Ollama'
              },
              {
                value: 'gemini',
                label: 'Google Gemini API'
              }
            ]}
            onChange={(nextValue) =>
              onChangeSettings({
                ...settings,
                provider: nextValue as AgentSettings['provider'],
                model:
                  nextValue === 'gemini'
                    ? 'gemini-2.5-flash'
                    : settings.model || 'gpt-4o-mini'
              })
            }
          />
        </div>

        {settings.provider === 'openai-compatible' && (
          <div className="field">
            <label htmlFor="agent-baseurl-input">Base URL</label>
            <input
              id="agent-baseurl-input"
              className="input"
              type="url"
              value={settings.baseUrl}
              placeholder="https://api.openai.com/v1"
              onChange={(e) => onChangeSettings({ ...settings, baseUrl: e.target.value })}
            />
          </div>
        )}

        <div className="field">
          <label htmlFor="agent-model-input">模型名称</label>
          <input
            id="agent-model-input"
            className="input"
            type="text"
            value={settings.model}
            placeholder={settings.provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini / deepseek-chat'}
            onChange={(e) => onChangeSettings({ ...settings, model: e.target.value })}
          />
        </div>

        <div className="field">
          <label htmlFor="agent-key-input">API Key（仅存本机）</label>
          <input
            id="agent-key-input"
            className="input"
            type="password"
            value={settings.apiKey}
            placeholder="留空则使用本地结构化生成器"
            onChange={(e) => onChangeSettings({ ...settings, apiKey: e.target.value })}
          />
        </div>

        <div className="btn-row">
          <button type="button" className="btn btn-primary" onClick={onSaveSettings}>
            保存模型设置
          </button>
          {savedNotice && <span className="badge ok">{savedNotice}</span>}
        </div>
      </section>

      <section className="panel-card subtle">
        <h3 className="panel-title">性能计时口径与真机诊断</h3>
        <p className="hint-text">
          严格区分「请求显示」「首帧可见」「编辑区 DOM 可见」与「首次输入回显」，不把元素可见误报为可输入。
        </p>
        <div className="stage-grid">
          <div className="stage-item">
            <span>窗口已请求显示 (show)</span>
            <strong>{showRequested ? `${showRequested.elapsed_ms} ms` : '等待中'}</strong>
          </div>
          <div className="stage-item">
            <span>UI 首帧可见 (rAF)</span>
            <strong>{firstFrame ? `${firstFrame.elapsed_ms} ms` : '等待中'}</strong>
          </div>
          <div className="stage-item">
            <span>小红书编辑区 DOM 可见</span>
            <strong>{xhsDom ? `${xhsDom.elapsed_ms} ms (${xhsDom.state})` : '待检测'}</strong>
          </div>
          <div className="stage-item">
            <span>CSDN 编辑区 DOM 可见</span>
            <strong>{csdnDom ? `${csdnDom.elapsed_ms} ms (${csdnDom.state})` : '待检测'}</strong>
          </div>
          <div className="stage-item">
            <span>小红书首次输入回显</span>
            <strong>{xhsEcho ? `${xhsEcho.elapsed_ms} ms (${xhsEcho.state})` : '未触发输入'}</strong>
          </div>
          <div className="stage-item">
            <span>CSDN 首次输入回显</span>
            <strong>{csdnEcho ? `${csdnEcho.elapsed_ms} ms (${csdnEcho.state})` : '未触发输入'}</strong>
          </div>
        </div>
        <div className="btn-row">
          <button type="button" className="btn btn-xs" onClick={() => onProbeInputEcho('xhs')}>
            检测小红书输入框焦点
          </button>
          <button type="button" className="btn btn-xs" onClick={() => onProbeInputEcho('csdn')}>
            检测 CSDN 输入框焦点
          </button>
        </div>
      </section>

      <section className="panel-card">
        <h3 className="panel-title">客户端标识与本地目录</h3>
        {bootstrap && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 11.5 }}>
            <div>
              <strong>版本：</strong>稿窗 v{bootstrap.appVersion} · Electron {bootstrap.electronVersion} · DPI{' '}
              {Math.round(bootstrap.scaleFactor * 100)}%
            </div>
            <div>
              <strong>默认客户端标识（未伪装 UA）：</strong>
              <div
                style={{
                  marginTop: 3,
                  padding: 6,
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--border-hairline)',
                  borderRadius: 6,
                  wordBreak: 'break-all',
                  fontFamily: 'Consolas, monospace',
                  fontSize: 10.5
                }}
              >
                {bootstrap.defaultUserAgent}
              </div>
            </div>
            <div className="btn-row">
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => onOpenPath(bootstrap.userDataDir)}
              >
                打开浏览器配置目录
              </button>
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => onOpenPath(bootstrap.recordingsDir)}
              >
                打开演示录屏目录
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="panel-card">
        <h3 className="panel-title">仍需人工接手的步骤（透明边界）</h3>
        <ol style={{ margin: '0 0 0 18px', padding: 0, fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.65 }}>
          <li>
            <strong>平台账号登录与验证码：</strong>首次使用或会话过期（如小红书约 2 端并发限制）时，需创作者在右侧真实页面扫码/短信登录。
          </li>
          <li>
            <strong>小红书默认标识停维横幅与风控：</strong>保留默认客户端标识；若平台限制图文控件或弹窗拦截，使用左侧「一键复制」在官方页手工接管。
          </li>
          <li>
            <strong>未自动命中的话题标签或 CSDN 图片弹窗改版：</strong>系统会明确列出未命中的话题/图片，保留已填标题正文供人工补齐。
          </li>
          <li>
            <strong>最终「发布」按钮：</strong>本工具严格停在「平台草稿箱重开核对」，正式发布一律由创作者在真实平台亲自决定与点击。
          </li>
        </ol>
      </section>
    </>
  );
};
