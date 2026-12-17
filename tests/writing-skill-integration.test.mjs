import assert from 'node:assert/strict';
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
    assert.equal(youtube.body,angleBody,'平台字段可约束，但复制不改母稿正文');
    assert.equal(copy.body,body);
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