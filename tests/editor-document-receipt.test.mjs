import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { observeEditorOperations, trackEditorDocument } from '../dist-electron/main/editor-document.js';

const childUrl='https://member.bilibili.com/york/read-editor';
function fixture({ bili=false }={}) {
  const wc=new EventEmitter();
  const top={frameTreeNodeId:1,url:'https://editor.csdn.net/md/',detached:false, executeJavaScript:async()=>true};
  const child={frameTreeNodeId:2,url:childUrl,detached:false,executeJavaScript:async()=>true};
  top.framesInSubtree=bili?[top,child]:[top];
  Object.assign(wc,{id:1,mainFrame:top,isDestroyed:()=>false,executeJavaScript:async()=>true});
  let expired=0;
  const tracker=trackEditorDocument(wc,bili,()=>expired++);
  return { wc, top, child, tracker, expired:()=>expired };
}

test('a late readback from a same URL reload cannot validate the new editor', async () => {
  const f=fixture();
  let release;
  f.wc.executeJavaScript=()=>new Promise(resolve=>{release=resolve;});
  const operation=observeEditorOperations(f.wc,f.tracker.key);
  const pending=operation.wc.executeJavaScript('read');
  f.wc.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false,url:f.top.url,frame:f.top});
  release('old');
  assert.equal(await pending,'old');
  assert.equal(operation.verifiedKey(),null);
  assert.equal(f.expired(),1);
});

test('a Bilibili editor-frame replacement invalidates only that receipt', async () => {
  const f=fixture({bili:true});
  const operation=observeEditorOperations(f.wc,f.tracker.key);
  const observed=operation.wc.mainFrame.framesInSubtree[1];
  await observed.executeJavaScript('read');
  const receipt=operation.verifiedKey();
  assert.ok(receipt);
  f.wc.emit('did-start-navigation',{isMainFrame:false,isSameDocument:false,url:'https://example.invalid/widget',frame:null});
  f.wc.emit('zoom-changed',{},'in');
  assert.equal(operation.verifiedKey(),receipt);
  f.wc.emit('did-start-navigation',{isMainFrame:false,isSameDocument:false,url:childUrl,frame:f.child});
  assert.equal(operation.verifiedKey(),null);
  await observed.executeJavaScript('verify new editor');
  assert.ok(operation.verifiedKey());
  assert.notEqual(operation.verifiedKey(),receipt);
  f.top.framesInSubtree=[f.top];
  assert.equal(operation.verifiedKey(),null);
});
