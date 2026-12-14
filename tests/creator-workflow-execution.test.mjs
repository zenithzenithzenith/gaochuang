import { workflowWriteDraftKey } from '../dist-electron/shared/creator-prototype.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CreatorOrchestrator } from '../dist-electron/main/creator-orchestrator.js';
import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';
import { createDefaultProjectV3 } from '../dist-electron/shared/project-migration.js';
import { arrangeWorkflowCards, fitWorkflowWebViewport } from '../dist-electron/shared/workspace-layout.js';
import { KNOWN_PLATFORM_IDS } from '../dist-electron/shared/creator-contract.js';

test('execution layout fits selected cards beside the dock without overlap or moving other cards', () => {
  const unrelated = { platform: 'devto', displayName: 'DEV', left: 600, top: 70, width: 400, height: 300,
    expandedHeight: 300, collapsed: true, zOrder: 90, userZoom: 1 };
  for (const [width, height] of [[720, 540], [1024, 768], [1520, 940], [1920, 1080]]) {
    for (const n of [1, 5, 12]) {
      const targets = KNOWN_PLATFORM_IDS.slice(0, n);
      const original = targets.includes(unrelated.platform) ? [] : [unrelated];
      const { cards, camera } = arrangeWorkflowCards(targets, original, width, height, 548);
      if (original.length) assert.equal(cards[0], unrelated);
      const rects = cards.filter(card => targets.includes(card.platform)).map(card => {
        assert.equal(card.collapsed, false);
        if (original.length) assert.ok(card.zOrder > unrelated.zOrder);
        const x = camera.panX + card.left * camera.zoom;
        const y = camera.panY + card.top * camera.zoom;
        return { x, y, r: x + card.width * camera.zoom, b: y + card.height * camera.zoom };
      });
      assert.equal(rects.length, n);
      for (let i = 0; i < rects.length; i++) {
        const a = rects[i];
        assert.ok(a.x >= 548 && a.y >= 36 && a.r <= width && a.b <= height, JSON.stringify(a));
        for (const b of rects.slice(i + 1)) assert.ok(a.r <= b.x || b.r <= a.x || a.b <= b.y || b.b <= a.y);
      }
    }
  }
});

test('shared execution uses one model call and a failed local write cannot hitchhike into another platform save', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gao-workflow-disk-'));
  // A test-owned temporary directory only, never the real workspace.
  try {
    const store = new ProjectDiskStore(directory);
    let project = createDefaultProjectV3(store.projectFilePath);
    const targets = ['csdn', 'xhs'];
    project.openPlatforms = targets;
    project.drafts.csdn = { ...project.drafts.csdn, title: 'Manual', body: 'Keep me.' };
    project = store.saveProject(project, 'Manual checkpoint', 'csdn').project;
    let rejectCsdn = true;
    let calls = 0;
    const orchestrator = new CreatorOrchestrator({
      shareArticleInBatch: true,
      getProject: () => project,
      getOpenPlatforms: () => targets.map(platform => ({ platform, visible: true, collapsed: false })),
      getSettings: () => ({ mode: 'structured-local', provider: 'openai-compatible', baseUrl: '', apiKey: '', model: '' }),
      executor: async input => {
        calls++;
        assert.equal(input.sharedArticle, true);
        return { ok: true, modeUsed: 'llm', platformId: input.platformId, modelLabel: 'fixture', latencyMs: 0,
          draft: { ...input.currentDraft, title: 'Generated', body: 'One shared draft.' } };
      },
      saveProject: (next, reason, platform) => platform === 'csdn' && rejectCsdn
        ? { ok: false, project, error: 'Injected write failure' }
        : store.saveProject(next, reason, platform),
      onProjectUpdated: saved => { project = saved; }
    });
    const submitted = orchestrator.submitRun({ instruction: 'Write an article', platformIds: targets,
      materialIds: [], workspaceWorkflow: true });
    const completed = await orchestrator.waitForRun(submitted.requestId);
    assert.equal(completed.workspaceWorkflow, true);
    assert.equal(completed.results.csdn.status, 'failed');
    assert.equal(completed.results.xhs.status, 'succeeded');
    assert.equal(calls, 1);
    const durable = () => new ProjectDiskStore(directory).loadProject();
    assert.equal(durable().drafts.csdn.body, 'Keep me.');
    assert.equal(durable().drafts.xhs.body, 'One shared draft.');
    assert.equal(orchestrator.getRuntimeState().pendingCandidatesByPlatform.csdn.draft.body, 'One shared draft.');
    rejectCsdn = false;
    assert.equal(orchestrator.acceptPendingCandidate('csdn').ok, true);
    assert.equal(orchestrator.getRuntimeState().activeRun.results.csdn.status, 'succeeded');
    assert.equal(durable().drafts.csdn.body, 'One shared draft.');
    assert.equal(calls, 1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('smaller cards still expose a desktop-sized web viewport', () => {
  for (const [w,h] of [[770,407],[470,280],[910,560]]) {
    const factor=fitWorkflowWebViewport(w,h);
    assert.ok(factor>=.2 && factor<=1);
    assert.ok(w/factor>=1360 && h/factor>=700);
  }
});

test('text-only workflow ignores stale video attachments for fast-hand and Bilibili and keeps full local text', async () => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'gao-social-route-'));
  try {
    const disk=new ProjectDiskStore(directory);
    let project=createDefaultProjectV3(disk.projectFilePath);
    const targets=['kuaishou','bilibili'];
    project.openPlatforms=targets;
    for(const id of targets)project.drafts[id].videoAssetId='old-video';
    const body='完整段落。'.repeat(230);
    let calls=0;
    const orchestrator=new CreatorOrchestrator({
      shareArticleInBatch:true,
      getProject:()=>project,
      getOpenPlatforms:()=>targets.map(platform=>({platform,visible:true,collapsed:false})),
      getSettings:()=>({ mode:'structured-local',provider:'openai-compatible',baseUrl:'',apiKey:'',model:'' }),
      executor:async i=>{calls++;return {ok:true,modeUsed:'llm',platformId:i.platformId,modelLabel:'fixture',latencyMs:0,
        draft:{...i.currentDraft,title:'Text article',body}};},
      saveProject:(p,r,id)=>disk.saveProject(p,r,id),
      onProjectUpdated:p=>{project=p;}
    });
    const run=orchestrator.submitRun({instruction:'Text only',platformIds:targets,workspaceWorkflow:true,materialIds:[]});
    const result=await orchestrator.waitForRun(run.requestId);
    assert.equal(calls,1);
    for(const id of targets){
      assert.equal(result.results[id].status,'succeeded');
      assert.equal(project.drafts[id].videoAssetId,null);
      assert.equal(project.drafts[id].body,body);
    }
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});



test('workflow receipt follows exact outgoing asset selection, not image count or save time', () => {
  const p=createDefaultProjectV3('receipt-check.json');
  p.material.images=[{id:'a',path:'image-a.png',sizeBytes:12},{id:'b',path:'image-b.png',sizeBytes:12}];
  p.drafts.xhs.imageIds=['a'];
  p.drafts.xhs.body='same body';
  const a=workflowWriteDraftKey(p,'xhs');
  p.drafts.xhs.updatedAt='2026-12-13 15:59:00';
  assert.equal(workflowWriteDraftKey(p,'xhs'),a);
  p.drafts.xhs.imageIds=['b'];
  const b=workflowWriteDraftKey(p,'xhs');
  assert.notEqual(b,a);
  p.drafts.xhs.body='edited body';
  assert.notEqual(workflowWriteDraftKey(p,'xhs'),b);
});
