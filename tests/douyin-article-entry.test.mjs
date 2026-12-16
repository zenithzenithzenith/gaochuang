import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { inspectDouyinArticleEntry, isOfficialDouyinArticleEntry, openDouyinArticleEntry, navigateDouyinArticleFromHome, fillDouyinArticleDraft } from '../dist-electron/main/adapters/douyin-article.js';

const home='https://creator.douyin.com/creator-micro/home';
const upload='https://creator.douyin.com/creator-micro/content/upload';
function mock({url=home, labels=[], picked=false, existingText='', fileTypes=[], body='', hidden=false}={}) {
  let clicks=[];
  class Control {
    constructor(label='', extra={}) { Object.assign(this,{innerText:label,isConnected:true,childElementCount:0},extra); }
    getAttribute(){return null;}
    getClientRects(){return [true];}
    closest(){return null;}
    contains(node){return node===this;}
    matches(){return false;}
    click(){clicks.push(this.innerText);}
  }
  const menu=labels.map(label=>new Control(label));
  const files=fileTypes.map(accept=>new Control('',{accept,files:picked?[{name:'owned.png'}]:[]}));
  const editors=existingText ? [new Control(existingText,{value:existingText})] : [];
  const document = {
    visibilityState:hidden?'hidden':'visible',body:{innerText:body},
    querySelectorAll(s){if(s.startsWith('video[src]'))return [];return s==='input[type="file"]'?files:s.startsWith('input[type="text"]')?editors:menu;}
  };
  const wc={executeJavaScript:source=>vm.runInNewContext(source,{
    URL,location:new URL(url),document,HTMLButtonElement:Control,
    getComputedStyle:()=>({visibility:'visible',display:'block',opacity:'1'})
  })};
  return { wc, clicks };
}
test('only verified official home allows exact navigation labels, never a publish action',async()=>{
  const h=mock({labels:['发布文章','发布图文','发布','保存草稿']});
  assert.equal((await openDouyinArticleEntry(h.wc,'text','open-home-menu')).clicked,true);
  assert.equal((await openDouyinArticleEntry(h.wc,'photo','open-home-menu')).clicked,true);
  assert.deepEqual(h.clicks,['发布文章','发布图文']);
  const different=mock({url:home.replace('https://','https://other.'),labels:['发布文章']});
  assert.equal((await openDouyinArticleEntry(different.wc,'text','open-home-menu')).clicked,false);
  assert.equal(isOfficialDouyinArticleEntry(upload,'upload'),true);
  assert.equal(isOfficialDouyinArticleEntry(upload+'-evil','upload'),false);
  assert.equal(isOfficialDouyinArticleEntry('https://creator.douyin.com@other.invalid/creator-micro/home','home'),false);
});
test('article continuation guards hidden, verification, duplicate buttons or nonblank page',async()=>{
  for(const attrs of [{hidden:true},{body:'安全验证'},{body:'操作过于频繁'},{labels:['我要发文','我要发文']},{existingText:'Do not overwrite'}]){
    const m=mock({url:upload,labels:['我要发文'],...attrs});
    assert.equal((await openDouyinArticleEntry(m.wc,'text','start-article')).clicked,false);
  }
  const valid=mock({url:upload,labels:['我要发文','发布']});
  assert.equal((await openDouyinArticleEntry(valid.wc,'text','start-article')).clicked,true);
  assert.deepEqual(valid.clicks,['我要发文']);
});
test('a single image-only picker is photo mode; video or multiple pickers do not qualify',async()=>{
  for (const [types,matches] of [[['image/png'],true],[['video/mp4'],false],[['image/png','image/jpeg'],false],[['video/mp4','image/png'],false]]){
    const m=mock({url:upload,fileTypes:types});
    const result=await inspectDouyinArticleEntry(m.wc,'photo');
    assert.equal(result.entry==='photo_picker',matches);
    assert.equal(m.clicks.length,0);
  }
});


test('a lost native navigation acknowledgment is observed and never clicked twice', async () => {
  const homeState={entry:'creative_home',modeSwitchAvailable:true,official:true,visible:true};
  const shown={entry:'photo_picker',modeSwitchAvailable:true,official:true,visible:true,photoInputs:1};
  let clickCount=0, probes=0;
  const wc={
    isDestroyed:()=>false,
    async executeJavaScript(script) {
      if (script.endsWith(',"open-home-menu")')) {
        clickCount++;
        throw new Error('编辑页面已经改变');
      }
      probes++;
      if (probes === 1) return {...homeState,modeSwitchAvailable:false};
      if (probes <= 3) return homeState;
      return shown;
    }
  };
  const out=await navigateDouyinArticleFromHome(wc,'photo',{intervalMs:2,timeoutMs:100});
  assert.equal(out.status,'entered');
  assert.equal(out.stage.entry,'photo_picker');
  assert.equal(clickCount,1);
  assert.ok(probes>=4);
});

test('real observed new article route writes title and exact full body, leaves summary and publish untouched', async()=>{
  const url='https://creator.douyin.com/creator-micro/content/post/article?enter_from=publish_page&type=new';
  let title='', body='', summary='', clicks=0, selectedField=null, omitEmpty=false;
  class Input { get value(){return title;}set value(v){title=v;} }
  const decorate=(e, type, hint)=>Object.assign(e,{
    tagName:type,isConnected:true,getClientRects:()=>[true],closest:()=>null,
    getAttribute:k=>k==='placeholder'?hint:null,dispatchEvent:()=>{},
    matches:s=>s.includes('文章标题')&&hint?.includes('文章标题')
  });
  const titleField=decorate(new Input(),'INPUT','请输入文章标题，最多不超过30个字');
  const summaryField=decorate({get value(){return summary;},set value(v){summary=v;}},'INPUT','添加内容摘要');
  const editor=decorate({
    get innerText(){return body.replace(/\n/g, ' ');},
    get childNodes(){
      return body?body.split('\n').filter(row=>!omitEmpty||row!=='').map(row=>{
        const child=row?{nodeType:3,nodeName:'#text',nodeValue:row}:{nodeType:1,nodeName:'BR'};
        return {nodeType:1,tagName:'P',childNodes:[child],firstChild:child};
      }):[];
    },
    focus(){selectedField=this;}
  },'DIV');
  editor.matches=s=>s.includes('ProseMirror');
  const publish={...decorate({},'BUTTON'),innerText:'发布',click(){clicks++;},childElementCount:0};
  const document={visibilityState:'visible',body:{innerText:''},
    querySelectorAll(s){if(s==='input[type="file"]'||s==='video[src]')return [];
      if(s.startsWith('input[type="text"]'))return [titleField,summaryField,editor];return[publish];},
    execCommand(cmd,_show,value){if(cmd!=='insertText'||selectedField!==editor)return false;body=value;return true;}
  };
  const wc={getURL:()=>url,isDestroyed:()=>false,executeJavaScript:async code=>vm.runInNewContext(code,{
    URL,location:new URL(url),document,HTMLInputElement:Input,HTMLButtonElement:class{},InputEvent:class{},
    getComputedStyle:()=>({visibility:'visible',display:'block',opacity:'1'})
  })};
  const draft={title:'文章回归标题',body:'第一段。\n\n末段内容完整。',imageIds:[]};
  const out=await fillDouyinArticleDraft(wc,draft,[],{intervalMs:2,timeoutMs:20});
  assert.equal(out.ok,true);
  assert.equal(out.details.descriptionVerified,true);
  assert.equal(title,draft.title);assert.equal(body,draft.body);assert.equal(summary,'');assert.equal(clicks,0);
  const again=await fillDouyinArticleDraft(wc,{...draft,body:'不能覆盖'},[],{intervalMs:2,timeoutMs:20});
  assert.equal(again.ok,false);assert.equal(body,draft.body);
  title='';body='';omitEmpty=true;
  const lost=await fillDouyinArticleDraft(wc,draft,[],{intervalMs:2,timeoutMs:20});
  assert.equal(lost.ok,false);
  assert.equal(lost.details.titleVerified,true);
  assert.equal(lost.details.descriptionVerified,false);
});


test('photo continuation cannot write to an unowned, nonblank or unsafe page', async () => {
  const url='https://creator.douyin.com/creator-micro/content/post/image?enter_from=publish_page&type=new';
  // There are no selected test files in this direct call; this represents a
  // manually opened photo draft and must not fall through to the article writer.
  const m=mock({url,existingText:'手动撰写内容'});
  m.wc.getURL=()=>url; m.wc.isDestroyed=()=>false;
  const result=await fillDouyinArticleDraft(m.wc,{title:'不能覆盖',body:'本文不应替换不同作者的现稿',imageIds:[]},[]);
  assert.equal(result.ok,false);assert.equal(result.status,'editor_not_ready');assert.deepEqual(m.clicks,[]);
});


test('photo editor recognizes only the single invisible ACE caret, not real one-character text', async()=>{
  let caption='\u200b', hiddenSuffix='';
  const makeFields=()=>{
    const cls={contains:v=>v==='ace-line'};
    const child={nodeType:3,nodeValue:caption};
    const wrapped={nodeType:1,tagName:'ACE-LEAF',childNodes:[child]};
    const line={nodeType:1,tagName:'DIV',classList:cls,childNodes:[wrapped],firstChild:wrapped,textContent:caption+hiddenSuffix};
    const base={isConnected:true,getClientRects:()=>[true],closest:()=>null};
    const title={...base,value:'',matches:s=>s.includes('添加作品标题'),getAttribute:()=>null};
    const body={...base,innerText:caption,childNodes:[line],firstElementChild:line,matches:s=>s.includes('editor-comp-publish'),
      getAttribute:k=>k==='data-placeholder'?'添加作品描述...':null};
    return [title,body];
  };
  const url='https://creator.douyin.com/creator-micro/content/post/image?enter_from=publish_page&type=new';
  const wc={executeJavaScript:async code=>vm.runInNewContext(code,{
    URL,location:new URL(url),HTMLButtonElement:class{},getComputedStyle:()=>({visibility:'visible',display:'block',opacity:'1'}),
    document:{visibilityState:'visible',body:{innerText:''},querySelectorAll:sel=>sel.startsWith('input[type="text"]')?makeFields():[]}
  })};
  let res=await inspectDouyinArticleEntry(wc,'photo');
  assert.equal(res.entry,'photo_editor');
  assert.equal(res.nonblank,false);
  hiddenSuffix='隐藏的创作内容';
  res=await inspectDouyinArticleEntry(wc,'photo');
  assert.equal(res.nonblank,true);
  hiddenSuffix=''; caption='猫';
  res=await inspectDouyinArticleEntry(wc,'photo');
  assert.equal(res.nonblank,true);
});


test('owned photo waits for affirmative blank caption and never repeats image selection or writing', async () => {
  const [{ mkdtemp, writeFile, unlink, rmdir }, { tmpdir }, { join }] = await Promise.all([
    import('node:fs/promises'), import('node:os'), import('node:path')
  ]);
  const dir = await mkdtemp(join(tmpdir(), 'gc-douyin-photo-'));
  const path = join(dir, 'isolated.png');
  try {
    await writeFile(path, 'mock bytes; no real site or browser request');
    const ready = { entry: 'photo_editor', official: true, visible: true, verification: false, accessLimited: false, photoOwned: true };
    for (const scenario of ['no-preview','never-ready','late-preview','editor-changed','late-caption','late-paste']) {
      const resolves=scenario!=='never-ready';
      let handoffs=0, writes=0, probes=0, reads=0, pastes=0, finished=false;
      const photoReadiness = { nonblankAuxiliaryCount:0, blankProfile:{ renderedCaretOnly:true,textCaretOnly:false } };
      const wc = {
        getURL: () => upload, isDestroyed: () => false,
        debugger: {
          isAttached: () => false, attach(){}, detach(){},
          async sendCommand(method) {
            if(method==='DOM.getDocument') return {root:{nodeId:1}};
            if(method==='DOM.querySelectorAll') return {nodeIds:[2]};
            if(method==='DOM.setFileInputFiles') handoffs++;
          }
        },
        async executeJavaScript(script) {
          if(script.includes(')("photo","inspect")')) return {...ready, entry:'photo_picker'};
          if(script.includes(')("photo","photo-probe"')) {
            probes++;
            return {...ready, nonblank:!resolves || probes === 1, photoReadiness};
          }
          if(script.includes(')("photo","photo-prepare-write"')) return {photoStepOk:true};
          if(script.includes(')("photo","photo-finish-title"')) { finished=true; return {photoStepOk:true}; }
          if(script.includes(')("photo","photo-paste-caption"')) { pastes++; return {photoStepOk:true,photoPasteHandled:true}; }
          if(script.includes(')("photo","photo-write-step"')) { writes++; return {photoStepOk:true}; }
          if(script.includes(')("photo","read-photo"')) {
            reads++;
            if (scenario==='late-paste') return {photoEditorInScope:true, nonblank:true, sameTitle:finished, sameBody:reads>1,
              readback:finished&&reads>1, photoPlaced:true, photoMediaVisible:true};
            if (scenario==='late-caption') return {photoEditorInScope:true, sameTitle:true, sameBody:reads>1,
              readback:reads>1, photoPlaced:true, photoMediaVisible:true};
            if (scenario==='editor-changed' && reads===2) return {readback:false, photoPlaced:false, photoMediaVisible:false};
            return {sameTitle:true, sameBody:true,readback:true,
              photoPlaced:(scenario==='late-preview'&&reads>=2)||scenario==='editor-changed',
              photoMediaVisible:scenario==='late-preview'&&reads>=2};
          }
          if(script.includes('DOM.setFileInputFiles')) throw new Error('unexpected path');
          return true;
        }
      };
      const out = await fillDouyinArticleDraft(wc, {title:'Title',body:scenario==='late-paste'?'First\nSecond':'Body',imageIds:['one']}, [{id:'one',path}],
        {intervalMs:5,timeoutMs:['late-caption','late-paste'].includes(scenario)?240:60});
      assert.equal(handoffs,1);
      assert.ok(probes >= 2);
      assert.equal(writes,resolves&&scenario!=='late-paste'?1:0);
      assert.equal(pastes,scenario==='late-paste'?1:0);
      if (scenario==='late-paste') assert.equal(reads,3);
      else if (scenario==='no-preview') assert.ok(reads>=1&&reads<=3);
      else assert.equal(reads,scenario==='never-ready'?0:2);
      assert.equal(out.status,['late-preview','late-caption','late-paste'].includes(scenario)?'filled_awaiting_confirm':
        scenario==='never-ready'?'photo_caption_pending':scenario==='editor-changed'?'field_fill_failed':'photo_preview_unverified');
      if (!resolves) assert.deepEqual(out.details.photoReadiness,photoReadiness);
    }
  } finally {
    await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(dir);
  }
});

test('official home photo subtitle exception permits only the observed strict navigation leaf', async()=>{
  const run=async ({matchingClass=true,inForm=false,other=false}={})=>{
    let clicks=0;
    const label=other?'发布':'发布图文';
    const visible={getClientRects:()=>[true],isConnected:true,getAttribute:()=>null};
    class Button {}
    const owner=Object.assign(new Button(),visible,{tagName:'BUTTON',innerText:label+' 副标题',childElementCount:1,
      matches:()=>true,contains:()=>true,closest:sel=>sel==='form'&&inForm?{}:null});
    const copy={tagName:'SPAN',classList:['copy-Verified'],parentElement:owner};
    const leaf={...visible,tagName:'SPAN',innerText:label,childElementCount:0,classList:[matchingClass?'title-Verified':'noise'],parentElement:copy,
      matches:()=>false,contains:e=>e===leaf,click(){clicks++;},closest:sel=>sel.startsWith('button,')?owner:null};
    const wc={executeJavaScript:async code=>vm.runInNewContext(code,{URL,location:new URL(home),HTMLButtonElement:Button,
      document:{visibilityState:'visible',body:{innerText:''},querySelectorAll:()=>[owner,leaf]},
      getComputedStyle:()=>({visibility:'visible',display:'block',opacity:'1'})})};
    const value=await openDouyinArticleEntry(wc,'photo','open-home-menu');
    return {clicks,clicked:value.clicked};
  };
  assert.deepEqual(await run(),{clicks:1,clicked:true});
  for (const attrs of [{matchingClass:false},{inForm:true},{other:true}])
    assert.deepEqual(await run(attrs),{clicks:0,clicked:false});
});

test('owned ACE photo caption sends native row breaks and exact readback rejects a flattened result', async()=>{
  const [{mkdtemp,writeFile,unlink,rmdir},{tmpdir},{join}] = await Promise.all([import('node:fs/promises'),import('node:os'),import('node:path')]);
  const dir=await mkdtemp(join(tmpdir(),'gc-ace-photo-'));
  const path=join(dir,'test.png');
  try {
    await writeFile(path,'local synthetic fixture bytes');
    for (const scenario of ['normal','flattened','stale-caret','foreign-caret','paste','paste-partial','remote-cover','local-cover']) {
      const flattened = scenario === 'flattened';
      const foreign = scenario === 'foreign-caret';
      const movedCaret = foreign || scenario === 'stale-caret';
      const paste = scenario.startsWith('paste'), partialPaste = scenario === 'paste-partial';
      const isCover = scenario.endsWith('-cover');
      const actions=[];
      const url='https://creator.douyin.com/creator-micro/content/post/image?enter_from=publish_page&type=new';
      let marker='',caption='',title='',focused=null,syntheticTail=null;
      const selection={focusNode:null,get anchorNode(){return this.focusNode;},focusOffset:0,isCollapsed:true,removeAllRanges(){},addRange(r){
        this.focusNode=r.start;this.focusOffset=r.offset;
      }};
      class Clip { constructor(_name, init){this.clipboardData=init.clipboardData;} }
      class Plain { setData(type,value){assert.equal(type,'text/plain');this.value=value;} }
      class NodeElement {}
      class Title { get value(){return title;} set value(next){title=next;} }
      const visible={isConnected:true,getClientRects:()=>[true],closest:()=>null,getAttribute:()=>null};
      const field=Object.assign(new Title(),visible,{matches:s=>s.includes('添加作品标题'),dispatchEvent(){}});
      const fileIcon={...visible,complete:true,naturalWidth:72,naturalHeight:72,currentSrc:'data:image/png;base64,fixture'};
      const image={...visible,parentElement:visible,complete:true,naturalWidth:900,naturalHeight:1200,
        currentSrc:scenario==='remote-cover'?'https://media.invalid/fixture.jpg':'blob:https://creator.douyin.com/fixture',
        matches:()=>false};
      const galleryCard={...visible,querySelectorAll(sel){return sel.includes('imgDel')?[fileIcon]:[image];}};
      const lineData=()=> (caption+'\u200b').split('\n').map(row=>{
        const br={nodeType:1,nodeName:'BR',tagName:'BR',classList:{contains:()=>false},childNodes:[]};
        const child=row?{nodeType:3,nodeName:'#text',nodeValue:row}:
          {nodeType:1,nodeName:'SPAN',tagName:'SPAN',childNodes:[br],firstChild:br};
        return {nodeType:1,tagName:'DIV',innerText:row,textContent:row,classList:{contains:s=>s==='ace-line'},childNodes:[child],firstChild:child};
      });
      const editor=Object.assign(new NodeElement(),visible,{matches:s=>s.includes('editor-comp-publish'),
        getAttribute:k=>k==='data-placeholder'?'添加作品描述...':null,
        focus(){focused=editor;selection.focusNode=editor;},contains:e=>e===editor||syntheticTail?.contains(e),
        dispatchEvent(event){caption=partialPaste?event.clipboardData.value.split('\n')[0]:event.clipboardData.value;return false;}});
      Object.defineProperties(editor,{innerText:{get:()=>caption+'\u200b'},childNodes:{get:lineData},children:{get:lineData},
        firstElementChild:{get:()=>lineData()[0]},lastElementChild:{get:()=>syntheticTail}});
      const document={visibilityState:'visible',body:{innerText:''},get activeElement(){return focused;},
        documentElement:{getAttribute:()=>marker},querySelectorAll:s=>s.startsWith('input[type="text"]')?[field,editor]:
          isCover&&s.startsWith('[class^="content-upload-"]')?[galleryCard]:[],
        createRange:()=>({start:null,offset:0,selectNodeContents(target){assert.equal(target,editor);this.start=target;},
          setStart(node,offset){this.start=node;this.offset=offset;},collapse(){},
          toString(){return this.start===syntheticTail?.lastChild ? this.start.nodeValue.slice(this.offset) : '';}}),
        getSelection:()=>selection,
        queryCommandSupported:cmd=>cmd==='insertParagraph',
        execCommand(cmd,_flag,arg){
          actions.push(cmd);
          if(cmd==='insertText'){
            caption+=arg;
            if(movedCaret&&actions.length===1){
              const row=lineData()[0];
              row.lastChild=row.firstChild;row.contains=node=>node===row||node===row.lastChild;
              syntheticTail=row;
              selection.focusNode=foreign?{}:row.lastChild;selection.focusOffset=0;
            }
          }else if(cmd==='insertParagraph'&&!flattened){
            if(syntheticTail){assert.equal(selection.focusNode,syntheticTail.lastChild);assert.equal(selection.focusOffset,10);}
            caption+='\n';syntheticTail=null;selection.focusNode=editor;
          }
          return true;
        }};
      editor.ownerDocument=document;
      const wc={getURL:()=>upload,isDestroyed:()=>false,debugger:{isAttached:()=>false,attach(){},detach(){},
        async sendCommand(method){if(method==='DOM.getDocument')return {root:{nodeId:1}};if(method==='DOM.querySelectorAll')return {nodeIds:[2]};}},
        async executeJavaScript(script){
          if(script.includes(')("photo","inspect")'))return {entry:'photo_picker',official:true,visible:true};
          if(!script.includes(')("photo",'))return true;
          marker=script.match(/"marker":"([a-z0-9-]+)"/)?.[1]??'';
          return vm.runInNewContext(script,{URL,location:new URL(url),document,Element:NodeElement,HTMLInputElement:Title,
            ClipboardEvent:paste?Clip:undefined,DataTransfer:paste?Plain:undefined,
            HTMLButtonElement:class{},InputEvent:class{}, getComputedStyle:()=>({visibility:'visible',display:'block',opacity:'1'})});
        }};
      const body='abcdefghij\n\nabcdefgh\n\nabcdefghijklmn';
      const result=await fillDouyinArticleDraft(wc,{title:'Test',body,imageIds:['one']},[{id:'one',path}],{intervalMs:1,timeoutMs:120});
      assert.deepEqual(actions,paste?[]:foreign?['insertText']:flattened?['insertText','insertParagraph']:
        ['insertText','insertParagraph','insertParagraph','insertText','insertParagraph','insertParagraph','insertText']);
      const verified=!flattened&&!foreign&&!partialPaste;
      assert.equal(result.details.titleVerified,verified);
      assert.equal(result.details.descriptionVerified,verified);
      assert.equal(result.details.photoCaptionEvidence.expectedLength,36);
      assert.equal(result.details.photoCaptionEvidence.expectedLineBreaks,4);
      assert.equal(result.details.photoCaptionEvidence.logicalLineBreaks,verified?4:0);
      assert.equal(result.details.captionProgress.writtenSteps,partialPaste?0:foreign?1:flattened?2:7);
      assert.equal(result.details.captionProgress.pasteVerified,paste&&verified);
      assert.equal(result.details.captionProgress.stopReason,partialPaste?'page_paste_not_verified':foreign?'selection_outside_caption':flattened?'prefix_mismatch':null);
      if(flattened) assert.equal(result.details.captionProgress.stopDiagnostic.expectedLength,11);
      assert.equal(result.details.photoVerified,scenario==='remote-cover');
      assert.equal(result.status,scenario==='remote-cover'?'filled_awaiting_confirm':verified?'photo_preview_unverified':'write_unconfirmed');
    }
  } finally {
    await unlink(path).catch(e=>{if(e.code!=='ENOENT')throw e;});await rmdir(dir);
  }
});

function createAcePhotoHarness({
  enablePaste = true,
  ignorePaste = false,
  useAceLeaf = false,
  omitHintOnBody = false,
  focusSetsSelection = true,
  titleMaxLength = 0,
  emptyCaretAndBr = false
} = {}) {
  const uploadUrl = 'https://creator.douyin.com/creator-micro/content/upload';
  const photoUrl = 'https://creator.douyin.com/creator-micro/content/post/image?enter_from=publish_page&type=new';
  let marker = '';
  let caption = '';
  let title = '';
  let focused = null;
  let titleFocused = false;
  let changeDispatched = false;
  let pasteEvents = 0;
  const actions = [];
  const selection = {
    focusNode: null,
    get anchorNode() { return this.focusNode; },
    focusOffset: 0,
    isCollapsed: true,
    removeAllRanges() { this.focusNode = null; },
    addRange(r) { this.focusNode = r.start; this.focusOffset = r.offset; }
  };
  class Clip { constructor(_name, init) { this.clipboardData = init.clipboardData; } }
  class Plain { setData(type, value) { assert.equal(type, 'text/plain'); this.value = value; } }
  class NodeElement {}
  class Title {
    get value() { return title; }
    set value(next) { title = titleMaxLength > 0 ? String(next).slice(0, titleMaxLength) : String(next); }
    get maxLength() { return titleMaxLength; }
  }
  class DomEvent { constructor(type) { this.type = type; } }
  const visible = { isConnected: true, getClientRects: () => [true], closest: () => null, getAttribute: () => null };
  const field = Object.assign(new Title(), visible, {
    matches: s => s.includes('添加作品标题'),
    getAttribute: k => (k === 'maxlength' && titleMaxLength > 0 ? String(titleMaxLength) : null),
    focus() { titleFocused = true; focused = field; },
    dispatchEvent(ev) { if (ev?.type === 'change') changeDispatched = true; return true; }
  });
  const lineData = () => {
    const rawRows = caption ? caption.split('\n') : [''];
    return rawRows.map(row => {
      const br = { nodeType: 1, nodeName: 'BR', tagName: 'BR', classList: { contains: () => false }, childNodes: [] };
      const wrapLeaf = (children) => useAceLeaf
        ? { nodeType: 1, nodeName: 'ACE-LEAF', tagName: 'ACE-LEAF', childNodes: children, firstChild: children[0] ?? null }
        : { nodeType: 1, nodeName: 'SPAN', tagName: 'SPAN', childNodes: children, firstChild: children[0] ?? null };
      if (!row && emptyCaretAndBr) {
        const caretNode = { nodeType: 3, nodeName: '#text', nodeValue: '\u200b' };
        const left = { nodeType: 1, nodeName: 'ACE-LEAF', tagName: 'ACE-LEAF', childNodes: [caretNode], firstChild: caretNode };
        const right = { nodeType: 1, nodeName: 'SPAN', tagName: 'SPAN', childNodes: [br], firstChild: br };
        return {
          nodeType: 1, tagName: 'DIV', innerText: '\u200b\n', textContent: '\u200b',
          classList: { contains: s => s === 'ace-line' },
          childNodes: [left, right], firstChild: left
        };
      }
      const child = row
        ? (useAceLeaf ? wrapLeaf([{ nodeType: 3, nodeName: '#text', nodeValue: row }]) : { nodeType: 3, nodeName: '#text', nodeValue: row })
        : wrapLeaf([br]);
      return {
        nodeType: 1, tagName: 'DIV', innerText: row, textContent: row,
        classList: { contains: s => s === 'ace-line' },
        childNodes: [child], firstChild: child
      };
    });
  };
  const editor = Object.assign(new NodeElement(), visible, {
    matches: s => s.includes('editor-comp-publish'),
    getAttribute: k => (!omitHintOnBody && k === 'data-placeholder' ? '添加作品描述...' : null),
    focus() {
      focused = editor;
      if (focusSetsSelection) selection.focusNode = editor;
    },
    contains: e => e === editor,
    dispatchEvent(event) {
      pasteEvents++;
      if (!ignorePaste) caption = event.clipboardData.value;
      return false;
    }
  });
  Object.defineProperties(editor, {
    innerText: { get: () => caption },
    childNodes: { get: lineData },
    children: { get: lineData },
    firstElementChild: { get: () => lineData()[0] },
    lastElementChild: { get: () => { const rows = lineData(); return rows[rows.length - 1] ?? null; } }
  });
  const doc = {
    visibilityState: 'visible',
    body: { innerText: '' },
    get activeElement() { return focused; },
    documentElement: { getAttribute: () => marker },
    querySelectorAll: s => s.startsWith('input[type="text"]') ? [field, editor] : [],
    createRange: () => ({
      start: null,
      offset: 0,
      selectNodeContents(target) { assert.equal(target, editor); this.start = target; this.offset = 0; },
      setStart(node, offset) { this.start = node; this.offset = offset; },
      setStartBefore(node) { this.start = node; this.offset = 0; },
      collapse() {},
      toString() { return ''; }
    }),
    getSelection: () => selection,
    queryCommandSupported: cmd => cmd === 'insertParagraph',
    execCommand(cmd, _flag, arg) {
      actions.push(cmd);
      if (cmd === 'insertText') caption += arg;
      else if (cmd === 'insertParagraph') caption += '\n';
      return true;
    }
  };
  editor.ownerDocument = doc;
  const wc = {
    getURL: () => uploadUrl,
    isDestroyed: () => false,
    debugger: {
      isAttached: () => false,
      attach() {},
      detach() {},
      async sendCommand(method) {
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
        if (method === 'DOM.querySelectorAll') return { nodeIds: [2] };
      }
    },
    async executeJavaScript(script) {
      if (script.includes(')("photo","inspect")')) return { entry: 'photo_picker', official: true, visible: true };
      if (!script.includes(')("photo",')) return true;
      marker = script.match(/"marker":"([a-z0-9-]+)"/)?.[1] ?? '';
      return vm.runInNewContext(script, {
        URL,
        location: new URL(photoUrl),
        document: doc,
        Element: NodeElement,
        HTMLInputElement: Title,
        ClipboardEvent: enablePaste ? Clip : undefined,
        DataTransfer: enablePaste ? Plain : undefined,
        HTMLButtonElement: class {},
        InputEvent: DomEvent,
        Event: DomEvent,
        getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' })
      });
    }
  };
  return {
    wc,
    getState: () => ({ title, caption, actions, pasteEvents, titleFocused, changeDispatched })
  };
}

test('photo editor handles >100-step multiline captions via paste while guarding step fallback, plus ACE-LEAF & blank selection', async () => {
  const [{ mkdtemp, writeFile, unlink, rmdir }, { tmpdir }, { join }] = await Promise.all([
    import('node:fs/promises'), import('node:os'), import('node:path')
  ]);
  const dir = await mkdtemp(join(tmpdir(), 'gc-photo-repro-'));
  const imgPath = join(dir, 'repro.png');
  try {
    await writeFile(imgPath, 'synthetic test image');
    const longBody = Array.from({ length: 55 }, (_, i) => `第${i + 1}行内容`).join('\n'); // 54 paragraph + 55 text = 109 steps

    // 1. >100 steps via single paste + blank editor without \u200b where focus() leaves selection null
    const pasteRun = createAcePhotoHarness({ enablePaste: true, useAceLeaf: true, omitHintOnBody: true, focusSetsSelection: false });
    const outPaste = await fillDouyinArticleDraft(
      pasteRun.wc,
      { title: '长文图集标题', body: longBody, imageIds: ['one'] },
      [{ id: 'one', path: imgPath }],
      { intervalMs: 1, timeoutMs: 200 }
    );
    assert.equal(outPaste.details.titleVerified, true);
    assert.equal(outPaste.details.descriptionVerified, true);
    assert.equal(outPaste.details.captionProgress.expectedSteps, 109);
    assert.equal(outPaste.details.captionProgress.pasteVerified, true);
    assert.equal(pasteRun.getState().titleFocused, true);
    assert.equal(pasteRun.getState().changeDispatched, true);

    // 2. Long captions may paste once, but cannot enter the per-row fallback beyond its cap.
    const stepBody = '第一段\n\n第二段\n\n' + Array.from({ length: 52 }, (_, i) => `条目${i + 1}`).join('\n');
    const stepRun = createAcePhotoHarness({ enablePaste: false, useAceLeaf: true, omitHintOnBody: true, focusSetsSelection: false });
    const outStep = await fillDouyinArticleDraft(
      stepRun.wc,
      { title: '分段图集标题', body: stepBody, imageIds: ['one'] },
      [{ id: 'one', path: imgPath }],
      { intervalMs: 1, timeoutMs: 200 }
    );
    assert.equal(outStep.details.captionProgress.stopReason, "caption_step_limit");
    assert.equal(outStep.details.captionProgress.writtenSteps, 0);

    // 3. Very large input also stops without a partial sequential write.
    const hugeBody = Array.from({ length: 260 }, (_, i) => `L${i + 1}`).join('\n'); // 519 steps
    const hugeRun = createAcePhotoHarness({ enablePaste: false });
    const outHuge = await fillDouyinArticleDraft(
      hugeRun.wc,
      { title: '超步数限制', body: hugeBody, imageIds: ['one'] },
      [{ id: 'one', path: imgPath }],
      { intervalMs: 1, timeoutMs: 120 }
    );
    assert.equal(outHuge.ok, false);
    assert.equal(outHuge.details.captionProgress.stopReason, 'caption_step_limit');
    assert.equal(outHuge.details.captionProgress.titleWritten, false);
    assert.equal(hugeRun.getState().title, '');

    // 4. A dispatched paste with handled=true never gets a second write, even if the editor is still blank.
    const ignoredPasteRun = createAcePhotoHarness({ enablePaste: true, ignorePaste: true, useAceLeaf: true, emptyCaretAndBr: true });
    const outFallback = await fillDouyinArticleDraft(
      ignoredPasteRun.wc,
      { title: '降级写入标题', body: '首行\n\n次行', imageIds: ['one'] },
      [{ id: 'one', path: imgPath }],
      { intervalMs: 1, timeoutMs: 120 }
    );
    assert.equal(ignoredPasteRun.getState().pasteEvents, 1);
    assert.equal(outFallback.details.captionProgress.stopReason, "page_paste_not_verified");
    assert.equal(outFallback.details.captionProgress.writtenSteps, 0);

    // 5. Title maxlength rejects cleanly without silent truncation, and newline in title rejects as invalid_draft
    const limitRun = createAcePhotoHarness({ enablePaste: true, titleMaxLength: 10 });
    const outLimit = await fillDouyinArticleDraft(
      limitRun.wc,
      { title: '超过十个字限制的标题内容', body: '第一行\n第二行', imageIds: ['one'] },
      [{ id: 'one', path: imgPath }],
      { intervalMs: 1, timeoutMs: 120 }
    );
    assert.equal(outLimit.ok, false);
    assert.equal(outLimit.details.captionProgress.stopReason, 'title_over_limit');
    assert.equal(limitRun.getState().title, '');

    const multilineTitle = await fillDouyinArticleDraft(
      limitRun.wc,
      { title: '第一行\n第二行', body: '正文', imageIds: ['one'] },
      [{ id: 'one', path: imgPath }]
    );
    assert.equal(multilineTitle.ok, false);
    assert.equal(multilineTitle.status, 'invalid_draft');
  } finally {
    await unlink(imgPath).catch(e => { if (e.code !== 'ENOENT') throw e; });
    await rmdir(dir);
  }
});

test('photo handoff pre-request abort does not poison retry attempt attribute', async () => {
  const [{ mkdtemp, writeFile, unlink, rmdir }, { tmpdir }, { join }] = await Promise.all([
    import('node:fs/promises'), import('node:os'), import('node:path')
  ]);
  const dir = await mkdtemp(join(tmpdir(), 'gc-photo-cleanup-'));
  const imgPath = join(dir, 'cleanup.png');
  try {
    await writeFile(imgPath, 'synthetic test image');
    const uploadUrl = 'https://creator.douyin.com/creator-micro/content/upload';
    const attrs = new Map();
    const inpAttrs = new Map();
    const input = {
      isConnected: true, accept: 'image/png', files: [], multiple: true,
      matches: () => false, closest: () => null,
      setAttribute(k, v) { inpAttrs.set(k, v); },
      removeAttribute(k) { inpAttrs.delete(k); },
      addEventListener() {}
    };
    const doc = {
      visibilityState: 'visible',
      body: { innerText: '' },
      documentElement: {
        hasAttribute: k => attrs.has(k),
        getAttribute: k => attrs.get(k) ?? null,
        setAttribute: (k, v) => attrs.set(k, v),
        removeAttribute: k => attrs.delete(k)
      },
      querySelector: sel => (inpAttrs.get('data-gc-douyin-photo-input') && sel.includes(inpAttrs.get('data-gc-douyin-photo-input'))) ? input : null,
      querySelectorAll: sel => sel === 'input[type="file"]' ? [input] : []
    };
    let queryCalls = 0;
    const wc = {
      getURL: () => uploadUrl,
      isDestroyed: () => false,
      debugger: {
        isAttached: () => false, attach() {}, detach() {},
        async sendCommand(method) {
          if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
          if (method === 'DOM.querySelectorAll') {
            queryCalls++;
            return { nodeIds: queryCalls === 1 ? [] : [2] };
          }
          if (method === 'DOM.setFileInputFiles') {
            // Simulate missing ack after request to prove attempt stays locked once requested
          }
        }
      },
      async executeJavaScript(script) {
        return vm.runInNewContext(script, {
          URL, location: new URL(uploadUrl), document: doc,
          HTMLButtonElement: class {}, getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' })
        });
      }
    };
    const first = await fillDouyinArticleDraft(wc, { title: 'T', body: 'B', imageIds: ['one'] }, [{ id: 'one', path: imgPath }]);
    assert.equal(first.status, 'photo_handoff_unverified');
    assert.equal(first.details.requested, false);
    assert.equal(attrs.has('data-gc-douyin-photo-attempt'), false);

    const second = await fillDouyinArticleDraft(wc, { title: 'T', body: 'B', imageIds: ['one'] }, [{ id: 'one', path: imgPath }], { intervalMs: 1, timeoutMs: 20 });
    assert.equal(second.status, 'photo_handoff_unverified');
    assert.equal(second.details.requested, true);
    assert.equal(attrs.has('data-gc-douyin-photo-attempt'), true);
  } finally {
    await unlink(imgPath).catch(e => { if (e.code !== 'ENOENT') throw e; });
    await rmdir(dir);
  }
});
