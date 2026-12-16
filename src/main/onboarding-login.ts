import { BaseWindow, BrowserWindow, screen, WebContentsView, type Rectangle } from 'electron';
import { classifyWindowOpen, isAllowedPlatformCardUrl } from '../shared/navigation';
import { type OnboardingLive, type OnboardingPlatform } from '../shared/onboarding-contract';
import { WebViewCard } from './webview-card';

export type OnboardingLoginSource=WebContentsView['webContents']|WebViewCard;
interface Options {
  guide: BrowserWindow;
  platform: OnboardingPlatform;
  label: string;
  partition: string;
  url: string;
  native?: {exe:string;profile:string};
  changed: () => void;
  probe: (source:OnboardingLoginSource)=>Promise<OnboardingLive>;
}
const LOGIN_ORIGINS: Partial<Record<OnboardingPlatform,readonly string[]>> = {
  csdn:['https://open.weixin.qq.com','https://graph.qq.com','https://api.weibo.com','https://github.com'],
  zhihu:['https://open.weixin.qq.com','https://graph.qq.com','https://api.weibo.com'],
  juejin:['https://open.weixin.qq.com','https://github.com'],
  xhs:['https://open.weixin.qq.com'],
  'wechat-channels':['https://open.weixin.qq.com']
};
export function safeOnboardingLoginUrl(platform:OnboardingPlatform, url: string, allowBlank = false) {
  if (allowBlank && url==='about:blank') return true;
  if (isAllowedPlatformCardUrl(platform,url)) return true;
  try {
    const u=new URL(url);
    return u.protocol==='https:' && !u.username && !u.password && (!u.port || u.port==='443') &&
      (LOGIN_ORIGINS[platform]??[]).includes(u.origin);
  } catch { return false; }
}

export class OnboardingLoginSurface {
  private view: WebContentsView | null=null;
  private window: BaseWindow | null=null;
  private native: WebViewCard | null=null;
  private readonly popups=new Set<BrowserWindow>();
  private failed=false;
  private nativeFallback=false;
  private readonly preferredSteps=new Set<string>();
  private closed=false;
  private shuttingDown: Promise<void>|null=null;
  private rect: Rectangle|null=null;
  constructor(private readonly options:Options) {}

  get separate() { return !!this.options.native && this.nativeFallback; }
  get nativeSupported() { return !!this.options.native; }
  get active() { return !!this.view || (this.window!==null&&!this.window.isDestroyed()); }
  get source() { return this.native??this.view?.webContents??null; }

  start(): void {
    if(this.closed||this.active||this.options.guide.isDestroyed())return;
    this.failed=false;
    if(this.options.native) this.startNative();
    else this.startEmbedded();
    this.options.changed();
  }

  private startEmbedded() {
    const {guide,partition,platform,url,changed}=this.options;
    const view=new WebContentsView({webPreferences:{partition,contextIsolation:true,sandbox:true,nodeIntegration:false}});
    this.view=view;
    view.setVisible(false);
    view.setBorderRadius(12);
    view.setBackgroundColor('#ffffff');
    guide.contentView.addChildView(view);
    const wc=view.webContents;
    const protect=(contents: typeof wc) => {
      contents.on('will-navigate',(event,to)=>{if(!safeOnboardingLoginUrl(platform,to))event.preventDefault();});
      contents.on('will-redirect',(event,to)=>{if(!safeOnboardingLoginUrl(platform,to))event.preventDefault();});
    };
    protect(wc);
    wc.setWindowOpenHandler(details=>{
      if(!safeOnboardingLoginUrl(platform,details.url,true))return {action:'deny'};
      const route=classifyWindowOpen(platform,details.url,details.features);
      if(route==='in-card'){void wc.loadURL(details.url).catch(()=>undefined);return {action:'deny'};}
      if(route==='external')return {action:'deny'};
      return {action:'allow',overrideBrowserWindowOptions:{width:870,height:680,parent:guide,autoHideMenuBar:true,
        webPreferences:{partition,contextIsolation:true,sandbox:true,nodeIntegration:false}}};
    });
    wc.on('did-create-window',child=>{
      this.popups.add(child);
      protect(child.webContents);
      child.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      child.once('closed',()=>{this.popups.delete(child);changed();});
    });
    wc.on('did-start-navigation',(_event,_url,_same,mainFrame)=>{if(mainFrame){this.failed=false;changed();}});
    wc.on('did-navigate',()=>changed());
    wc.on('did-navigate-in-page',()=>changed());
    wc.on('did-fail-load',(_event,code,_reason,_url,isMainFrame)=>{
      if(isMainFrame&&code!==-3){this.failed=true;changed();}
    });
    wc.on('render-process-gone',()=>{this.failed=true;changed();});
    this.layout(this.rect);
    void wc.loadURL(url).catch(()=>{});
  }

  private startNative() {
    const {guide,native,platform,url,label,changed}=this.options;
    if(!native||(platform!=='douyin'&&platform!=='wechat-channels'))return;
    // The static QR slot owns this HWND, not the workspace. A frameless owned host makes WebView2
    // visible on a transparent guide without depending on layered-child compositor support.
    const independent=this.nativeFallback;
    const owner=new BaseWindow({parent:guide,modal:independent,frame:independent,movable:independent,resizable:independent,
      width:independent?865:360,height:independent?625:320,minWidth:independent?540:180,minHeight:independent?470:130,
      skipTaskbar:true,show:false,title:label+' · 官方登录窗口',backgroundColor:'#ffffff',autoHideMenuBar:true});
    this.window=owner;
    const source=new WebViewCard(native.exe,platform,owner.getNativeWindowHandle(),native.profile,kind=>{
      if(kind==='error')this.failed=true;
      changed();
    });
    this.native=source;
    const layout=()=>{
      if(owner.isDestroyed()||source.isDestroyed())return;
      const b=owner.getContentBounds();
      const dpi=screen.getDisplayMatching(b).scaleFactor;
      source.layout({visible:true,x:0,y:0,width:Math.round(b.width*dpi),height:Math.round(b.height*dpi),exclude:[]});
    };
    owner.on('resize',layout);
    owner.on('moved',()=>source.moved());
    owner.once('closed',()=>{
      this.options.guide.removeListener('move',this.placeNative);
      this.options.guide.removeListener('resize',this.placeNative);
      this.window=null;
      if(this.native===source)this.native=null;
      this.shuttingDown=source.closeAndWait();
      void this.shuttingDown.catch(()=>{this.failed=true;changed();});
      changed();
    });
    this.options.guide.on('move',this.placeNative);
    this.options.guide.on('resize',this.placeNative);
    if(independent)owner.show();else this.placeNative();
    layout();
    void source.loadURL(url).catch(()=>{if(!source.isDestroyed()){this.failed=true;changed();}});
  }

  private placeNative=()=>{
    const owner=this.window,guide=this.options.guide,r=this.rect;
    if(!owner||owner.isDestroyed()||guide.isDestroyed()||this.nativeFallback)return;
    if(!r||r.width<180||r.height<130){if(owner.isVisible())owner.hide();return;}
    const g=guide.getContentBounds();
    owner.setBounds({x:g.x+r.x,y:g.y+r.y,width:r.width,height:r.height});
    if(!owner.isVisible()&&guide.isVisible())owner.showInactive();
    this.native?.moved();
  };

  layout(rect:Rectangle|null) {
    this.rect=rect;
    this.placeNative();
    if(!this.view||this.view.webContents.isDestroyed())return;
    if(!rect||rect.width<180||rect.height<130){this.view.setVisible(false);return;}
    this.view.setBounds(rect);
    this.view.setVisible(true);
  }

  async openIndependentNative() {
    if(!this.options.native)return;
    if(this.nativeFallback&&this.window&&!this.window.isDestroyed()){this.window.focus();return;}
    if(this.window&&!this.window.isDestroyed())this.window.destroy();
    if(this.shuttingDown)await this.shuttingDown;
    this.nativeFallback=true;
    this.start();
  }

  async retry() {
    if(this.shuttingDown)await this.shuttingDown;
    if(!this.active){this.start();return;}
    const source=this.source;
    if(!source||source.isDestroyed())return;
    this.failed=false;
    this.preferredSteps.clear();
    try { await source.loadURL(this.options.url); } catch { this.failed=true; }
    this.options.changed();
  }

  // These two public KuaiShou controls were observed in this order on the real site.
  // It is only a switch of login method; it doesn't click terms, send a code, or submit login.
  private async preferKuaishouQr(source: OnboardingLoginSource, url: string) {
    if(this.options.platform!=='kuaishou')return false;
    const origin=new URL(url).origin;
    const action=origin==='https://cp.kuaishou.com' ? {selector:'a,button,[role="button"],.login',label:'立即登录'} :
      origin==='https://passport.kuaishou.com' ? {selector:'.platform-switch.platform-switch-pc',label:'扫码登录'} : null;
    if(!action||this.preferredSteps.has(origin))return false;
    const clicked=await source.executeJavaScript<boolean>(`(()=>{
      if(location.origin!==${JSON.stringify(origin)})return false;
      const action=${JSON.stringify(action)};
      const hits=[...document.querySelectorAll(action.selector)].filter(el=>el.innerText?.trim()===action.label&&
        el.getClientRects().length>0&&!el.closest('[hidden],[inert]')&&getComputedStyle(el).visibility==='visible');
      const direct=hits.filter(el=>!hits.some(other=>other!==el&&el.contains(other)));
      if(direct.length!==1)return false;
      direct[0].click();
      return true;
    })()`);
    if(clicked)this.preferredSteps.add(origin);
    return clicked;
  }

  async probe():Promise<OnboardingLive>{
    const source=this.source;
    if(this.failed)return 'unavailable';
    if(!source||source.isDestroyed())return 'idle';
    if(source.isLoadingMainFrame())return 'loading';
    const url=source.getURL();
    if(!isAllowedPlatformCardUrl(this.options.platform,url))return safeOnboardingLoginUrl(this.options.platform,url)?'login_required':'loading';
    try{
      if(await this.preferKuaishouQr(source,url))return 'loading';
      const result=await this.options.probe(source);
      return !this.closed&&this.source===source&&!source.isDestroyed()&&!source.isLoadingMainFrame()&&source.getURL()===url?result:'loading';
    }catch{return source.isDestroyed()?'unavailable':'loading';}
  }

  async close() {
    if(!this.closed) {
      this.closed=true;
      for(const popup of this.popups)if(!popup.isDestroyed())popup.destroy();
      const view=this.view;
      this.view=null;
      try{if(view&&!this.options.guide.isDestroyed())this.options.guide.contentView.removeChildView(view);}catch{}
      if(view&&!view.webContents.isDestroyed()){
        view.webContents.session.flushStorageData();
        view.webContents.close();
      }
      if(this.window&&!this.window.isDestroyed())this.window.destroy();
    }
    if(this.shuttingDown)await this.shuttingDown;
  }
}
