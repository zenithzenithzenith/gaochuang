import { useEffect, useRef, useState } from 'react';
import { ONBOARDING_PLATFORMS, isOnboardingPlatform, type OnboardingAction, type OnboardingBridge, type OnboardingLive, type OnboardingView } from '../shared/onboarding-contract';
import { PLATFORM_DISPLAY_NAMES } from '../shared/creator-contract';
import type { PlatformId } from '../shared/types';
import { PlatformBrandIcon } from './components/PlatformBrandIcon';
import './onboarding.css';

const platforms: readonly PlatformId[] = [
  'xhs', 'douyin', 'wechat-channels', 'bilibili', 'kuaishou', 'wechat-mp',
  'zhihu', 'juejin', 'csdn', 'tiktok', 'youtube', 'devto',
];

const upcomingPlatforms = new Set<PlatformId>(['wechat-mp', 'youtube', 'tiktok', 'devto']);
const availablePlatforms = ONBOARDING_PLATFORMS;

const notes: Record<PlatformId, string> = {
  xhs: '图文与短视频', douyin: '图文与短视频', 'wechat-channels': '视频创作',
  bilibili: '专栏与视频', kuaishou: '图文与短视频', 'wechat-mp': '公众号文章',
  zhihu: '专栏文章', juejin: '技术文章', csdn: '技术文章', tiktok: '短视频',
  youtube: '视频创作', devto: '技术文章',
};

const steps = ['选择平台', '登录说明', '认识工作台'] as const;
const icons = {
  close: 'M6 6l12 12M18 6 6 18',
  arrow: 'M4.5 12h14m-5-5 5 5-5 5',
  back: 'M19.5 12h-14m5 5-5-5 5-5',
  check: 'm5 12 4 4L19 6',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4m0-14.2-1.4 1.4M6.3 17.7l-1.4 1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  moon: 'M20.5 14.4A8.7 8.7 0 0 1 9.6 3.5a8.8 8.8 0 1 0 10.9 10.9Z',
  write: 'M12 20h9M4 15.5 15.9 3.6l4.5 4.5L8.5 20H4v-4.5Z',
  frame: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5M9 9h6v6H9z',
  lock: 'M8 10V7a4 4 0 1 1 8 0v3M6 10h12a1 1 0 0 1 1 1v8H5v-8a1 1 0 0 1 1-1Zm6 4v2',
} as const;

function Icon({ name, size = 18 }: { name: keyof typeof icons; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d={icons[name]} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

export function OnboardingApp() {
  const query = new URLSearchParams(location.search);
  const themeFromUrl = query.get('theme') === 'dark' ? 'dark' : 'light';
  const phaseFromUrl = query.get('phase');
  const resumedStep = phaseFromUrl === 'login' ? 1 : phaseFromUrl === 'finish' ? 2 : 0;
  const [theme, setTheme] = useState<'light' | 'dark'>(themeFromUrl);
  const [step, setStep] = useState<0 | 1 | 2>(resumedStep);
  const [leaving, setLeaving] = useState(false);
  const [hasNavigated, setHasNavigated] = useState(false);
  const transitionTask = useRef<number | null>(null);
  const [picked, setPicked] = useState<PlatformId[]>([]);
  const pickedRef = useRef<PlatformId[]>([]);
  function updatePicked(platforms: PlatformId[]) { pickedRef.current = platforms; setPicked(platforms); }
  const [reviewIndex, setReviewIndex] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const initialStep = useRef(resumedStep);
  const bridge = (window as Window & {gaochuangOnboarding?:OnboardingBridge}).gaochuangOnboarding;
  const [managed,setManaged] = useState<OnboardingView|null>(null);
  const [setupLoaded,setSetupLoaded] = useState(!bridge);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const loginViewport=useRef<HTMLDivElement>(null);
  const scrollViewport=useRef<HTMLDivElement>(null);
  const syncManaged=useRef<(view:OnboardingView)=>void>(()=>undefined);
  const setup=managed?.setup;
  const active = setup ? setup.active : picked[reviewIndex];
  const loginState:OnboardingLive=managed?.live??'idle';

  syncManaged.current = view => {
    setManaged(view);
    if(!view.setup)return;
    const next=view.setup.phase==='choose'?0:view.setup.phase==='login'?1:2;
    if(next!==step)navigate(next);
  };
  useEffect(()=>{
    if(!bridge)return;
    let alive=true;
    const off=bridge.subscribe(view=>{if(alive)syncManaged.current(view);});
    void bridge.act({kind:'get'}).then(({view,error:failure})=>{
      if(!alive)return;
      if(view.setup)updatePicked(view.setup.selected);
      syncManaged.current(view);
      if(failure||phaseFromUrl&&!view.setup)setError(failure||'无法读取首次引导状态，请重开稿窗。');
      setSetupLoaded(true);
      if(view.setup?.phase==='login')void bridge.act({kind:'resume'});
    }).catch(()=>{if(alive){setSetupLoaded(true);setError('无法读取首次引导状态，请重开稿窗。');}});
    return ()=>{alive=false;off();};
  },[bridge,phaseFromUrl]);

  function togglePlatform(id: PlatformId) {
    const previous = pickedRef.current;
    const selected = previous.includes(id) ? previous.filter(platform=>platform!==id) : [...previous,id];
    if(setup&&bridge){
      try {
        const result=bridge.persistSelection(selected.filter(isOnboardingPlatform));
        if(!result.ok){setError(result.error||'所选平台暂未保存，请重试。');return;}
      } catch {setError('所选平台暂未保存，请重试。');return;}
    }
    setError('');updatePicked(selected);
  }

  async function act(action:OnboardingAction){
    if(!bridge||busy)return;
    setBusy(true);setError('');
    try{
      const result=await bridge.act(action);
      if(result.error)setError(result.error);
      else syncManaged.current(result.view);
    }catch{setError('这一步没有完成，请重试。');}
    finally{setBusy(false);}
  }
  useEffect(()=>{
    if(!bridge||!setup||step!==1||!active||managed?.nativeSeparate)return;
    const slot=loginViewport.current, scroller=scrollViewport.current;
    if(!slot||!scroller)return;
    let raf=0;
    const update=()=>{
      cancelAnimationFrame(raf);
      raf=requestAnimationFrame(()=>{
        const r=slot.getBoundingClientRect(), clip=scroller.getBoundingClientRect();
        const x=Math.max(r.left,clip.left), y=Math.max(r.top,clip.top);
        const width=Math.min(r.right,clip.right)-x, height=Math.min(r.bottom,clip.bottom)-y;
        void bridge.act({kind:'bounds',rect:width>0&&height>0?{x,y,width,height}:null}).catch(()=>undefined);
      });
    };
    const resize=new ResizeObserver(update);resize.observe(slot);resize.observe(scroller);
    update();
    const animation=window.setTimeout(update,430);
    scroller.addEventListener('scroll',update,{passive:true});
    window.addEventListener('resize',update);
    return ()=>{
      resize.disconnect();cancelAnimationFrame(raf);window.clearTimeout(animation);
      scroller.removeEventListener('scroll',update);window.removeEventListener('resize',update);
      void bridge.act({kind:'bounds',rect:null}).catch(()=>undefined);
    };
  },[step,active,managed?.nativeSeparate,!!setup,bridge]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    if (theme === 'light') document.querySelector('.welcome-workspace-backdrop img')?.removeAttribute('src');
  }, [theme]);
  useEffect(() => {
    if (initialStep.current === step) return;
    initialStep.current = step;
    heading.current?.focus({ preventScroll: true });
  }, [step]);
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => { if (event.key === 'Escape') window.close(); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, []);

  useEffect(() => () => { if (transitionTask.current !== null) window.clearTimeout(transitionTask.current); }, []);
  function navigate(next: 0 | 1 | 2) {
    if (next === step || transitionTask.current !== null) return;
    setHasNavigated(true);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setStep(next);
    setLeaving(true);
    transitionTask.current = window.setTimeout(() => {
      setStep(next);
      setLeaving(false);
      transitionTask.current = null;
    }, 125);
  }

  const artBrands: PlatformId[] = [...picked, ...availablePlatforms.filter(id => !picked.includes(id))].slice(0, 3);
  function nextTip() {
    if (reviewIndex + 1 < picked.length) setReviewIndex(reviewIndex + 1);
    else navigate(2);
  }

  // A first-run window never renders the manual guide's temporary copy while IPC hydrates.
  if(phaseFromUrl&&!setupLoaded)return <main className="welcome-stage" aria-busy="true" />;
  return (
    <main className="welcome-stage" data-onboarding-ready={setupLoaded ? '' : undefined} data-first-presentation={phaseFromUrl&&!hasNavigated ? '' : undefined}>
      <div className="welcome-workspace-backdrop" aria-hidden="true"><img alt="" /></div>
      <svg className="welcome-material-defs" width="0" height="0" aria-hidden="true" focusable="false">
        <defs>
          <filter id="welcome-frost" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
            {/* Blur only pigment. Reapply the original alpha so frosted glass does not become more opaque. */}
            <feColorMatrix type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1" />
            <feGaussianBlur stdDeviation="42" edgeMode="duplicate" />
            <feColorMatrix type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 1" />
            <feComposite in2="SourceGraphic" operator="in" />
          </filter>
        </defs>
      </svg>
        <header className="welcome-top">
          <span className="welcome-brand"><span className="welcome-mark"><Icon name="frame" size={17} /></span><strong>稿窗</strong></span>
          <span className="welcome-top-label">{phaseFromUrl||setup ? '首次设置' : '工作台指南'}</span>
          <div className="welcome-window-actions">
            <button type="button" className="welcome-icon-button" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label={theme === 'dark' ? '切到亮主题预览' : '切到暗主题预览'} title={theme === 'dark' ? '亮主题' : '暗主题'}><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button>
            <button type="button" className="welcome-icon-button welcome-close" aria-label={setup?'退出稿窗，保留引导进度':'关闭指南'} title={setup?'退出稿窗，保留引导进度':'关闭指南'} onClick={() => window.close()}><Icon name="close" /></button>
          </div>
        </header>

        <div className="welcome-body">
          <aside className="welcome-sidebar">
            <ol className="welcome-steps" aria-label="引导进度">
              {steps.map((label, i) => <li key={label} data-active={i === step || undefined} data-complete={i < step || undefined} aria-current={i === step ? 'step' : undefined}>
                <span className="welcome-step-number">{i < step ? <Icon name="check" size={13} /> : '0' + (i + 1)}</span><span>{label}</span>
              </li>)}
            </ol>
            <div className="welcome-art" aria-hidden="true">
              <span className="welcome-art-grid" />
              <div className="welcome-paper-stack">
                <div className="welcome-paper-back" />
                <div className="welcome-paper"><Icon name="write" size={21} /><i /><i /><i /></div>
                {artBrands.map((id, i) => <span key={id} className={'welcome-float-logo welcome-float-' + i}><PlatformBrandIcon platform={id} /></span>)}
              </div>
            </div>
            <p className="welcome-aside-note"><span />从一张稿子开始</p>
          </aside>

          <section className="welcome-content" aria-labelledby="welcome-heading">
            <div className="welcome-scroll" ref={scrollViewport}>
              <div className="welcome-pane" key={step} data-leaving={leaving || undefined}>
                <p className="welcome-eyebrow"><span />{['搭建你的工作台', '按自己的节奏连接', '从一张稿子开始'][step]}</p>
                <h1 id="welcome-heading" ref={heading} tabIndex={-1}>{['把常用平台放进稿窗', '登录，你说了算', '你的工作台，准备好了'][step]}</h1>
                {step === 0 && <>
                  <p className="welcome-intro">{setup ? '至少选择一个你常用的平台。完成三步后，稿窗只会打开你选中的工作卡。' : '先挑两三个常用平台看看。这里的选择只用于指南，不会改动你的工作台。'}</p>
                  <div className="welcome-platform-grid" role="group" aria-label="选择想了解的平台">
                    {platforms.map(id => {
                      const upcoming = upcomingPlatforms.has(id);
                      const chosen = picked.includes(id);
                      return <button className="welcome-platform" key={id} type="button" data-platform={id}
                        disabled={upcoming || !setupLoaded || busy || !!phaseFromUrl&&!setup} aria-pressed={upcoming ? undefined : chosen}
                        onClick={upcoming ? undefined : () => togglePlatform(id)}>
                        <span className="welcome-platform-icon"><PlatformBrandIcon platform={id} /></span>
                        <span className="welcome-platform-copy"><strong>{PLATFORM_DISPLAY_NAMES[id]}</strong><small>{upcoming ? '敬请期待' : notes[id]}</small></span>
                        {chosen && <span className="welcome-ticked" aria-hidden="true"><Icon name="check" size={12} /></span>}
                      </button>;
                    })}
                  </div>
                </>}
                {step === 1 && setup && active && <div className="welcome-actual-login" key={active}>
                  <div className="welcome-login-top">
                    <span className="welcome-platform-icon"><PlatformBrandIcon platform={active} /></span>
                    <div><strong>{PLATFORM_DISPLAY_NAMES[active]}</strong><small>{setup.selected.findIndex(id=>id===active)+1} / {setup.selected.length} 个平台</small></div>
                    <span className="welcome-status" role="status"><Icon name={loginState==='editor_ready'?'check':'lock'} size={13} />
                      {{idle:'等候打开官方窗口',loading:'正在核对创作页',login_required:'等待官方登录',verification:'请在官方页面完成验证',editor_ready:'已进入创作页',unavailable:'页面未就绪'}[loginState]}</span>
                  </div>
                  <p className="welcome-intro">请逐个平台确认登录说明。按官方页面提示扫码或验证；只有进入创作页才会标为已登录。未完成登录的平台仍需在工作台登录后才能填稿。</p>
                  {managed?.nativeSeparate ? <div className="welcome-native-login">
                    <p>{loginState==='editor_ready'?'已确认进入官方创作页。':'官方登录在单独窗口里进行，完成后会回到这一步。'}</p>
                    {loginState!=='editor_ready' && <button className="welcome-next" disabled={busy} onClick={()=>void act({kind:'open-official'})}>打开官方登录窗 <Icon name="arrow" size={16} /></button>}
                  </div> : <div className="welcome-official-viewport" ref={loginViewport} aria-label="平台官方登录页面" />}
                  <nav className="welcome-login-list" aria-label="所选平台">
                    {setup.selected.map(id=><button type="button" disabled={busy} key={id} aria-current={id===active?'step':undefined} aria-label={PLATFORM_DISPLAY_NAMES[id]} title={PLATFORM_DISPLAY_NAMES[id]} data-mark={setup.marks[id]} data-explained={setup.explained.includes(id)||undefined} onClick={()=>void act({kind:'activate',platform:id})}><PlatformBrandIcon platform={id} /></button>)}
                    {loginState==='unavailable'&&<button type="button" className="welcome-quiet welcome-retry" disabled={busy} onClick={()=>void act({kind:'retry'})}>重试</button>}
                    {managed?.nativeSupported&&!managed.nativeSeparate&&loginState!=='editor_ready'&&<button type="button" className="welcome-quiet welcome-retry" disabled={busy} onClick={()=>void act({kind:'open-official'})}>独立登录窗</button>}
                  </nav>
                </div>}
                {step === 1 && !setup && <>
                  <p className="welcome-intro">登录在各平台的创作页完成。指南不会访问账号，也不会替你登录。</p>
                  {active ? <div className="welcome-login-card" key={active}>
                    <div className="welcome-login-top">
                      <span className="welcome-platform-icon"><PlatformBrandIcon platform={active} /></span>
                      <div><strong>{PLATFORM_DISPLAY_NAMES[active]}</strong><small>{notes[active]}</small></div>
                      <span className="welcome-status"><Icon name="lock" size={13} />未在指南中验证</span>
                    </div>
                    <p>回到工作台后，可从「平台」打开这张工作卡，再按官方页面的提示登录。</p>
                    <nav className="welcome-login-list" aria-label="所选平台">
                      {picked.map((id, i) => <button type="button" key={id} aria-label={PLATFORM_DISPLAY_NAMES[id]} aria-current={i === reviewIndex ? 'step' : undefined} title={PLATFORM_DISPLAY_NAMES[id]} onClick={() => setReviewIndex(i)}><PlatformBrandIcon platform={id} /></button>)}
                    </nav>
                  </div> : <div className="welcome-login-card"><p>还没选平台。你可以返回选择，也可以先了解工作台。</p></div>}
                </>}
                {step === 2 && <>
                  <p className="welcome-intro">{setup ? '进入工作台后先添加模型，再从底部发起创作。稿窗只写入编辑页，不替你发布。' : '从素材到草稿，决定权一直在你手里。想重新看时，打开「视图 → 新手引导」。'}</p>
                  <div className="welcome-preview-flow">
                    {[['设置', '从左栏的「模型配置」添加你要用的模型。', '01'], ['写作', '把素材放进画布，从底部「AI 创作」开始。', '02'], ['核对', '先核对草稿，再写入对应平台的编辑页。', '03']].map(([label, desc, num]) => <div key={num}>
                      <span>{num}</span><div><strong>{label}</strong><p>{desc}</p></div><Icon name="arrow" size={16} />
                    </div>)}
                  </div>
                </>}
                {error&&<p className="welcome-error" role="alert">{error}</p>}
              </div>
            </div>
            <footer className="welcome-footer">
              <div className="welcome-footer-left">
                {step === 0 ? <div className="welcome-count" role="status" aria-live="polite"><span key={picked.length}>{picked.length}</span> / {availablePlatforms.length} 已选</div> :
                  <button type="button" className="welcome-quiet" disabled={busy} onClick={() => {
                    if(setup){void act({kind:'back'});return;}
                    if (step === 1 && reviewIndex > 0) setReviewIndex(reviewIndex - 1);
                    else navigate(step === 2 && picked.length > 0 ? 1 : 0);
                  }}><Icon name="back" size={15} />返回</button>}
              </div>
              <div className="welcome-footer-actions">
                {step===0&&<button type="button" className="welcome-next" disabled={!setupLoaded||!picked.length||busy||!!phaseFromUrl&&!setup} onClick={()=>{
                  if(setup){void act({kind:'begin',selected:picked.filter(isOnboardingPlatform)});return;}
                  setReviewIndex(0);navigate(1);
                }}>继续 <Icon name="arrow" size={17} /></button>}
                {step===1&&<button type="button" className="welcome-next" disabled={busy||!setupLoaded||!!phaseFromUrl&&!setup||!!setup&&!isOnboardingPlatform(active)}
                    onClick={()=>setup?void act({kind:'next'}):nextTip()}>
                    {setup ? (setup.selected.some(id=>id!==active&&!setup.explained.includes(id))?'确认说明，下一平台':'确认说明，继续') : reviewIndex+1<picked.length?'下一平台':'继续'} <Icon name="arrow" size={17} />
                </button>}
                {step===2&&setup&&<button type="button" className="welcome-quiet" disabled={busy} onClick={()=>void act({kind:'finish',openModel:false})}>进入工作台</button>}
                {step===2&&<button type="button" className="welcome-next" disabled={busy||!setupLoaded||!!phaseFromUrl&&!setup} onClick={()=>setup?void act({kind:'finish',openModel:true}):window.close()}>
                  {setup?'进入并配置模型':'进入工作台'} <Icon name="arrow" size={17} />
                </button>}
              </div>
            </footer>
          </section>
        </div>
    </main>
  );
}
