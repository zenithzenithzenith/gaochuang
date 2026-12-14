import test from 'node:test';
import assert from 'node:assert/strict';
import { fillCsdnDraft, CSDN_EDITOR_URL } from '../dist-electron/main/adapters/csdn.js';

function fixture({seed = '', seedTitle = '', truncate = false} = {}) {
  let body = seed;
  let title = seedTitle;
  let writing = 0;
  const draft = { platform:'csdn', title:'薄荷测试稿', body:'完整第一段。\n\n这段也必须成功写入。', imageIds:[], topics:[] };
  const wc = {
    getURL:()=>CSDN_EDITOR_URL,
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
        return {url:CSDN_EDITOR_URL,state:'editor_ready',hasMdEditor:true,hasTitleInput:true,
          mdText:body,titleValue:title,previewImages:[],markdownImageLinks:[]};
      }
      if(script.includes('(nextTitle)')){writing++;title=draft.title;return true;}
      if(script.includes('range.selectNodeContents(md)'))return true;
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
