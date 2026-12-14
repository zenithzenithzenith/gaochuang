import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CreatorOrchestrator } from '../dist-electron/main/creator-orchestrator.js';
import { CreatorSessionStore } from '../dist-electron/main/creator-session-store.js';
import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';

const targets=['csdn','xhs'];
const sharedBody='一篇批量共用的原稿。\n\n保持段落和内容。';
const makeInput=()=>({ instruction:'测试共用原稿', platformIds:targets, materialIds:[], workspaceWorkflow:true });
const tempRoot=fs.realpathSync(os.tmpdir());

function sandbox(t, impl) {
  const dir=fs.mkdtempSync(path.join(tempRoot,'gao-workflow-recovery-'));
  t.after(() => {
    const resolved=fs.realpathSync(dir);
    assert.equal(path.dirname(resolved),tempRoot);
    assert.ok(path.basename(resolved).startsWith('gao-workflow-recovery-'));
    fs.rmSync(resolved,{recursive:true,force:true});
  });
  const disk=new ProjectDiskStore(dir);
  let project=disk.loadProject();
  project.openPlatforms=targets;
  project.drafts.csdn.body='原来手写的 CSDN 草稿。';
  project=disk.saveProject(project,'种子手稿','csdn').project;
  let calls=0, rejectSave=false;
  const start=()=>{
    const session=new CreatorSessionStore(dir);
    const o=new CreatorOrchestrator({
      shareArticleInBatch:true,
      getProject:()=>project,
      getOpenPlatforms:()=>targets.map(platform=>({platform,visible:true,collapsed:false})),
      getSettings:()=>({mode:'llm',provider:'openai-compatible',baseUrl:'',apiKey:'',model:''}),
      executor:async input=>{
        calls++;
        const result=await impl?.(input,calls);
        return result ?? {ok:true,platformId:input.platformId,modeUsed:'llm',modelLabel:'offline',latencyMs:1,
          draft:{...input.currentDraft,title:'本批次共用标题',body:sharedBody}};
      },
      saveProject:(next,reason,id)=>id==='csdn'&&rejectSave ? {ok:false,project,error:'injected'} : disk.saveProject(next,reason,id),
      onProjectUpdated:next=>{project=next;},
      onRuntimeStateChanged:state=>{if(state.activeRun)session.setRun(o.getSessionCheckpoint(state.activeRun));}
    });
    if(session.lastRun)o.restoreSessionCheckpoint(session.lastRun);
    return {o,session};
  };
  return {start,get calls(){return calls},get project(){return project},rejectSave(value){rejectSave=value;}};
}

test('failed platform save keeps an actionable candidate after restart; acceptance never regenerates',async t=>{
  const f=sandbox(t);
  f.rejectSave(true);
  const first=f.start();
  const id=first.o.submitRun(makeInput()).requestId;
  const complete=await first.o.waitForRun(id);
  assert.equal(complete.results.csdn.status,'failed');
  assert.equal(complete.results.xhs.status,'succeeded');
  assert.equal(f.calls,1);
  assert.equal(f.project.drafts.csdn.body,'原来手写的 CSDN 草稿。');
  first.session.flush();
  const restart=f.start();
  const restored=restart.o.getRuntimeState();
  assert.equal(restored.activeRun.requestId,id);
  assert.equal(restored.pendingCandidatesByPlatform.csdn.draft.body,sharedBody);
  assert.equal(f.calls,1);
  f.rejectSave(false);
  assert.equal(restart.o.acceptPendingCandidate('csdn').ok,true);
  assert.equal(f.project.drafts.csdn.body,sharedBody);
  assert.equal(f.calls,1);
  restart.session.flush();
  const subsequent=f.start();
  assert.equal(subsequent.o.getRuntimeState().pendingCandidatesByPlatform.csdn,undefined);
});

test('only retry reuses the original article after restart under the same batch and leaves sibling untouched',async t=>{
  let release;
  const gate=new Promise(r=>{release=r});
  const f=sandbox(t, async (_input,calls)=>{if(calls===1)await gate;});
  const first=f.start();
  const id=first.o.submitRun(makeInput()).requestId;
  await Promise.resolve();
  assert.equal(first.o.cancelRun({requestId:id,platformIds:['csdn']}).ok,true);
  release();
  const complete=await first.o.waitForRun(id);
  assert.equal(complete.results.csdn.status,'aborted');
  assert.equal(complete.results.xhs.status,'succeeded');
  first.session.flush();
  const retry=f.start();
  const sibling=structuredClone(retry.o.getRuntimeState().activeRun.results.xhs);
  const response=retry.o.retryPlatform({platformId:'csdn'});
  assert.equal(response.accepted,true,response.message);
  assert.equal(response.requestId,id);
  const final=await retry.o.waitForRun(id);
  assert.equal(final.workspaceWorkflow,true);
  assert.deepEqual(final.platformIds,targets);
  assert.equal(final.results.csdn.status,'succeeded');
  assert.match(final.results.csdn.notice,/未再次调用模型/);
  assert.deepEqual(final.results.xhs,sibling);
  assert.equal(f.project.drafts.xhs.body,sharedBody);
  assert.equal(f.project.drafts.csdn.body,sharedBody);
  assert.equal(f.calls,1);
});

test('an entirely failed batch may retry one target in place and cache the newly available shared article',async t=>{
  const f=sandbox(t,async (input,calls)=>{
    assert.equal(input.sharedArticle,true);
    if(calls===1)return {ok:false,platformId:input.platformId,modeUsed:'llm',modelLabel:'offline',latencyMs:1,error:{code:'TIMEOUT',retryable:true,message:'timed out'}};
  });
  const {o}=f.start();
  const id=o.submitRun(makeInput()).requestId;
  const first=await o.waitForRun(id);
  assert.equal(first.results.xhs.status,'failed');
  assert.equal(o.retryPlatform({platformId:'csdn'}).requestId,id);
  const second=await o.waitForRun(id);
  assert.equal(second.results.csdn.status,'succeeded');
  assert.equal(second.results.xhs.status,'failed');
  assert.equal(o.retryPlatform({platformId:'xhs'}).requestId,id);
  const third=await o.waitForRun(id);
  assert.equal(third.results.xhs.status,'succeeded');
  assert.equal(f.calls,2);
  assert.equal(f.project.drafts.csdn.body,f.project.drafts.xhs.body);
});


test('candidate checkpoint reports persistence failure and remains accessible in memory', async t => {
  const root=fs.mkdtempSync(path.join(tempRoot,'gao-workflow-recovery-'));
  t.after(() => {
    const resolved=fs.realpathSync(root);
    assert.equal(path.dirname(resolved),tempRoot);
    assert.ok(path.basename(resolved).startsWith('gao-workflow-recovery-'));
    fs.rmSync(resolved,{recursive:true,force:true});
  });
  const session=new CreatorSessionStore(root);
  const checkpoint={
    snapshot:{requestId:'isolated-candidate',instruction:'fixture',workspaceWorkflow:true,platformIds:['csdn'],materialIds:[],createdAt:'2026-12-13',finishedAt:'2026-12-13',results:{}},
    pendingCandidates:{csdn:{requestId:'isolated-candidate',platformId:'csdn',platformEpoch:1,modeUsed:'llm',modelLabel:'offline',createdAt:'2026-12-13',instruction:'fixture',draft:{platform:'csdn',title:'候选',body:sharedBody,topics:[],imageIds:[],updatedAt:null,generatedBy:'llm',modelLabel:'offline'}}}
  };
  const sessionFile=path.join(root,'creator-session.json');
  fs.mkdirSync(sessionFile); // Force the atomic rename to fail without touching any unrelated path.
  assert.equal(session.setRun(checkpoint),false);
  assert.equal(session.lastRun.pendingCandidates.csdn.draft.body,sharedBody);
  fs.rmdirSync(sessionFile);
  assert.equal(session.setRun(checkpoint),true);
  assert.equal(new CreatorSessionStore(root).lastRun.pendingCandidates.csdn.draft.body,sharedBody);
});
