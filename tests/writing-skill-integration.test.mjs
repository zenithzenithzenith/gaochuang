import assert from 'node:assert/strict';
import fs from 'node:fs';
import { markdownToPlainText } from '../dist-electron/shared/markdown-plain.js';
import test from 'node:test';
import { generateForPlatform, adaptSharedArticle } from '../dist-electron/main/services/creator-model.js';
import { hasGeneratedMedia } from '../dist-electron/main/services/writing-skill.js';

const settings = {
  mode: 'llm', runtime: {
    id: 'writing-suite', provider: 'openai-compatible', baseUrl: 'https://example.invalid/v1',
    model: 'mock', label: 'fixture, no internet', vision: 'no', apiKey: 'mock', revision: 1
  }
};
const textMaterial = { id: 'legacy', kind: 'text', title: '开发记录', content: '只在我的电脑上试过。没有测速度。', imageNames: ['demo-shot-1.png'] };

function fixture(overrides = {}) {
  return {
    requestId: 'skill', platformId: 'csdn', instruction: '以已有记录写短稿', settings,
    materials: [textMaterial], currentDraft: null, counterpartDraft: null,
    availableImageIds: [], selectedImageIds: [], images: [], rewriteScope: null, ...overrides
  };
}

function responseFrom(text, calls) {
  return async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(text)}}]}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}

test('单独生成和共享母稿都接入 Skill 的简报→编稿→独立审稿回修；不送未选图片或旧稿', async () => {
  for(const sharedArticle of [false,true]) {
    const calls = [];
    const body = '只在我的电脑上试过。\n\n没有测速度。\n\n' + String.fromCharCode(96).repeat(3) + 'js\nconst x = 1;\n' + String.fromCharCode(96).repeat(3);
    const input = fixture({
      sharedArticle, currentDraft: { title:'旧稿', body:'旧稿特有文字 demo-shot-2.png', topics:[], imageIds:[] },
      materials:[{ ...textMaterial, content: textMaterial.content + '\n![假图](D:\\demo-assets\\demo-shot-2.png)' }],
      availableImageIds:['demo'], images:[{ id:'demo', name:'demo-shot-2.png', mimeType:'image/png', base64:'TESTBYTES' }]
    });
    const result = await generateForPlatform(input, { fetchImpl: responseFrom({title:'我的本机试跑',body,topics:['部署']}, calls) });
    assert.equal(calls.length,1);
    assert.equal(result.ok,true);
    assert.equal(result.draft.body,body);
    assert.deepEqual(result.draft.imageIds,[]);
    const request = JSON.stringify(calls[0]);
    for(const rule of ['zenithw-xhs-note-writer','【简报】','【按输入写】','【取证】','【独立审稿及回修】','短口述','锁定项']) assert.ok(request.includes(rule),rule);
    assert.doesNotMatch(request,/demo-shot|TESTBYTES|旧稿特有文字/);
    assert.match(request,/没有测速度/);
    const copy = adaptSharedArticle(result.draft,'xhs',{ platform:'xhs',imageIds:[] },'',[]);
    const angleBody = body + '\n\n保留示例 <command>。';
    const youtube = adaptSharedArticle({...result.draft,body:angleBody},'youtube',{ platform:'youtube',imageIds:[] },'',[]);
    assert.equal(youtube.body,markdownToPlainText(angleBody),'只在平台副本转换格式，不改母稿');
    assert.equal(copy.body,markdownToPlainText(body));
  }
});

test('含测试图、绝对图片路径、Markdown或HTML图片的模型稿件在自动模式也不会入稿', async () => {
  for(const fragment of ['demo-shot-1.png','D:\\qa\\real-name.jpeg','![图](https://example.invalid/x.png)','<img src="https://example.invalid/x.png">']) {
    assert.equal(hasGeneratedMedia(fragment),true,fragment);
    for(const sharedArticle of [false,true]) {
      const calls = [];
      const r = await generateForPlatform(fixture({sharedArticle,settings:{...settings,mode:'auto'}}), {
        fetchImpl: responseFrom({title:'测试稿',body:'正文内容。\n\n'+fragment,topics:['测试']},calls)
      });
      assert.equal(calls.length,1);
      assert.equal(r.ok,false);
      assert.equal(r.error.code,'INVALID_MODEL_OUTPUT');
      assert.equal(r.draft,undefined);
    }
  }
  assert.equal(hasGeneratedMedia('安装目录 D:\\dev\\project，可执行 npm run build。'),false);
});

test('稿外只显示本次素材提供的出处，遗漏配图不伪造稿内引用',async () => {
  const url='https://example.invalid/manual';
  const r=await generateForPlatform(fixture({instruction:'做份稿，需要实图。参考：'+url}), {
    fetchImpl:responseFrom({title:'草稿',body:'可核对的正文。',topics:[],usedSources:[url,'https://example.invalid/invented'],imagePending:true},[])
  });
  assert.equal(r.ok,true);
  assert.match(r.notice,/配图待补/);
  assert.ok(r.notice.includes(url));
  assert.doesNotMatch(r.notice,/invented/);
  assert.equal(r.draft.body,'可核对的正文。');
});
test('全新无 Key：用用户原指令生成发布说明与两张示例图，单篇母稿只转换平台格式', async () => {
  const instruction = '写一篇简要介绍，保留版本号，不要在正文中提及这条要求。';
  const source = fs.readFileSync(new URL('../demo-assets/sample-release-note.md',import.meta.url),'utf8');
  const imageIds = ['img1','img2'];
  let fetches = 0;
  const input = fixture({
    sharedArticle:true, instruction, settings:{mode:'auto',runtime:null,runtimeError:{kind:'invalid_config',message:'未配置连接',retryable:false}},
    materials:[{id:'release-note',kind:'text',title:'稿窗 v0.1.0 预览版发布说明',content:source},
      ...imageIds.map((id,i)=>({id,kind:'image',title:'demo-shot-'+(i+1)+'.png',content:'D:\\demo-assets\\demo-shot-'+(i+1)+'.png'}))],
    availableImageIds:imageIds, selectedImageIds:imageIds
  });
  const mock = {fetchImpl:async()=>{fetches++;throw Error('must not call a provider');}};
  const master = await generateForPlatform(input,mock);
  assert.equal(master.ok,true);
  assert.equal(master.modeUsed,'structured-local');
  assert.match(master.notice,/尚未配置.*本地示例.*未调用 AI/);
  assert.equal(fetches,0);
  for (const format of ['xhs','douyin','kuaishou','bilibili','youtube','wechat-channels','tiktok','csdn','zhihu','juejin','wechat-mp','devto']) {
    const copy=adaptSharedArticle(master.draft,format,{platform:format,imageIds:[]},source,imageIds);
    assert.ok(!copy.body.includes(instruction),format);
    assert.doesNotMatch(copy.body,/写作要求|配图说明|配图与核对位置|工作台双页总览图|demo-shot|img\d/,format);
    assert.match(copy.body,/v0\.1\.0/,format);
    assert.match(copy.body,/Electron 45\.5\.0/,format);
    assert.match(copy.body,/npm run build/,format);
    if(['xhs','douyin','kuaishou','bilibili','youtube','wechat-channels','tiktok'].includes(format)) {
      assert.doesNotMatch(copy.body,/^\s*(?:#{1,6}\s|>\s?|\x60{3,})|\*\*/,format);
      assert.equal(copy.body,markdownToPlainText(master.draft.body),format);
    } else {
      assert.match(copy.body,/^## /m,format);
      assert.equal(copy.body,master.draft.body,format);
    }
  }
  const xhs = adaptSharedArticle(master.draft,'xhs',{platform:'xhs',imageIds:[]},source,imageIds);
  assert.deepEqual(xhs.imageIds,imageIds);
  for (const platformId of ['xhs','csdn']) {
    const single=await generateForPlatform({...input,sharedArticle:false,platformId},mock);
    assert.equal(single.ok,true);
    assert.ok(!single.draft.body.includes(instruction));
    assert.doesNotMatch(single.draft.body,/写作要求|配图说明|demo-shot/);
    assert.match(single.draft.body,/v0\.1\.0/);
    if(platformId==='xhs') assert.doesNotMatch(single.draft.body,/^\s*(?:#{1,6}\s|>\s?|\x60{3,})|\*\*/m);
  }
  const promptOnly=await generateForPlatform({...input,materials:[],availableImageIds:[],selectedImageIds:[]},mock);
  assert.equal(promptOnly.ok,false);
  assert.equal(promptOnly.draft,undefined);
  assert.match(promptOnly.error.message,/文字素材.*配置外部模型/);
  assert.equal(fetches,0);
});