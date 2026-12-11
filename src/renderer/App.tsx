import React, { useEffect, useRef, useState } from 'react';
import {
  BILIBILI_UPLOAD_URL,
  DEVTO_HOME_URL,
  DOUYIN_UPLOAD_URL,
  JUEJIN_EDITOR_URL,
  KUAISHOU_UPLOAD_URL,
  PLATFORM_DISPLAY_NAMES,
  TIKTOK_STUDIO_URL,
  WECHAT_CHANNELS_UPLOAD_URL,
  WECHAT_MP_HOME_URL,
  YOUTUBE_STUDIO_URL,
  ZHIHU_EDITOR_URL,
  type AppMenuCommand,
  type BootstrapInfo,
  type DevtoAuthStatusView,
  type PlatformId,
  type PlatformPageStatus,
  type ProjectDocument,
  type TikTokAuthStatusView,
  type TitleMenuId,
  type WechatMpAuthStatusView,
  type YouTubeAuthStatus
} from '../shared/types';
import { WorkspaceCanvas } from './components/WorkspaceCanvas';

const TITLE_MENUS: Array<{ id: TitleMenuId; label: string }> = [
  { id: 'file', label: '文件' },
  { id: 'edit', label: '编辑' },
  { id: 'view', label: '视图' },
  { id: 'window', label: '窗口' }
];

function formatRecTime(sec: number): string {
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export const App: React.FC = () => {
  const [bootstrap, setBootstrap] = useState<BootstrapInfo | null>(null);
  const [project, setProject] = useState<ProjectDocument | null>(null);
  const [youtubeAuth, setYoutubeAuth] = useState<YouTubeAuthStatus | null>(null);
  const [wechatMpAuth, setWechatMpAuth] = useState<WechatMpAuthStatusView | null>(null);
  const [devtoAuth, setDevtoAuth] = useState<DevtoAuthStatusView | null>(null);
  const [tiktokAuth, setTikTokAuth] = useState<TikTokAuthStatusView | null>(null);
  const [activeMenuIdx, setActiveMenuIdx] = useState(0);
  const [resetCameraTick, setResetCameraTick] = useState(0);
  const [pageStatuses, setPageStatuses] = useState<Record<PlatformId, PlatformPageStatus>>({
    xhs: {
      platform: 'xhs',
      url: 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=image',
      state: 'loading',
      zoomFactor: 1
    },
    csdn: {
      platform: 'csdn',
      url: 'https://editor.csdn.net/md/',
      state: 'loading',
      zoomFactor: 1
    },
    douyin: {
      platform: 'douyin',
      url: DOUYIN_UPLOAD_URL,
      state: 'loading',
      zoomFactor: 1
    },
    youtube: {
      platform: 'youtube',
      url: YOUTUBE_STUDIO_URL,
      state: 'login_required',
      zoomFactor: 1
    },
    kuaishou: {
      platform: 'kuaishou',
      url: KUAISHOU_UPLOAD_URL,
      state: 'loading',
      zoomFactor: 1
    },
    bilibili: {
      platform: 'bilibili',
      url: BILIBILI_UPLOAD_URL,
      state: 'loading',
      zoomFactor: 1
    },
    'wechat-channels': {
      platform: 'wechat-channels',
      url: WECHAT_CHANNELS_UPLOAD_URL,
      state: 'loading',
      zoomFactor: 1
    },
    'wechat-mp': {
      platform: 'wechat-mp',
      url: WECHAT_MP_HOME_URL,
      state: 'login_required',
      zoomFactor: 1
    },
    devto: {
      platform: 'devto',
      url: DEVTO_HOME_URL,
      state: 'login_required',
      zoomFactor: 1
    },
    juejin: {
      platform: 'juejin',
      url: JUEJIN_EDITOR_URL,
      state: 'loading',
      zoomFactor: 1
    },
    zhihu: {
      platform: 'zhihu',
      url: ZHIHU_EDITOR_URL,
      state: 'loading',
      zoomFactor: 1
    },
    tiktok: {
      platform: 'tiktok',
      url: TIKTOK_STUDIO_URL,
      state: 'login_required',
      zoomFactor: 1
    }
  });

  // Built-in window recorder state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const menuBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const toggleRecordingRef = useRef<() => Promise<void>>(async () => {});

  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 4200);
  };

  const handleToggleRecording = async () => {
    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      return;
    }

    const source = await window.gaoChuangApi.getRecordingSource();
    if (!source.ok || !source.sourceId) {
      showToast(source.error || '无法获取窗口录屏源');
      return;
    }

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          audio: false,
          video: { frameRate: { ideal: 30, max: 30 } }
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: source.sourceId,
              maxWidth: 1920,
              maxHeight: 1200,
              maxFrameRate: 30
            }
          } as unknown as MediaTrackConstraints
        });
      }

      mediaStreamRef.current = stream;
      chunksRef.current = [];

      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3_000_000 });
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        if (recTimerRef.current) {
          window.clearInterval(recTimerRef.current);
          recTimerRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;
        setIsRecording(false);

        const blob = new Blob(chunksRef.current, { type: mimeType });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const d = new Date();
        const pad = (n: number) => String(n).padStart(2, '0');
        const fileName = `gaochuang-demo-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.webm`;
        const saved = await window.gaoChuangApi.saveRecordingChunk(fileName, bytes);
        if (saved.ok && saved.savedPath) {
          showToast(`录屏已保存：${fileName}`);
        } else {
          showToast(`保存录屏失败：${saved.error || '未知错误'}`);
        }
      };

      recorder.start(1000);
      setRecordingSeconds(0);
      setIsRecording(true);
      recTimerRef.current = window.setInterval(() => {
        setRecordingSeconds((s) => s + 1);
      }, 1000);
      showToast('已开始录制演示视频');
    } catch (err) {
      showToast(`启动录屏失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };
  toggleRecordingRef.current = handleToggleRecording;

  useEffect(() => {
    let active = true;

    async function init() {
      const [info, proj, ytAuth, wxAuth, dtAuth, ttAuth] = await Promise.all([
        window.gaoChuangApi.getBootstrapInfo(),
        window.gaoChuangApi.loadProject(),
        window.gaoChuangApi.getYouTubeAuthStatus(),
        window.gaoChuangApi.getWechatMpAuthStatus(),
        window.gaoChuangApi.getDevtoAuthStatus(),
        window.gaoChuangApi.getTikTokAuthStatus()
      ]);
      if (!active) return;
      document.documentElement.dataset.theme = info.theme;
      setBootstrap(info);
      setProject(proj);
      setYoutubeAuth(ytAuth);
      setWechatMpAuth(wxAuth);
      setDevtoAuth(dtAuth);
      setTikTokAuth(ttAuth);
      setPageStatuses((prev) => ({
        ...prev,
        devto: { ...prev.devto, state: dtAuth.authorized ? 'editor_ready' : 'login_required' },
        tiktok: { ...prev.tiktok, state: ttAuth.authorized ? 'editor_ready' : 'login_required' }
      }));
      requestAnimationFrame(() => {
        window.gaoChuangApi.notifyUiFirstFrame();
      });
    }

    void init();

    const offProject = window.gaoChuangApi.onProjectUpdated((proj: ProjectDocument) => {
      setProject(proj);
    });

    const offYoutubeAuth = window.gaoChuangApi.onYouTubeAuthChanged((st) => {
      setYoutubeAuth(st);
      setPageStatuses((prev) => ({
        ...prev,
        youtube: {
          ...prev.youtube,
          state: st.authorized ? 'editor_ready' : 'login_required'
        }
      }));
    });

    const offWechatMpAuth = window.gaoChuangApi.onWechatMpAuthChanged((st) => {
      setWechatMpAuth(st);
      setPageStatuses((prev) => ({
        ...prev,
        'wechat-mp': {
          ...prev['wechat-mp'],
          state: st.authorized ? 'editor_ready' : st.configured ? 'login_required' : 'login_required'
        }
      }));
    });

    const offDevtoAuth = window.gaoChuangApi.onDevtoAuthChanged((st) => {
      setDevtoAuth(st);
      setPageStatuses((prev) => ({
        ...prev,
        devto: {
          ...prev.devto,
          state: st.authorized ? 'editor_ready' : 'login_required'
        }
      }));
    });

    const offTikTokAuth = window.gaoChuangApi.onTikTokAuthChanged((st) => {
      setTikTokAuth(st);
      setPageStatuses((prev) => ({
        ...prev,
        tiktok: {
          ...prev.tiktok,
          state: st.authorized ? 'editor_ready' : 'login_required'
        }
      }));
    });

    const offStatus = window.gaoChuangApi.onCardStatusChanged((st) => {
      setPageStatuses((prev) => ({ ...prev, [st.platform]: st }));
    });

    const offZoom = window.gaoChuangApi.onCardZoomChanged(({ platform, zoomFactor }) => {
      setPageStatuses((prev) => ({
        ...prev,
        [platform]: { ...prev[platform], zoomFactor }
      }));
    });

    const offMenu = window.gaoChuangApi.onMenuCommand((cmd: AppMenuCommand) => {
      if (cmd === 'toggle-recording') {
        void toggleRecordingRef.current();
      } else if (cmd === 'theme-light') {
        document.documentElement.dataset.theme = 'light';
      } else if (cmd === 'theme-dark') {
        document.documentElement.dataset.theme = 'dark';
      } else if (cmd === 'reload-xhs') {
        window.gaoChuangApi.reloadCard('xhs');
      } else if (cmd === 'reload-csdn') {
        window.gaoChuangApi.reloadCard('csdn');
      } else if (cmd === 'reload-douyin') {
        window.gaoChuangApi.reloadCard('douyin');
      } else if (cmd === 'reload-kuaishou') {
        window.gaoChuangApi.reloadCard('kuaishou');
      } else if (cmd === 'reload-bilibili') {
        window.gaoChuangApi.reloadCard('bilibili');
      } else if (cmd === 'reload-wechat-channels') {
        window.gaoChuangApi.reloadCard('wechat-channels');
      } else if (cmd === 'reload-juejin') {
        window.gaoChuangApi.reloadCard('juejin');
      } else if (cmd === 'reload-zhihu') {
        window.gaoChuangApi.reloadCard('zhihu');
      } else if (cmd.startsWith('toggle-platform-')) {
        const pid = cmd.replace('toggle-platform-', '') as PlatformId;
        void window.gaoChuangApi.loadProject().then((cur) => {
          const isOpen = cur.openPlatforms.includes(pid);
          void window.gaoChuangApi.setPlatformCardOpen(pid, !isOpen);
        });
      } else if (cmd === 'reset-camera') {
        setResetCameraTick((t) => t + 1);
      }
    });

    const offCreator = window.gaoChuangApi.onCreatorPanelStateChanged((st) => {
      if (!st.open && st.restoredFocusTarget) {
        const label =
          st.restoredFocusTarget === 'dock'
            ? '左侧悬浮栏'
            : st.restoredFocusTarget === 'ui'
              ? '工作区画布'
              : `${PLATFORM_DISPLAY_NAMES[st.restoredFocusTarget] || st.restoredFocusTarget} 卡片`;
        showToast(`AI 面板已关闭 · 焦点已恢复至${label}`);
      }
    });

    const offNoteDrop = window.gaoChuangApi.onNoteDropped((res) => {
      if (res.kind === 'platform-card') {
        showToast(`命中平台卡片 → platformId: "${res.output.platformId}"（未写入官方页）`);
      } else {
        showToast(`命中画布空白处 → (${res.output.canvasX}, ${res.output.canvasY})`);
      }
    });

    const offNoteCancel = window.gaoChuangApi.onNoteDragCancelled((ev) => {
      const reasonMap: Record<string, string> = {
        escape: '按 Esc 取消',
        'window-blur': '窗口失焦自动恢复',
        'drag-out-of-window': '拖出窗口自动取消',
        'dock-origin': '停留在左栏内取消',
        'pointer-cancel': '指针中断自动恢复'
      };
      showToast(`便签拖放已中止（${reasonMap[ev.reason] || ev.reason}）· 交互已恢复`);
    });

    return () => {
      active = false;
      offStatus();
      offZoom();
      offMenu();
      offCreator();
      offNoteDrop();
      offNoteCancel();
      offProject();
      offYoutubeAuth();
      offWechatMpAuth();
      offDevtoAuth();
      offTikTokAuth();
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const openTitleMenu = (menuId: TitleMenuId, btnEl: HTMLButtonElement | null) => {
    if (!btnEl) return;
    const rect = btnEl.getBoundingClientRect();
    window.gaoChuangApi.popupAppMenu(menuId, Math.round(rect.left), Math.round(rect.bottom + 2), isRecording);
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number, menuId: TitleMenuId) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = (idx + 1) % TITLE_MENUS.length;
      setActiveMenuIdx(next);
      menuBtnRefs.current[next]?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = (idx - 1 + TITLE_MENUS.length) % TITLE_MENUS.length;
      setActiveMenuIdx(next);
      menuBtnRefs.current[next]?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      openTitleMenu(menuId, menuBtnRefs.current[idx]);
    }
  };

  if (!bootstrap) {
    return (
      <div style={{ padding: 24, color: 'var(--text-secondary)' }}>
        正在初始化「稿窗」工作台...
      </div>
    );
  }

  return (
    <div className="app-frame">
      <header className="app-titlebar">
        <div className="titlebar-left">
          <div className="titlebar-menubar" role="menubar" aria-label="应用菜单">
            {TITLE_MENUS.map((item, idx) => (
              <button
                key={item.id}
                ref={(el) => {
                  menuBtnRefs.current[idx] = el;
                }}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                tabIndex={idx === activeMenuIdx ? 0 : -1}
                className="menubar-trigger"
                onClick={(e) => {
                  setActiveMenuIdx(idx);
                  openTitleMenu(item.id, e.currentTarget);
                }}
                onKeyDown={(e) => handleMenuKeyDown(e, idx, item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          {isRecording && (
            <button
              type="button"
              className="titlebar-rec-badge"
              onClick={() => void handleToggleRecording()}
              title="点击停止录制演示视频"
            >
              <span className="rec-dot" />
              <span>{formatRecTime(recordingSeconds)}</span>
            </button>
          )}
        </div>

        <div className="titlebar-drag-spacer" />
        <div className="titlebar-overlay-safe-zone" aria-hidden="true" />
      </header>

      <div className="app-shell">
        <WorkspaceCanvas
          pages={bootstrap.pages}
          project={project}
          youtubeAuth={youtubeAuth}
          wechatMpAuth={wechatMpAuth}
          devtoAuth={devtoAuth}
          tiktokAuth={tiktokAuth}
          pageStatuses={pageStatuses}
          notes={project?.notes ?? []}
          images={project?.material.images ?? []}
          onNoteLayoutError={showToast}
          resetCameraTick={resetCameraTick}
          onSelectActivePlatform={(p) => window.gaoChuangApi.notifyPlatformSelected(p)}
          onRemoveNoteFromCanvas={(noteId) => {
            void window.gaoChuangApi.updateNotePlacement(noteId, null);
          }}
          onChangeNotePaperTone={(noteId, tone) => {
            void window.gaoChuangApi.setNotePaperTone(noteId, tone).then((result) => {
              if (!result.ok) showToast(result.error || '未能保存便签颜色。');
            }).catch(() => showToast('未能保存便签颜色。'));
          }}
          onShowToast={showToast}
        />
      </div>

      {toastMsg && (
        <div className="canvas-toast" role="status" aria-live="polite">
          {toastMsg}
        </div>
      )}
    </div>
  );
};
