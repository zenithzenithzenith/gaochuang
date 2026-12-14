import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProjectDiskStore } from '../dist-electron/main/project-disk-store.js';
import { assertRevisionRelinkTarget, relinkRevisionMedia } from '../dist-electron/main/relink-revision-media.js';
import { createDefaultProjectV3, deleteMaterialNote } from '../dist-electron/shared/project-migration.js';

function fixture(t) {
  const root = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(root, 'gaochuang-revision-media-'));
  t.after(() => {
    const resolved = fs.realpathSync(dir);
    assert.equal(path.dirname(resolved), root);
    assert.ok(path.basename(resolved).startsWith('gaochuang-revision-media-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const disk = new ProjectDiskStore(dir);
  const image = path.join(dir,'archive.png');
  const video = path.join(dir,'archive.mp4');
  fs.writeFileSync(image, 'synthetic image bytes');
  fs.writeFileSync(video, 'synthetic video bytes');
  const date = '2026-12-13T08:00:00.000Z';
  const note = (id,kind,sourcePath,props={}) => ({ id, kind, title:id, content:'', sourcePath,
    placement:{kind:'tray'}, canvasPosition:null, boundPlatformIds:['bilibili','xhs'],
    createdAt:date, updatedAt:date, ...props });
  const imageAsset = {id:'asset-image',name:'archive.png',path:image,sizeBytes:21,previewDataUrl:'fake:data'};
  const imageNote = note('image-note','image',image,{imageAssetId:imageAsset.id});
  const videoNote = note('video-note','video',video);
  const p = createDefaultProjectV3(disk.projectFilePath);
  p.material.images = [imageAsset];
  p.notes = [imageNote,videoNote,note('unrelated','video',video)];
  p.drafts.bilibili.body = '历史视频稿';
  p.drafts.bilibili.imageIds = [imageAsset.id];
  p.drafts.bilibili.coverAssetId = imageAsset.id;
  p.drafts.bilibili.videoAssetId = videoNote.id;
  return { dir,disk,p,image,video,imageNote,videoNote,imageAsset };
}

test('a historical snapshot revives deleted image and video metadata without touching sources', t => {
  const f = fixture(t);
  const recorded = f.disk.saveProject(f.p,'历史','all').project;
  const revision = recorded.revisions[0];
  assert.deepEqual(revision.media.notes.map(note=>note.id), ['image-note','video-note']);
  assert.equal(revision.media.images[0].previewDataUrl, undefined);
  assert.ok(!fs.readFileSync(f.disk.projectFilePath,'utf8').includes('fake:data'));
  let current = deleteMaterialNote(deleteMaterialNote(recorded,'image-note'),'video-note');
  current = {...current, material:{...current.material,images:[]} };
  current.drafts = {...current.drafts,bilibili:{...current.drafts.bilibili,body:'恢复前正文',
    imageIds:[],videoAssetId:null,coverAssetId:null}};
  assert.equal(f.disk.saveProject(current).ok,true);
  const reopened = new ProjectDiskStore(f.dir);
  const r = reopened.restoreRevisionForPlatform(reopened.loadProject(),revision.id,'bilibili');
  assert.ok(r.ok,r.error);
  assert.deepEqual(r.mediaRecovery,{restoredAssetCount:1,restoredNoteCount:2,missing:[]});
  assert.equal(r.project.drafts.bilibili.body,'历史视频稿');
  assert.equal(r.project.revisions[0].drafts.bilibili.body,'恢复前正文');
  assert.equal(r.project.revisions[0].id,r.backupRevisionId);
  assert.equal(r.project.material.images[0].path,f.image);
  const v = r.project.notes.find(n=>n.id==='video-note');
  assert.equal(v.sourcePath,f.video);
  assert.deepEqual(v.boundPlatformIds,['bilibili']);
  assert.deepEqual(v.placement,{kind:'tray'});
  assert.ok(r.project.notes.some(n=>n.id==='unrelated'));
  assert.equal(fs.readFileSync(f.video,'utf8'),'synthetic video bytes');
  assert.equal(fs.readFileSync(f.image,'utf8'),'synthetic image bytes');
  const repeat = reopened.restoreRevisionForPlatform(reopened.loadProject(),revision.id,'bilibili');
  assert.ok(repeat.ok);
  assert.deepEqual(repeat.mediaRecovery,{restoredAssetCount:0,restoredNoteCount:0,missing:[]});
});

test('missing files and legacy lost metadata are distinguished; only restored platforms are reported', t => {
  const f = fixture(t);
  const recorded = f.disk.saveProject(f.p,'旧版本','all').project;
  const revision = recorded.revisions[0];
  let current = deleteMaterialNote(recorded,'video-note');
  fs.unlinkSync(f.image);
  fs.unlinkSync(f.video);
  current.drafts = {...current.drafts,bilibili:{...current.drafts.bilibili,body:'当前'}};
  const r = f.disk.restoreRevisionForPlatform(current,revision.id,'bilibili');
  assert.ok(r.ok,r.error);
  assert.deepEqual(r.mediaRecovery.missing.map(m=>[m.kind,m.reason,m.platformIds]),[
    ['image','file_missing',['bilibili']],['cover','file_missing',['bilibili']],['video','file_missing',['bilibili']]
  ]);
  assert.ok(!r.project.notes.some(n=>n.id==='video-note'));
  assert.equal(r.project.revisions[0].drafts.bilibili.body,'当前');
  const legacy = {...revision,id:'legacy-without-media'};
  delete legacy.media;
  const withoutData = {...current, revisions:[legacy]};
  const fallback = f.disk.restoreRevisionForPlatform(withoutData,legacy.id,'bilibili');
  assert.ok(fallback.ok);
  assert.equal(fallback.mediaRecovery.missing.find(m=>m.kind==='video').reason,'metadata_missing');
});

test('deleting a card backfills the known source into an older unupgraded revision', t => {
  const f = fixture(t);
  const saved = f.disk.saveProject(f.p,'旧存档','all').project;
  const legacy = {...saved.revisions[0]};
  delete legacy.media;
  const deleted = deleteMaterialNote({...saved,revisions:[legacy]},'video-note');
  assert.equal(deleted.revisions[0].media?.notes[0].sourcePath,f.video);
  f.disk.saveProject(deleted);
  const r=f.disk.restoreRevisionForPlatform(f.disk.loadProject(),legacy.id,'bilibili');
  assert.ok(r.ok);
  assert.ok(r.project.notes.some(n=>n.id==='video-note'&&n.sourcePath===f.video));
});

test('a conflicting current source stays untouched; recovered historic source gets an independent ID', t => {
  const f = fixture(t);
  const saved=f.disk.saveProject(f.p,'旧素材','all').project;
  const rev=saved.revisions[0];
  const replacement=path.join(f.dir,'different.mp4');
  fs.writeFileSync(replacement,'different source');
  const current={...saved,notes:saved.notes.map(n=>n.id==='video-note'?{...n,sourcePath:replacement}:n),
    drafts:{...saved.drafts,xhs:{...saved.drafts.xhs,videoAssetId:'video-note'}}};
  const r=f.disk.restoreRevisionForPlatform(current,rev.id,'bilibili');
  assert.ok(r.ok);
  assert.equal(r.project.drafts.xhs.videoAssetId,'video-note');
  assert.equal(r.project.notes.find(n=>n.id==='video-note').sourcePath,replacement);
  const revivedId=r.project.drafts.bilibili.videoAssetId;
  assert.notEqual(revivedId,'video-note');
  assert.equal(r.project.notes.find(n=>n.id===revivedId).sourcePath,f.video);
  fs.unlinkSync(f.video);
  const missing=f.disk.restoreRevisionForPlatform(current,rev.id,'bilibili');
  assert.ok(missing.ok);
  assert.notEqual(missing.project.drafts.bilibili.videoAssetId,'video-note');
  assert.equal(missing.mediaRecovery.missing[0].reason,'conflicting_source');
  assert.equal(missing.mediaRecovery.missing[0].id,missing.project.drafts.bilibili.videoAssetId);
  assert.equal(missing.project.drafts.xhs.videoAssetId,'video-note');
});


test('relink copies a replacement to owned assets and updates only the explicitly requested field and platforms', async t => {
  const f = fixture(t);
  const source = path.join(f.dir,'replacement.mp4');
  const bytes = Buffer.from('000000186674797069736f6d0000020069736f6d6d7034310000000866726565','hex');
  fs.writeFileSync(source,bytes);
  const p = deleteMaterialNote(f.p,'video-note');
  p.drafts.xhs.videoAssetId='video-note';
  const item={kind:'video',id:'video-note',platformIds:['bilibili']};
  const owned=path.join(f.dir,'assets');
  const r=await relinkRevisionMedia(p,item,source,owned);
  assert.equal(p.drafts.bilibili.videoAssetId,'video-note');
  assert.equal(r.project.drafts.xhs.videoAssetId,'video-note');
  assert.equal(r.project.drafts.bilibili.videoAssetId,r.replacementId);
  assert.equal(r.project.drafts.bilibili.coverAssetId,p.drafts.bilibili.coverAssetId);
  assert.equal(path.dirname(r.createdFilePath),path.join(owned,'videos'));
  assert.deepEqual(fs.readFileSync(r.createdFilePath),bytes);
  assert.deepEqual(fs.readFileSync(source),bytes);
  assert.ok(r.project.notes.find(n=>n.id===r.replacementId&&n.sourcePath===r.createdFilePath));
  assert.throws(()=>assertRevisionRelinkTarget(r.project,item),/不再是当前绑定/);
});

test('relink checks media headers and leaves existing readable bindings and originals alone', async t => {
  const f=fixture(t);
  const owned=path.join(f.dir,'assets');
  const item={kind:'cover',id:'asset-image',platformIds:['bilibili']};
  assert.throws(()=>assertRevisionRelinkTarget(f.p,item),/原文件已经可用/);
  fs.unlinkSync(f.image);
  const bogus=path.join(f.dir,'bogus.png');
  fs.writeFileSync(bogus,'not a real image file');
  await assert.rejects(relinkRevisionMedia(f.p,item,bogus,owned),/内容与扩展名不符/);
  assert.ok(!fs.existsSync(owned));
  const fixtureImage=path.resolve('tests/fixtures/creator/assets/fixture-cover.png');
  const r=await relinkRevisionMedia(f.p,item,fixtureImage,owned);
  assert.equal(r.project.drafts.bilibili.coverAssetId,r.replacementId);
  assert.deepEqual(r.project.drafts.bilibili.imageIds,['asset-image']);
  assert.equal(f.p.drafts.bilibili.coverAssetId,'asset-image');
  assert.deepEqual(fs.readFileSync(r.createdFilePath),fs.readFileSync(fixtureImage));
  assert.equal(path.dirname(r.createdFilePath),path.join(owned,'images'));
  assert.equal(r.project.material.images.find(img=>img.id===r.replacementId).path,r.createdFilePath);
});


test('same path, size and timestamps are not enough if small-file bytes no longer match the revision', t => {
  const f = fixture(t);
  const r=f.disk.saveProject(f.p,'有指纹','all');
  const rev=r.project.revisions[0];
  const stamp=rev.media.fingerprints.find(x=>x.kind==='video');
  assert.equal(stamp.mode,'full');
  const before=fs.statSync(f.video);
  const initial=fs.readFileSync(f.video);
  const changed=Buffer.from(initial);
  changed[0]^=1;
  fs.writeFileSync(f.video,changed);
  fs.utimesSync(f.video,before.atime,before.mtime);
  assert.equal(fs.statSync(f.video).size,initial.length);
  const recovered=f.disk.restoreRevisionForPlatform(f.disk.loadProject(),rev.id,'bilibili');
  assert.ok(recovered.ok);
  const missing=recovered.mediaRecovery.missing.find(m=>m.kind==='video');
  assert.equal(missing.reason,'file_changed');
  assert.equal(missing.id,recovered.project.drafts.bilibili.videoAssetId);
  assert.notEqual(missing.id,'video-note');
  assert.ok(!recovered.project.notes.some(note=>note.id===missing.id));
  assert.deepEqual(fs.readFileSync(f.video),changed);
});

test('large file fingerprint is sampled and a changed write time invalidates an unsampled change', t => {
  const f=fixture(t);
  fs.writeFileSync(f.video,Buffer.alloc(400*1024,42));
  fs.utimesSync(f.video,1700000000,1700000000);
  const saved=f.disk.saveProject(f.p,'大视频版本','all');
  const rev=saved.project.revisions[0];
  assert.equal(rev.media.fingerprints.find(x=>x.kind==='video').mode,'sampled');
  const fd=fs.openSync(f.video,'r+');
  try {fs.writeSync(fd,Buffer.from([77]),0,1,75*1024);} finally {fs.closeSync(fd);}
  fs.utimesSync(f.video,1700000100,1700000100);
  const r=f.disk.restoreRevisionForPlatform(f.disk.loadProject(),rev.id,'bilibili');
  assert.ok(r.ok);
  assert.equal(r.mediaRecovery.missing.find(m=>m.kind==='video').reason,'file_changed');
});
