import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { CreatorOrchestrator } from '../dist-electron/main/creator-orchestrator.js';
import { preparePlainTextDraftForPlatform } from '../dist-electron/shared/markdown-plain.js';
import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';
import { CreatorSessionStore } from '../dist-electron/main/creator-session-store.js';
import { createModelRequestLimiter } from '../dist-electron/main/services/model-request-limiter.js';
const ids = ['xhs','csdn','kuaishou','bilibili','juejin','zhihu'];
const body = '# 共用正文\n\n这是六个平台共用的正文。\n\nnpm run build';
function fixture(t, impl) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-creator-session-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const store = new ProjectDiskStore(root);
  let project = store.loadProject();
  let calls = 0;
  const orch = new CreatorOrchestrator({
    shareArticleInBatch: true,
    getSettings: () => ({ mode:'llm',provider:'openai-compatible',baseUrl:'',apiKey:'',model:'' }),
    getProject: () => project,
    getOpenPlatforms: () => ids.map(platform => ({platform,bounds:{x:0,y:0,width:300,height:400},visible:true,collapsed:false})),
    saveProject: (next, reason, pid) => { const saved=store.saveProject(next,reason,pid); assert.equal(saved.ok,true); project=saved.project; return saved; },
    executor: async input => {
      calls++;
      await impl?.(input);
      return {ok:true,platformId:input.platformId,modeUsed:'llm',modelLabel:'fixture',latencyMs:1,draft:{
        ...input.currentDraft,title:'同一篇文章的标题，长度超过二十个字，再测试平台标题限制',
        body,topics:['同一篇文章'],modelLabel:'fixture',generatedBy:'llm'
      }};
    }
  });
  return {root,orch,get project(){return project},get calls(){return calls}};
}

test('six platforms use one article and preserve unrelated drafts and target title limits', async t => {
  const f=fixture(t,input=>{
    assert.equal(input.sharedArticle,true);
    assert.equal(input.materials.some(x=>x.id==='private-xhs'),false);
  });
  f.project.notes.push({id:'private-xhs',kind:'text',title:'小红书专用',content:'不应进入共用文章',boundPlatformIds:['xhs']});
  const other=structuredClone(f.project.drafts.tiktok);
  const run=f.orch.submitRun({instruction:'生成一篇文章',materialIds:[],platformIds:ids});
  const end=await f.orch.waitForRun(run.requestId);
  assert.equal(f.calls,1);
  assert.ok(ids.every(id=>end.results[id].status==='succeeded'));
  for (const id of ids) {
    assert.equal(f.project.drafts[id].body, preparePlainTextDraftForPlatform(id, {title:'',body}).body);
  }
  assert.equal(f.project.drafts.csdn.body,body);
  assert.doesNotMatch(f.project.drafts.xhs.body,/^#+\s/m);
  assert.ok(f.project.drafts.xhs.title.length<=20);
  assert.deepEqual(f.project.drafts.tiktok,other);
});

test('instruction-only batch ignores unselected bundled demo, but checks commands from selected material', async t => {
  let expectSelected = false;
  const f=fixture(t,input=>{
    assert.equal(input.materials.some(note=>note.id==='actual'),expectSelected);
    assert.equal(input.materials.some(note=>note.content.includes('GaoChuang.exe')),false);
  });
  f.project.material={...f.project.material,sourcePath:'C:/app/demo-assets/sample-release-note.md',title:'示例',content:'运行：\u0060npm start\u0060、\u0060GaoChuang.exe\u0060'};
  f.project.notes.push({id:'actual',kind:'text',title:'正式素材',content:'运行 \u0060npm test\u0060 来验证',boundPlatformIds:['xhs']});
  let run=f.orch.submitRun({instruction:'写一篇短文',materialIds:[],platformIds:ids});
  let end=await f.orch.waitForRun(run.requestId);
  assert.ok(ids.every(id=>end.results[id].status==='succeeded'));
  assert.ok(ids.every(id=>end.results[id].factCheck.extractedCommands.length===0));
  expectSelected=true;
  run=f.orch.submitRun({instruction:'写一篇短文',materialIds:['actual'],platformIds:ids});
  end=await f.orch.waitForRun(run.requestId);
  assert.ok(ids.every(id=>end.results[id].factCheck.missingCommands.includes('npm test')));
});

test('cancelling one copy does not abort shared generation or write that target', async t => {
  let release;
  const gate=new Promise(r=>{release=r});
  let signal;
  const f=fixture(t,async input=>{signal=input.signal;await gate});
  const before=structuredClone(f.project.drafts.xhs);
  const run=f.orch.submitRun({instruction:'同篇文章',materialIds:[],platformIds:ids});
  await Promise.resolve();
  f.orch.cancelRun({requestId:run.requestId,platformIds:['xhs']});
  assert.equal(signal.aborted,false);
  release();
  const end=await f.orch.waitForRun(run.requestId);
  assert.equal(f.calls,1);
  assert.equal(end.results.xhs.status,'aborted');
  assert.deepEqual(f.project.drafts.xhs,before);
  assert.equal(end.results.csdn.status,'succeeded');
});

test('restart restores a composer draft, leaves an empty selection empty, and does not auto-submit a stopped job', async t => {
  const f=fixture(t);
  const disk=new CreatorSessionStore(f.root);
  disk.setOpen(true);
  disk.setDraft({instruction:'保留尚未提交的输入',platformIds:[],materialIds:['note-a','note-a']});
  disk.setRun({snapshot:{requestId:'restart-fixture',instruction:'上次提交指令',materialIds:[],platformIds:['csdn'],
    createdAt:'2026-12-11T00:00:00Z',finishedAt:null,results:{csdn:{requestId:'restart-fixture',
      platformId:'csdn',platformEpoch:4,status:'running',startedAt:'2026-12-11T00:00:00Z'}}}});
  disk.flush();
  const reopened=new CreatorSessionStore(f.root);
  assert.equal(reopened.open,true);
  assert.deepEqual(reopened.draft,{instruction:'保留尚未提交的输入',platformIds:[],materialIds:['note-a']});
  f.orch.restoreSessionCheckpoint(reopened.lastRun);
  assert.equal(f.orch.getRuntimeState().activeRun.results.csdn.status,'aborted');
  assert.equal(f.calls,0);
  const retry=f.orch.retryPlatform({platformId:'csdn',requestId:'restart-fixture'});
  assert.equal(retry.accepted,true);
  const end=await f.orch.waitForRun(retry.requestId);
  assert.equal(f.calls,1);
  assert.equal(end.instruction,'上次提交指令');
  assert.equal(end.results.csdn.platformEpoch,5);
});

test('model queue starts at most two and discards a cancelled waiting job', async () => {
  const run=createModelRequestLimiter(2);
  let release;
  const gate=new Promise(r=>{release=r});
  const first=run(()=>gate);
  const second=run(()=>gate);
  const controller=new AbortController();
  let third=false;
  let fourth=false;
  const rejected=assert.rejects(run(async()=>{third=true},controller.signal),/cancelled/);
  controller.abort();
  const later=run(async()=>{fourth=true});
  await Promise.resolve();
  assert.equal(fourth,false);
  release();
  await Promise.all([first,second,rejected,later]);
  assert.equal(third,false);
  assert.equal(fourth,true);
});
