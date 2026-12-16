import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { AdapterWebContentsLike } from './adapters/video-adapter-contract';

type Packet = { kind?: string; id?: number; value?: unknown; ok?: boolean; url?: string; code?: string; down?: boolean; ticket?: number; x?: number; y?: number; buttons?: number; deltaX?: number; deltaY?: number; type?: string };
type Job = { resolve: (value: unknown) => void; reject: (error: Error) => void; timeout: NodeJS.Timeout };
export type NativeExcludeShape =
  | number[]
  | { k: 'r'; l: number; t: number; r: number; b: number }
  | { k: 'rr' | 'arch'; l: number; t: number; r: number; b: number; rx: number; ry: number };
type Layout = { visible: false } | { visible: true; x: number; y: number; width: number; height: number; exclude: NativeExcludeShape[]; canvasMouseCapture?: boolean; marquee?: {l:number; t:number; r:number; b:number; stroke:number}; canvasCaptureBounds?: {l:number; t:number; r:number; b:number} | null };
export type NativeCanvasPointer = { ticket?: number; type: 'down' | 'move' | 'up' | 'wheel' | 'dblclick'; x: number; y: number; buttons: number; deltaX: number; deltaY: number };
export type NativeKeyEvent = { code: 'AltLeft' | 'AltClick' | 'Escape' | 'AltM' | 'Control' | 'Shift'; down: boolean };

/** Hidden native pages can defer the site's own file handlers and cannot supply a reliable fill receipt. */
export function canStartNativeDraftFill(
  windowVisible: boolean, windowMinimized: boolean, cardVisible: boolean, pageVisible: boolean
): boolean {
  return windowVisible && !windowMinimized && cardVisible && pageVisible;
}

/** Private child process pipes only. The renderer cannot issue script or protocol commands. */
export class WebViewCard implements AdapterWebContentsLike {
  private readonly child;
  private readonly jobs = new Map<number, Job>();
  private seq = 0;
  private destroyed = false;
  private loading = true;
  private url = '';
  private lastLayout = '';
  private stamp = 0;
  private zoom = 1;

  constructor(exe: string, platform: 'douyin' | 'wechat-channels', parent: Buffer, folder: string,
    private changed: (kind: 'navigation' | 'ready' | 'error' | 'zoom') => void,
    private onKey?: (event: NativeKeyEvent) => void,
    private onCanvasPointer?: (event: NativeCanvasPointer) => void,
    private onDragArmed?: (ticket: number) => void) {
    const hwnd = parent.length === 8 ? parent.readBigUInt64LE().toString() : String(parent.readUInt32LE());
    this.child = spawn(exe, [platform, hwnd, String(process.pid), folder], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    });
    this.child.on('error', () => this.stop(true));
    this.child.on('exit', () => this.stop(true));
    this.child.stdin.on('error', () => this.stop(true));
    const lines = createInterface({ input: this.child.stdout });
    lines.on('line', line => {
      if (this.destroyed) return;
      try { this.receive(JSON.parse(line)); } catch { this.stop(true); }
    });
  }

  private receive(msg: Packet) {
    if (msg.id) {
      const job = this.jobs.get(msg.id);
      if (!job) return;
      clearTimeout(job.timeout);
      this.jobs.delete(msg.id);
      if (msg.ok) job.resolve(msg.value);
      else job.reject(new Error('WebView2 操作未完成'));
    } else if (msg.kind === 'zoom' && typeof msg.value === 'number') {
      this.zoom = msg.value;
      this.changed('zoom');
    } else if (msg.kind === 'drag-armed' && typeof msg.ticket === 'number') {
      this.onDragArmed?.(msg.ticket);
    } else if (msg.kind === 'canvas-pointer' &&
      (msg.type === 'down' || msg.type === 'move' || msg.type === 'up' || msg.type === 'wheel' || msg.type === 'dblclick') &&
      typeof msg.x === 'number' && typeof msg.y === 'number' && typeof msg.buttons === 'number') {
      this.onCanvasPointer?.({ ticket: msg.ticket, type: msg.type, x: msg.x, y: msg.y, buttons: msg.buttons, deltaX: msg.deltaX ?? 0, deltaY: msg.deltaY ?? 0 });
    } else if (msg.kind === 'key' && (msg.code === 'AltLeft' || msg.code === 'AltClick' || msg.code === 'Escape' || msg.code === 'AltM' || msg.code === 'Control' || msg.code === 'Shift') && typeof msg.down === 'boolean') {
      this.onKey?.({ code: msg.code, down: msg.down });
    } else if (msg.kind === 'starting' || msg.kind === 'source' || msg.kind === 'loaded') {
      this.url = msg.url || '';
      this.stamp++;
      this.loading = msg.kind === 'starting';
      this.changed(this.loading ? 'navigation' : 'ready');
    }
  }

  private write(op: string, data: object = {}, id = 0) {
    if (!this.destroyed) this.child.stdin.write(JSON.stringify({ op, id, ...data }) + '\n');
  }

  private request(op: string, data: object): Promise<unknown> {
    if (this.destroyed) return Promise.reject(new Error('WebView2 已关闭'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.jobs.delete(id);
        reject(new Error('WebView2 等待超时'));
      }, 15000);
      this.jobs.set(id, { resolve, reject, timeout });
      this.write(op, data, id);
    });
  }

  private stop(unexpected: boolean) {
    if (this.destroyed) return;
    this.destroyed = true;
    this.child.stdin.end();
    for (const job of this.jobs.values()) {
      clearTimeout(job.timeout);
      job.reject(new Error('WebView2 已关闭'));
    }
    this.jobs.clear();
    if (unexpected) this.changed('error');
  }

  readonly debugger = {
    isAttached: () => true, attach: () => {}, detach: () => {},
    sendCommand: (method: string, args = {}) => this.request('adapter', { method, args })
  };
  readonly channelsVideoTransport = {
    arm: async (bytes: number, md5: string, token: string) =>
      await this.request('channels-transfer-arm', { bytes, md5, token }) === true,
    verified: async (token: string) => await this.request('channels-transfer-verified', { token }) === true
  };
  getURL() { return this.url; }
  isDestroyed() { return this.destroyed; }
  isLoadingMainFrame() { return this.loading; }
  getZoomFactor() { return this.zoom; }
  setZoomFactor(value: number) { this.zoom = value; this.write('zoom', { value }); }
  async loadURL(url: string) { await this.request('navigate', { url }); }
  async executeJavaScript<T = unknown>(code: string, _userGesture?: boolean): Promise<T> {
    const document = this.stamp;
    const result = await this.request('script', { code });
    if (document !== this.stamp) throw new Error('编辑页面已经改变');
    return result as T;
  }
  layout(data: Layout) {
    const key = JSON.stringify(data);
    if (this.lastLayout === key) return;
    this.lastLayout = key;
    this.write('layout', data);
  }
  moved() { this.write('move'); }
  setCanvasDrag(ticket: number) { this.write('canvas-drag', { ticket }); }
  reassertOrder() { this.write('reassert-order'); }
  focus() { this.write('focus'); }
  back() { this.write('back'); }
  reload() { this.write('reload'); }
  close() { this.stop(false); }
  async closeAndWait(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) { this.stop(false); return; }
    await new Promise<void>((resolve, reject) => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        this.child.removeListener('exit', done);
        reject(new Error('官方登录 WebView2 正在结束，请关闭后重试'));
      }, 5000);
      this.child.once('exit', done);
      this.stop(false);
    });
  }
}
