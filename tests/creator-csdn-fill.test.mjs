import test from 'node:test';
import assert from 'node:assert/strict';
import { fillCsdnDraft, CSDN_EDITOR_URL } from '../dist-electron/main/adapters/csdn.js';

function fixture({seed = '', seedTitle = '', truncate = false, url = CSDN_EDITOR_URL, media = false, ambiguous = false, focus = true, titleReadyAt = 1, switchAt = 0} = {}) {
  let body = seed;
  let title = seedTitle;
  let writing = 0;
  let reads = 0;
  const draft = { platform:'csdn', title:'薄荷测试稿', body:'完整第一段。\n\n这段也必须成功写入。', imageIds:[], topics:[] };
  const wc = {
    getURL:()=>switchAt && reads >= switchAt ? CSDN_EDITOR_URL+'?articleId=9001' : url,
    loadURL:()=>{throw Error('must not reload current editor');},
    isDestroyed:()=>false,
    debugger:{
      isAttached:()=>true,
      sendCommand:async (method, args)=>{
        if(method==='Input.insertText'){
          body+=truncate ? args.text.split('\n')[0] : args.text;
          writing++;
        }
        if(method==='Input.dispatchKeyEvent'&&args.type==='rawKeyDown'){
          if(args.key==='Backspace') body='';
          if(args.key==='Enter') body+='\n';
        }
        return {};
      }
    },
    executeJavaScript:async script=>{
      if(script.includes('const href = location.href')){
        reads++;
        return {url:wc.getURL(),state:'editor_ready',markdownHasMedia:media,markdownControlsAmbiguous:ambiguous,hasMdEditor:true,hasTitleInput:reads>=titleReadyAt,
          mdText:body,titleValue:title,previewImages:[],markdownImageLinks:[]};
      }
      if(script.includes('(nextTitle)')){writing++;title=draft.title;return {ok:true};}
      if(script.includes('range.selectNodeContents(md)'))return focus;
      throw Error('unexpected script, no save or publish allowed');
    }
  };
  return {wc,draft,get body(){return body;},get writes(){return writing;}};
}

test('CSDN fill protects another short article even when the title is identical', async()=>{
  const f=fixture({seed:'未保存短稿',seedTitle:'薄荷测试稿'});
  const result=await fillCsdnDraft(f.wc,f.draft,[]);
  assert.equal(result.status,'existing_content');
  assert.equal(f.body,'未保存短稿');
  assert.equal(f.writes,0);
});

test('CSDN fill reads back the whole article and rejects a partial write', async()=>{
  const healthy=fixture();
  assert.equal((await fillCsdnDraft(healthy.wc,healthy.draft,[])).status,'filled_verified');
  const truncated=fixture({truncate:true});
  const result=await fillCsdnDraft(truncated.wc,truncated.draft,[]);
  assert.equal(result.ok,false);
  assert.equal(result.status,'filled_partial');
  assert.equal(result.details.bodyVerified,false);
});

test('CSDN fill reports a missing selected image before writing anything', async () => {
  const f = fixture();
  f.draft.imageIds = ['selected-but-missing'];
  const result = await fillCsdnDraft(f.wc, f.draft, []);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'image_file_missing');
  assert.equal(f.writes, 0);
});

test('CSDN preserves a preexisting draft with different Markdown indentation', async () => {
  const f = fixture({seed:'example();\n\n解释', seedTitle:'薄荷测试稿'});
  f.draft.body = '    example();\n\n解释';
  const result = await fillCsdnDraft(f.wc, f.draft, []);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'existing_content');
  assert.equal(f.writes, 0);
});


test('CSDN allows only caret and whitespace filler on a genuinely new Markdown editor', async () => {
  const f = fixture({seed:'\u200B\n\uFEFF\u00A0',seedTitle:'\u200B'});
  assert.equal((await fillCsdnDraft(f.wc,f.draft,[])).status,'filled_verified');
  assert.equal(f.body,f.draft.body);
});

test('CSDN preserves a blank-looking existing draft, embedded media, and ambiguous controls', async () => {
  for(const [seed,mode] of [
    [{url:CSDN_EDITOR_URL+'?articleId=7001',seed:'\u200B'},'existing_content'],
    [{media:true,seed:'\u200B'},'existing_content'],
    [{ambiguous:true,seed:'\u200B'},'editor_unavailable'],
    [{seed:'\u200B旧稿',seedTitle:'薄荷测试稿'},'existing_content']
  ]) {
    const f=fixture(seed);
    assert.equal((await fillCsdnDraft(f.wc,f.draft,[])).status,mode);
    assert.equal(f.writes,0);
  }
});

test('CSDN stops before clearing if active body control cannot be confirmed', async () => {
  const f=fixture({seed:'\u200B',focus:false});
  assert.equal((await fillCsdnDraft(f.wc,f.draft,[])).status,'editor_unavailable');
  assert.equal(f.body,'\u200B');
});

test('CSDN waits for a late title field without reloading the current Markdown editor', async () => {
  const f = fixture({titleReadyAt: 3});
  assert.equal((await fillCsdnDraft(f.wc,f.draft,[])).status, 'filled_verified');
  assert.equal(f.body,f.draft.body);
});

test('CSDN leaves a different draft untouched if the page switches while waiting', async () => {
  const f = fixture({titleReadyAt: 2, switchAt: 2});
  const result = await fillCsdnDraft(f.wc,f.draft,[]);
  assert.equal(result.status, 'editor_unavailable');
  assert.match(result.message, /已切换/);
  assert.equal(f.writes, 0);
});
