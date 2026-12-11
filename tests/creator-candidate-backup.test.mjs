import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CreatorOrchestrator } from '../dist-electron/main/creator-orchestrator.js';
import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';
import { KNOWN_PLATFORM_IDS, VIDEO_PLATFORM_IDS } from '../dist-electron/shared/creator-contract.js';

for (const id of KNOWN_PLATFORM_IDS) {
  test(id + ': accepting a candidate persists the exact pre-accept hand edit and keeps other drafts', async t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'gc-candidate-undo-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const disk=new ProjectDiskStore(root);
    let project=disk.loadProject();
    const other=id==='csdn'?'xhs':'csdn';
    project.drafts[other]={...project.drafts[other],title:'另一平台的稿件',body:'请勿改动'};
    let unlock;
    const gate=new Promise(r=>{unlock=r;});
    let rejectWrite=false;
    let updated=0;
    const orch=new CreatorOrchestrator({
      getProject:()=>project,
      getOpenPlatforms:()=>[{platform:id,bounds:{x:0,y:0,width:500,height:500},visible:true,collapsed:false}],
      getSettings:()=>({mode:'llm',provider:'openai-compatible',baseUrl:'',model:'',apiKey:''}),
      saveProject:(next,reason,platform)=>{
        if (rejectWrite) return {ok:false,project:next,savedAt:'',error:'模拟写盘失败'};
        return disk.saveProject(next,reason,platform);
      },
      onProjectUpdated:next=>{updated++;project=next;},
      executor:async input=>{
        await gate;
        return {ok:true,platformId:id,modeUsed:'llm',modelLabel:'fixture',latencyMs:1,
          draft:{...input.currentDraft,title:'候选稿标题',body:'候选正文'}};
      }
    });
    const submitted=orch.submitRun({instruction:'生成候选稿',materialIds:[],platformIds:[id]});
    assert.equal(submitted.accepted,true);
    project.drafts[id]={...project.drafts[id],title:'手稿首次修改',body:'精修之前的正文'};
    orch.markDraftEdited(id);
    unlock();
    await orch.waitForRun(submitted.requestId);
    const manual={...project.drafts[id],title:'最后一次手写标题',body:'必须精确恢复的手稿正文',imageIds:['fixture-image'],
      ...(VIDEO_PLATFORM_IDS.includes(id)?{videoAssetId:'fixture-video',coverAssetId:'fixture-cover'}:{})};
    project.drafts[id]=manual;
    orch.markDraftEdited(id);
    project=disk.saveProject(project).project;
    assert.equal(orch.getRuntimeState().pendingCandidatesByPlatform[id].draft.title,'候选稿标题');

    if(id==='tiktok'){
      const original=structuredClone(project);
      const originalState=orch.getRuntimeState();
      rejectWrite=true;
      const result=orch.acceptPendingCandidate(id);
      assert.equal(result.ok,false);
      assert.match(result.error,/模拟写盘失败/);
      assert.deepEqual(result.project,original);
      assert.deepEqual(project,original);
      assert.deepEqual(orch.getRuntimeState(),originalState);
      assert.equal(updated,0);
      assert.equal(new ProjectDiskStore(root).loadProject().drafts[id].title,manual.title);
      rejectWrite=false;
    }

    assert.equal(orch.acceptPendingCandidate(id).ok,true);
    const fresh=new ProjectDiskStore(root);
    const reopened=fresh.loadProject();
    assert.equal(reopened.drafts[id].title,'候选稿标题');
    const revision=reopened.revisions.find(r=>r.reason.startsWith('采纳 AI 候选稿前自动备份手稿')&&r.platform===id);
    assert.ok(revision);
    const restored=fresh.restoreRevisionForPlatform(reopened,revision.id,id);
    assert.equal(restored.ok,true);
    const final=new ProjectDiskStore(root).loadProject();
    assert.equal(final.drafts[id].title,manual.title);
    assert.equal(final.drafts[id].body,manual.body);
    assert.deepEqual(final.drafts[id].imageIds,manual.imageIds);
    if(VIDEO_PLATFORM_IDS.includes(id)){
      assert.equal(final.drafts[id].videoAssetId,manual.videoAssetId);
      assert.equal(final.drafts[id].coverAssetId,manual.coverAssetId);
    }
    assert.deepEqual(final.drafts[other],reopened.drafts[other]);
  });
}

test('a legacy backup with no target draft fails honestly and does not change disk or create a revision',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'gc-candidate-legacy-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new ProjectDiskStore(root);
  const p=store.loadProject();
  p.revisions.push({id:'legacy',createdAt:'2026-12-11',reason:'旧备份',platform:'tiktok',xhs:p.drafts.xhs,csdn:p.drafts.csdn,drafts:{}});
  const saved=store.saveProject(p);
  const before=fs.readFileSync(store.projectFilePath,'utf8');
  const restored=store.restoreRevisionForPlatform(saved.project,'legacy','tiktok');
  assert.equal(restored.ok,false);
  assert.match(restored.error,/不包含/);
  assert.equal(fs.readFileSync(store.projectFilePath,'utf8'),before);
});
