import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDefaultProjectV3, migrateProjectDocument } from '../dist-electron/shared/project-migration.js';
import { nativeVideoDeliveryKey, nativeVideoReceiptMatches, youtubeVideoTargetKey } from '../dist-electron/shared/native-video-delivery.js';
import { hashNativeDeliveryFile } from '../dist-electron/main/native-video-delivery-file.js';

const notes = id => ({
  id, kind:'video', title:id, content:'', sourcePath:'C:/fixture/'+id+'.mp4',
  createdAt:'2026-01-01',updatedAt:'2026-01-01',placement:'tray',canvasPosition:null,boundPlatformIds:[]
});
const cover = id => ({id,name:id+'.png',path:'C:/fixture/'+id+'.png',sizeBytes:30});

test('native receipt belongs to exact video; only YouTube ties the full evidence to its uploaded text and cover', () => {
  const p = createDefaultProjectV3('C:/fixture/project.json');
  p.notes.push(notes('a'), notes('b'));
  p.material.images.push(cover('cover-a'), cover('cover-b'));
  for (const id of ['youtube', 'tiktok']) Object.assign(p.drafts[id],{videoAssetId:'a',coverAssetId:'cover-a',title:'Shared'});
  const yt = { draftDeliveryKey:nativeVideoDeliveryKey(p,'youtube'), videoTargetKey:youtubeVideoTargetKey(p), videoContentHash:'a'.repeat(64) };
  const tt = { draftDeliveryKey:nativeVideoDeliveryKey(p,'tiktok'), videoContentHash:'b'.repeat(64) };
  assert.ok(nativeVideoReceiptMatches(nativeVideoDeliveryKey(p,'youtube'),yt));
  assert.ok(nativeVideoReceiptMatches(nativeVideoDeliveryKey(p,'tiktok'),tt));
  assert.ok(!nativeVideoReceiptMatches(nativeVideoDeliveryKey(p,'youtube'),{videoId:'legacy'}));
  p.drafts.youtube.coverAssetId = 'cover-b';
  p.drafts.tiktok.coverAssetId = 'cover-b';
  p.drafts.tiktok.title = 'Caption remains local';
  assert.equal(youtubeVideoTargetKey(p),yt.videoTargetKey, 'same video may explicitly receive replacement cover');
  assert.ok(!nativeVideoReceiptMatches(nativeVideoDeliveryKey(p,'youtube'),yt),'old cover is not current evidence');
  assert.ok(nativeVideoReceiptMatches(nativeVideoDeliveryKey(p,'tiktok'),tt),'TikTok sends only video, not caption or cover');
  p.drafts.youtube.videoAssetId = 'b';
  p.drafts.tiktok.videoAssetId = 'b';
  assert.notEqual(youtubeVideoTargetKey(p),yt.videoTargetKey);
  assert.ok(!nativeVideoReceiptMatches(nativeVideoDeliveryKey(p,'youtube'),yt));
  assert.ok(!nativeVideoReceiptMatches(nativeVideoDeliveryKey(p,'tiktok'),tt));
  Object.assign(p.status.youtube,yt); Object.assign(p.status.tiktok,tt);
  const data = migrateProjectDocument(p,'C:/fixture/project.json');
  assert.equal(data.document.status.youtube.videoTargetKey,yt.videoTargetKey);
  assert.equal(data.document.status.tiktok.videoContentHash,tt.videoContentHash);
});

test('native file evidence distinguishes replacement bytes at same path with preserved size and timestamps', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'gaochuang-native-file-'));
  const file=path.join(dir,'fixture.mp4');
  t.after(async () => {await fs.rm(file,{force:true});await fs.rmdir(dir);});
  const fixed=new Date('2026-01-01T00:00:00Z');
  await fs.writeFile(file,Buffer.from('A000'));await fs.utimes(file,fixed,fixed);
  const a=await hashNativeDeliveryFile(file);
  assert.match(a,/^[a-f0-9]{64}$/);
  await fs.writeFile(file,Buffer.from('B000'));await fs.utimes(file,fixed,fixed);
  const b=await hashNativeDeliveryFile(file);
  assert.match(b,/^[a-f0-9]{64}$/);
  assert.notEqual(a,b);
});
