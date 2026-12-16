import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultProjectV3 } from '../dist-electron/shared/project-migration.js';
import { editorWriteOutcome, workflowWriteDraftKey } from '../dist-electron/shared/creator-prototype.js';
import {
  evaluateWorkflowBatchItem,
  listAddableLocalDraftCandidates,
  summarizeWorkflowBatchItems,
  validateWorkflowBatchRequest
} from '../dist-electron/shared/workflow-batch.js';

function makeProject() {
  const project = createDefaultProjectV3();
  project.openPlatforms = ['xhs', 'csdn', 'juejin', 'kuaishou', 'douyin'];
  project.drafts.xhs = {
    ...project.drafts.xhs,
    title: '小红书测试标题',
    body: '小红书正文内容，用于批量填入验证。',
    topics: ['效率工具']
  };
  project.drafts.csdn = {
    ...project.drafts.csdn,
    title: 'CSDN 技术教程标题',
    body: '## 架构说明\n\n这里是 CSDN 正文内容。',
    topics: ['Electron']
  };
  project.drafts.juejin = {
    ...project.drafts.juejin,
    title: '掘金已有本地稿',
    body: '这是此前项目中已经写好的掘金本地稿件，无需再次调用 AI 生成。',
    topics: ['前端']
  };
  project.drafts.kuaishou = {
    ...project.drafts.kuaishou,
    title: '快手超长图文测试',
    body: '这是一段用于测试快手图文超过五百字待压缩状态的合成文本。'.repeat(24),
    topics: ['工具'],
    videoAssetId: null
  };
  project.drafts.douyin = {
    ...project.drafts.douyin,
    title: '',
    body: '',
    topics: []
  };
  project.drafts.youtube = {
    ...project.drafts.youtube,
    title: 'YouTube Local Draft',
    body: 'Native card delivery only',
    topics: []
  };
  return project;
}

function makeWorkflowRun(platformIds = ['xhs', 'csdn', 'kuaishou']) {
  const results = {};
  for (const id of platformIds) {
    results[id] = {
      platform: id,
      status: 'succeeded',
      source: 'llm',
      updatedAt: '2026-12-16T00:00:00.000Z'
    };
  }
  return {
    requestId: 'req-batch-1',
    createdAt: '2026-12-16T00:00:00.000Z',
    finishedAt: '2026-12-16T00:00:05.000Z',
    workspaceWorkflow: true,
    platformIds,
    results
  };
}

const ready = platform => ({platform, state:'editor_ready', zoomFactor:1, url:''});

test('登录、验证及未就绪页面不能默认勾选，全选与主进程提交也不能绕过', () => {
  const project = makeProject();
  const run = makeWorkflowRun();
  for (const platformId of ['csdn','kuaishou','juejin']) {
    const source = platformId === 'juejin' ? 'local-draft' : 'workflow';
    const draftKey = workflowWriteDraftKey(project,platformId);
    const args = {platformId,source,project,workflowRun:run,isOpenPlatform:true};
    for (const pageStatus of [undefined,{state:'loading'},{state:'unknown'},{state:'draftbox'},
      {state:'login_required'},{...ready(platformId),loginPhase:'verification'},{...ready(platformId),hostFailed:true}]) {
      const item = evaluateWorkflowBatchItem({...args,pageStatus});
      assert.equal(item.defaultSelected,false);
      assert.equal(item.canSelectForWrite,false);
      assert.deepEqual(summarizeWorkflowBatchItems([item]).selectableIds,[]);
      assert.equal(item.actionKind,'refresh-page');
      const result = validateWorkflowBatchRequest({requestId:run.requestId,items:[{platformId,source,draftKey}]},
        {run,project,pendingCandidatesByPlatform:{},isAlreadyVerified:()=>false,isPartialOnCurrentPage:()=>false,pageStatus:()=>pageStatus});
      assert.equal(result.decisions[0].action,'block');
    }
    assert.equal(evaluateWorkflowBatchItem({...args,pageStatus:ready(platformId)}).canSelectForWrite,true);
  }
});

test('抖音选图后未读回时锁住当前页，修改本地稿或开启新任务也不能重传', () => {
  const project = makeProject();
  const run = makeWorkflowRun(['douyin']);
  const draftKey = workflowWriteDraftKey(project,'douyin');
  for (const [status,details] of [
    ['photo_handoff_unverified',{requested:true}],['photo_caption_pending',{}],['photo_preview_unverified',{}],
    ['write_unconfirmed',{browserPhotoHandoff:true}],['field_fill_failed',{browserPhotoHandoff:true}]
  ]) {
    const state = editorWriteOutcome({platform:'douyin',ok:false,status,details});
    assert.equal(state,'partial');
    const receipt = {requestId:run.requestId,platformId:'douyin',state,draftKey,message:'未完成'};
    for(const workflowRun of [run,{...run,requestId:'next'}]) {
      const item = evaluateWorkflowBatchItem({platformId:'douyin',source:'workflow',project,workflowRun,
        pageStatus:ready('douyin'),isOpenPlatform:true,receipt});
      assert.equal(item.workflowDotTone,'yellow');
      assert.equal(item.canSelectForWrite,false);
      assert.equal(item.actionKind,'review-draft');
      assert.equal(item.completed,false);
      project.drafts.douyin.body += '修改';
    }
  }
  assert.equal(editorWriteOutcome({platform:'douyin',ok:false,status:'photo_handoff_unverified',details:{requested:false}}),'blocked');
  assert.equal(editorWriteOutcome({platform:'douyin',ok:true,status:'filled_awaiting_confirm',details:{browserPhotoHandoff:true}}),'written');
});

test('validateWorkflowBatchRequest rejects empty selection and never falls back to writing all', () => {
  const project = makeProject();
  const run = makeWorkflowRun();

  const res = validateWorkflowBatchRequest(
    { requestId: run.requestId, items: [] },
    {
      requestId: run.requestId,
      run,
      project,
      pendingCandidatesByPlatform: {},
      pageStatus: ready,
      isAlreadyVerified: () => false,
      isPartialOnCurrentPage: () => false
    }
  );

  assert.equal(res.ok, false);
  assert.equal(res.decisions.length, 0);
  assert.match(res.error ?? '', /选择至少一个/);
});

test('validateWorkflowBatchRequest queues only selected platforms and supports added local-draft without AI generation', () => {
  const project = makeProject();
  const run = makeWorkflowRun(['xhs', 'csdn']);

  const res = validateWorkflowBatchRequest(
    {
      requestId: run.requestId,
      items: [
        { platformId: 'xhs', source: 'workflow', draftKey: workflowWriteDraftKey(project, 'xhs') },
        { platformId: 'juejin', source: 'local-draft', draftKey: workflowWriteDraftKey(project, 'juejin') }
      ]
    },
    {
      requestId: run.requestId,
      run,
      project,
      pendingCandidatesByPlatform: {},
      pageStatus: ready,
      isAlreadyVerified: () => false,
      isPartialOnCurrentPage: () => false
    }
  );

  assert.equal(res.ok, true);
  assert.deepEqual(
    res.decisions.map((d) => ({ p: d.platformId, s: d.source, a: d.action })),
    [
      { p: 'xhs', s: 'workflow', a: 'queue' },
      { p: 'juejin', s: 'local-draft', a: 'queue' }
    ]
  );
  // Unselected 'csdn' must not appear in decisions.
  assert.equal(res.decisions.some((d) => d.platformId === 'csdn'), false);
});

test('validateWorkflowBatchRequest blocks stale draftKey, skips verified written, and guards partial writes', () => {
  const project = makeProject();
  const run = makeWorkflowRun(['xhs', 'csdn', 'kuaishou']);

  const res = validateWorkflowBatchRequest(
    {
      requestId: run.requestId,
      items: [
        { platformId: 'xhs', source: 'workflow', draftKey: workflowWriteDraftKey(project, 'xhs') },
        { platformId: 'csdn', source: 'workflow', draftKey: 'stale-old-key' },
        { platformId: 'kuaishou', source: 'workflow', draftKey: workflowWriteDraftKey(project, 'kuaishou') }
      ]
    },
    {
      requestId: run.requestId,
      run,
      project,
      pendingCandidatesByPlatform: {},
      pageStatus: ready,
      isAlreadyVerified: (p) => p === 'xhs',
      isPartialOnCurrentPage: (p) => p === 'kuaishou'
    }
  );

  assert.equal(res.ok, true);
  const byPlatform = Object.fromEntries(res.decisions.map((d) => [d.platformId, d]));
  assert.equal(byPlatform.xhs.action, 'skip-already-written');
  assert.equal(byPlatform.csdn.action, 'block');
  assert.match(byPlatform.csdn.reason ?? '', /版本已变化/);
  assert.equal(byPlatform.kuaishou.action, 'block');
  assert.match(byPlatform.kuaishou.reason ?? '', /禁止盲目重传/);
});

test('status dot turns green -> yellow immediately on fail/invalidation and recovers green on verified write, keeping counts consistent', () => {
  const project = makeProject();
  const run = makeWorkflowRun(['xhs', 'csdn', 'kuaishou']);
  const xhsKey = workflowWriteDraftKey(project, 'xhs');
  const csdnKey = workflowWriteDraftKey(project, 'csdn');

  // 1. Initially ready: all green dots, kuaishou shows 待压缩 but still selectable
  const initialItems = ['xhs', 'csdn', 'kuaishou'].map((platformId) =>
    evaluateWorkflowBatchItem({
      platformId,
      source: 'workflow',
      project,
      workflowRun: run,
      hasPendingCandidate: false,
      receipt: undefined,
      pageStatus: ready(platformId),
      isOpenPlatform: true
    })
  );
  assert.equal(initialItems[0].workflowDotTone, 'green');
  assert.equal(initialItems[2].shortLabel, '待压缩');
  assert.equal(initialItems[2].canSelectForWrite, true);
  assert.equal(summarizeWorkflowBatchItems(initialItems).completedCount, 0);

  // 2. xhs written (green, completed, not re-selected by default), csdn blocked (yellow immediately!)
  const afterBatch = [
    evaluateWorkflowBatchItem({
      platformId: 'xhs',
      source: 'workflow',
      project,
      workflowRun: run,
      hasPendingCandidate: false,
      receipt: { requestId: run.requestId, platformId: 'xhs', state: 'written', draftKey: xhsKey, message: 'ok' },
      isOpenPlatform: true
    }),
    evaluateWorkflowBatchItem({
      platformId: 'csdn',
      source: 'workflow',
      project,
      workflowRun: run,
      hasPendingCandidate: false,
      receipt: { requestId: run.requestId, platformId: 'csdn', state: 'blocked', draftKey: csdnKey, message: '标题未读回' },
      pageStatus: ready('csdn'),
      isOpenPlatform: true
    })
  ];
  assert.equal(afterBatch[0].workflowDotTone, 'green');
  assert.equal(afterBatch[0].completed, true);
  assert.equal(afterBatch[0].canSelectForWrite, false);
  assert.equal(afterBatch[1].workflowDotTone, 'yellow');
  assert.equal(afterBatch[1].needsAttention, true);
  assert.equal(summarizeWorkflowBatchItems(afterBatch).completedCount, 1);

  // 3. Edit xhs draft -> previously written receipt becomes stale -> dot turns yellow & completedCount drops to 0!
  const editedProject = structuredClone(project);
  editedProject.drafts.xhs.body += '\n新增补充内容';
  const staleXhs = evaluateWorkflowBatchItem({
    platformId: 'xhs',
    source: 'workflow',
    project: editedProject,
    workflowRun: run,
    hasPendingCandidate: false,
    pageStatus: ready('xhs'),
    receipt: { requestId: run.requestId, platformId: 'xhs', state: 'written', draftKey: xhsKey, message: 'ok' },
    isOpenPlatform: true
  });
  assert.equal(staleXhs.statusKey, 'stale');
  assert.equal(staleXhs.workflowDotTone, 'yellow');
  assert.equal(staleXhs.completed, false);
  assert.equal(staleXhs.canSelectForWrite, true);

  // 4. Retry csdn and verify -> dot restores green & completedCount increments cleanly
  const retriedCsdn = evaluateWorkflowBatchItem({
    platformId: 'csdn',
    source: 'workflow',
    project,
    workflowRun: run,
    hasPendingCandidate: false,
    receipt: { requestId: run.requestId, platformId: 'csdn', state: 'written', draftKey: csdnKey, message: 'ok' },
    isOpenPlatform: true
  });
  assert.equal(retriedCsdn.workflowDotTone, 'green');
  assert.equal(retriedCsdn.completed, true);
});

test('listAddableLocalDraftCandidates exposes non-workflow local drafts and explains unavailable platforms', () => {
  const project = makeProject();
  const candidates = listAddableLocalDraftCandidates(project, ['xhs', 'csdn']);
  const byId = Object.fromEntries(candidates.map((c) => [c.platformId, c]));

  assert.equal(byId.juejin.canAdd, true);
  assert.equal(byId.juejin.title, '掘金已有本地稿');
  assert.match(byId.juejin.preview, /掘金本地稿件/);

  // Empty draft cannot be added
  assert.equal(byId.douyin.canAdd, false);
  assert.match(byId.douyin.reason, /暂无本地稿件/);

  // Native card platform cannot be web auto-filled
  assert.equal(byId.youtube.canAdd, false);
  assert.match(byId.youtube.reason, /原生卡片/);
});
