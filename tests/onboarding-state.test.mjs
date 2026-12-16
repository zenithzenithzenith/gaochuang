import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import state from '../dist-electron/main/onboarding-state.js';
import login from '../dist-electron/main/onboarding-login.js';

test('first-run only starts when a durable record or a genuine new workspace exists',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'gao-onboarding-state-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const record=path.join(root,'onboarding-v1.json');
  assert.equal(state.loadOnboarding(record,true),null);
  const clean=state.loadOnboarding(record,false);
  assert.deepEqual(clean,{version:1,phase:'choose',selected:[],marks:{},active:null});
  assert.deepEqual(state.normalizeOnboardingSelection(['xhs','xhs','youtube','douyin','wechat-mp','tiktok','devto','csdn',{}]),['xhs','douyin','csdn']);
  state.saveOnboarding(record,{...state.withOnboardingSelection(clean,['xhs','csdn']),phase:'login',marks:{xhs:'ready'}});
  const resumed=state.loadOnboarding(record,true);
  assert.deepEqual(resumed.marks,{xhs:'ready'});
  assert.equal(resumed.phase,'login');
  const changed=state.withOnboardingSelection(resumed,['csdn']);
  assert.equal(changed.active,'csdn');
  assert.deepEqual(changed.marks,{});
  state.saveOnboarding(record,{...changed,phase:'done',marks:{csdn:'skipped'}});
  assert.equal(state.loadOnboarding(record,true).phase,'done');
  fs.writeFileSync(record,'{"version":999}');
  assert.equal(state.loadOnboarding(record,false),null,'unknown versions are left untouched');
});

test('official guide does not accept arbitrary origins, credentials, unsafe protocols or other platform OAuth',()=>{
  const safe=login.safeOnboardingLoginUrl;
  assert.equal(safe('xhs','https://creator.xiaohongshu.com/login'),true);
  assert.equal(safe('xhs','https://open.weixin.qq.com/connect/qrconnect'),true);
  assert.equal(safe('xhs','https://github.com/login'),false);
  assert.equal(safe('juejin','https://github.com/login/oauth/authorize'),true);
  assert.equal(safe('csdn','https://accounts.google.com/oauth'),false);
  assert.equal(safe('xhs','https://root:password@creator.xiaohongshu.com/login'),false);
  assert.equal(safe('xhs','https://creator.xiaohongshu.com.example.com/login'),false);
  assert.equal(safe('xhs','http://creator.xiaohongshu.com/login'),false);
  assert.equal(safe('xhs','file:///C:/Users/Example/private.txt'),false);
  assert.equal(safe('xhs','about:blank'),false);
  assert.equal(safe('xhs','about:blank',true),true);
});
