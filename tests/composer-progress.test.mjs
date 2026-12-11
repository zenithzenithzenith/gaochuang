import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeComposerRun } from '../dist-electron/shared/composer-progress.js';

test('visible composer summary keeps completed partial results and pending progress distinct',()=>{
  const run={platformIds:['xhs','csdn','juejin','zhihu'], finishedAt:null, results:{
    xhs:{status:'succeeded'}, csdn:{status:'running'}, juejin:{status:'failed'}
  }};
  const s=summarizeComposerRun(run);
  assert.equal(s.running,2);
  assert.equal(s.written,1);
  assert.equal(s.unfinished,1);
  assert.match(s.label,/2\/4/);
});

test('finished results distinguish candidate review from written local drafts',()=>{
  const run={platformIds:['xhs','csdn','juejin','zhihu'], finishedAt:'2026-12-11', results:{
    xhs:{status:'succeeded'}, csdn:{status:'succeeded',conflictWithManualEdit:true},
    juejin:{status:'aborted'}, zhihu:{status:'unchanged'}
  }};
  const s=summarizeComposerRun(run);
  assert.equal(s.running,0);
  assert.equal(s.platformForReview,'csdn');
  assert.equal(s.label,'1 份草稿 · 1 份待确认 · 1 项未改动 · 1 项未完成');
  assert.equal(summarizeComposerRun(null),null);
});

test('all failed runs do not offer a review shortcut',()=>{
  const s=summarizeComposerRun({platformIds:['csdn'], finishedAt:'2026-12-11', results:{csdn:{status:'failed'}}});
  assert.equal(s.platformForReview,null);
  assert.equal(s.label,'1 项未完成');
});
