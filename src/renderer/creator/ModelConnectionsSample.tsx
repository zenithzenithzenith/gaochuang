import { useEffect, useMemo, useRef, useState } from 'react';
import { MODEL_CONNECTIONS } from './sample-data';
import { CreatorIcon } from './Icon';
import type { ModelConnection, ModelStatus } from './types';

interface ModelConnectionsSampleProps {
  onNotice: (message: string) => void;
}

const STATUS_LABEL: Record<ModelStatus, string> = {
  connected: '已连接',
  testing: '测试中',
  error: '连接失败',
  unconfigured: '未配置'
};

function statusClass(status: ModelStatus): string {
  if (status === 'connected') return 'is-ok';
  if (status === 'testing') return 'is-testing';
  if (status === 'error') return 'is-err';
  return 'is-muted';
}

function initial(name: string): string {
  return name.trim().slice(0, 1).toUpperCase();
}

export const ModelConnectionsSample = ({ onNotice }: ModelConnectionsSampleProps) => {
  const [connections, setConnections] = useState<ModelConnection[]>(MODEL_CONNECTIONS);
  const [testingIds, setTestingIds] = useState<string[]>([]);
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      timersRef.current.forEach((timer) => window.clearTimeout(timer));
      timersRef.current = [];
    };
  }, []);

  const summary = useMemo(() => {
    return connections.reduce(
      (accumulator, connection) => {
        if (connection.status === 'connected') accumulator.connected += 1;
        if (connection.status === 'error') accumulator.error += 1;
        if (connection.status === 'unconfigured') accumulator.unconfigured += 1;
        return accumulator;
      },
      { connected: 0, error: 0, unconfigured: 0 }
    );
  }, [connections]);

  const runTest = (ids: string[]) => {
    const targets = connections.filter(
      (connection) =>
        ids.includes(connection.id) &&
        connection.status !== 'testing' &&
        connection.status !== 'unconfigured'
    );
    if (targets.length === 0) {
      onNotice('没有可测试的连接：请先完成密钥配置。');
      return;
    }

    const targetIds = targets.map((connection) => connection.id);
    setTestingIds((previous) => Array.from(new Set([...previous, ...targetIds])));
    setConnections((previous) =>
      previous.map((connection) =>
        targetIds.includes(connection.id) ? { ...connection, status: 'testing' } : connection
      )
    );
    onNotice(`正在测试 ${targets.length} 个模型连接（本地模拟，不发送网络请求）。`);

    targetIds.forEach((id, index) => {
      const timer = window.setTimeout(() => {
        setConnections((previous) =>
          previous.map((connection) => {
            if (connection.id !== id) return connection;
            if (connection.id === 'ollama') {
              return {
                ...connection,
                status: 'error',
                latencyMs: null,
                lastChecked: '刚刚重试失败'
              };
            }
            return {
              ...connection,
              status: 'connected',
              latencyMs: 180 + index * 74 + Math.round(Math.random() * 180),
              lastChecked: '刚刚'
            };
          })
        );
        setTestingIds((previous) => previous.filter((candidate) => candidate !== id));
        timersRef.current = timersRef.current.filter((candidate) => candidate !== timer);
      }, 760 + index * 160);
      timersRef.current.push(timer);
    });
  };

  return (
    <div className="ct-models">
      <div className="ct-models-heading">
        <div>
          <span className="ct-eyebrow">模型连接</span>
          <h2>连接列表与测试状态</h2>
        </div>
        <button
          type="button"
          className="ct-btn ct-btn-primary ct-btn-sm"
          onClick={() => runTest(connections.map((connection) => connection.id))}
        >
          <CreatorIcon name="test" size={15} />
          测试全部可用连接
        </button>
      </div>

      <div className="ct-model-summary">
        <div className="ct-summary-tile is-ok">
          <span>已连接</span>
          <strong>{summary.connected}</strong>
          <small>可立即用于生成</small>
        </div>
        <div className="ct-summary-tile is-err">
          <span>需处理</span>
          <strong>{summary.error}</strong>
          <small>本地端口或密钥异常</small>
        </div>
        <div className="ct-summary-tile is-muted">
          <span>未配置</span>
          <strong>{summary.unconfigured}</strong>
          <small>填写密钥后即可测试</small>
        </div>
      </div>

      <section className="ct-model-list" aria-label="模型连接列表">
        {connections.map((connection) => {
          const testing = testingIds.includes(connection.id) || connection.status === 'testing';
          return (
            <article key={connection.id} className="ct-model-row">
              <span className="ct-model-avatar" aria-hidden="true">
                {initial(connection.name)}
              </span>

              <div className="ct-model-copy">
                <div className="ct-model-title">
                  <strong>{connection.name}</strong>
                  <span className="ct-soft-pill">{connection.vendor}</span>
                  <span className={`ct-status-pill ${statusClass(connection.status)}`}>
                    <span className={`ct-status-dot ${testing ? 'is-spinning' : ''}`} aria-hidden="true" />
                    {STATUS_LABEL[connection.status]}
                  </span>
                </div>
                <div className="ct-model-meta">
                  <span className="ct-model-id">{connection.model}</span>
                  <span className="ct-model-endpoint" title={connection.endpoint}>
                    {connection.endpoint}
                  </span>
                </div>
                <p>{connection.capability}</p>
              </div>

              <div className="ct-model-latency">
                <span className="ct-model-latency-value">
                  {connection.status === 'connected' && connection.latencyMs
                    ? `${connection.latencyMs} ms`
                    : '—'}
                </span>
                <span>{connection.lastChecked}</span>
              </div>

              <button
                type="button"
                className="ct-btn ct-btn-soft ct-btn-sm ct-model-test"
                disabled={testing || connection.status === 'unconfigured'}
                onClick={() => runTest([connection.id])}
              >
                <CreatorIcon name="test" size={14} />
                {connection.status === 'unconfigured'
                  ? '未配置'
                  : testing
                    ? '测试中…'
                    : '测试连接'}
              </button>
            </article>
          );
        })}
      </section>

      <div className="ct-notice">
        <CreatorIcon name="sparkle" size={16} />
        <span>
          这里的状态是本地样例。真实连接测试由模型接入模块提供；不会把平台登录态或 Cookie 发送给模型。
        </span>
      </div>
    </div>
  );
};
