import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runDouyinPhotoQa } from '../dist-electron/main/qa-douyin-photo.js';

const ready = { entry: 'photo_picker', official: true, visible: true, nonblank: false, verification: false, accessLimited: false, photoInputs: 1 };
function inputs(extra={}) {
  const calls = { uploads: 0, locks: 0, unlocks: 0 };
  const wc = {
    isDestroyed: () => false, getURL: () => 'https://creator.douyin.com/creator-micro/content/upload',
    executeJavaScript: async () => true, loadURL: async () => { throw Error('unexpected navigation'); },
    debugger: { isAttached: () => true, attach(){}, detach(){}, async sendCommand(method){if(method==='DOM.setFileInputFiles')calls.uploads++;return {}; } }
  };
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'gc-qa-dy-test-'));
  return { calls, temp, ctx: {
    enabled: true, latch: {used:false}, temp,
    lock: () => { calls.locks++; return () => calls.unlocks++; },
    target: () => ({wc,key:()=> 'target-a',ready:()=>true}),
    testJpeg: () => Buffer.concat([Buffer.from([255,216]),Buffer.alloc(64),Buffer.from([255,217])]),
    inspect: async () => ready,
    ...extra
  } };
}
function cleanup(temp){
 for(const child of fs.readdirSync(temp)){
   const folder=path.join(temp,child);
   for(const entry of fs.readdirSync(folder))fs.unlinkSync(path.join(folder,entry));
   fs.rmdirSync(folder);
 }
 fs.rmdirSync(temp);
}
test('QA is disabled by default and refuses existing drafts without calling fill or generating a file', async()=>{
 const x=inputs({enabled:false,inspect:async()=>({...ready,nonblank:true})});
 try{
   assert.deepEqual(await runDouyinPhotoQa(x.ctx),{stage:'not_armed_or_used',attempted:false});
   assert.equal(x.calls.locks,0);
   x.ctx.enabled=true;
   x.ctx.fill=async()=>{assert.fail('must not fill');};
   assert.deepEqual(await runDouyinPhotoQa(x.ctx),{stage:'not_blank_photo_picker',attempted:false});
   assert.equal(x.calls.unlocks,1);
   assert.deepEqual(fs.readdirSync(x.temp),[]);
 } finally {cleanup(x.temp)}
});
test('QA passes only a synthetic image and multiline caption to production adapter boundary, blocks repeat and strips private data', async()=>{
 const x=inputs(); let fills=0;
 try{
   x.ctx.fill=async(wc,draft,images)=>{
     fills++;
     assert.equal(draft.platform,'douyin');
     assert.match(draft.body,/\n\n/);
     assert.equal(images.length,1);
     const file=images[0].path;
     assert.ok(fs.existsSync(file));
     await assert.rejects(wc.loadURL('https://example.invalid'));
     await assert.rejects(wc.debugger.sendCommand('Runtime.evaluate'));
     await assert.rejects(wc.debugger.sendCommand('DOM.setFileInputFiles',{files:['wrong.jpg']}));
     await wc.debugger.sendCommand('DOM.enable');
     await wc.debugger.sendCommand('DOM.setFileInputFiles',{files:[file]});
     await assert.rejects(wc.debugger.sendCommand('DOM.setFileInputFiles',{files:[file]}));
     await wc.executeJavaScript('test');
     return {ok:false,platform:'douyin',status:'write_unconfirmed',message:'do not retain fixture text',details:{
       captionProgress:{writtenSteps:0,expectedSteps:3,stopReason:'prefix_mismatch'}, titleValue:'private-plaintext'
     }};
   };
   const v=await runDouyinPhotoQa(x.ctx);
   assert.equal(v.attempted,true);assert.equal(v.handedOff,true);
   assert.equal(v.metrics.stopReason,'prefix_mismatch');
   assert.deepEqual(await runDouyinPhotoQa(x.ctx),{stage:'not_armed_or_used',attempted:false});
   assert.equal(fills,1);assert.equal(x.calls.uploads,1);assert.equal(x.calls.unlocks,1);
   const raw=fs.readFileSync(path.join(x.temp,fs.readdirSync(x.temp)[0],'receipt.json'),'utf8');
   assert.doesNotMatch(raw,/private-plaintext|https?:|\.jpg|do not retain/i);
 } finally {cleanup(x.temp)}
});
