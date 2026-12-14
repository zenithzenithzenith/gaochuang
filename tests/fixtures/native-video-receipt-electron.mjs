import { createHash } from 'node:crypto'; import { pathToFileURL } from 'node:url';
// Run after npm run build on Windows: node tests/fixtures/native-video-receipt-electron.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const data = await mkdtemp(path.join(process.env.TEMP || process.cwd(), 'gaochuang-native-receipt-'));
const electron = path.resolve('node_modules/electron/dist/electron.exe');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, [
  '.', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0','--inspect=127.0.0.1:0','--disable-backgrounding-occluded-windows',
  '--proxy-server=http://127.0.0.1:9', '--data-dir', path.join(data, 'userdata')
], { windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
child.stdout.on('data', (chunk) => { logs += chunk; });
child.stderr.on('data', (chunk) => { logs += chunk; });
const sockets = [];

async function poll(check, message, timeout = 12000) {
  const start = Date.now();
  do {
    const value = await check();
    if (value) return value;
    await delay(130);
  } while (Date.now() - start < timeout);
  throw new Error(message);
}

async function connect(target, onEvent) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  sockets.push(socket);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  const errors = [];
  socket.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params?.exceptionDetails?.exception?.description);
    if (msg.method && onEvent) void onEvent(msg, send);
    if (!pending.has(msg.id)) return;
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  });
  const send = async (method, params) => {
    const key = ++id;
    const response = new Promise((resolve) => pending.set(key, resolve));
    socket.send(JSON.stringify({ id: key, method, params }));
    const message = await response;
    if (message.error) throw new Error(message.error.message);
    return message.result;
  };
  await send('Runtime.enable');
  return {
    errors,
    send,
    async evaluate(expression) {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
      return result.result.value;
    }
  };
}





const material=await mkdtemp(path.join(process.env.TEMP,'gaochuang-video-native-assets-'));
const exactVideo=Buffer.from('000000186674797069736f6d0000020069736f6d6d7034310000000866726565','hex');
const exactCover=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64');
const video=path.join(material,'video.mp4'), cover=path.join(material,'cover.png');
await writeFile(video,exactVideo);await writeFile(cover,exactCover);
try {
 const port=await poll(async()=>/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1],'No renderer debugger');
 const mainWs=await poll(async()=>/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\r\n ]+)/.exec(logs)?.[1],'No main debugger');
 const list=()=>fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());
 const target=async predicate=>await poll(async()=>(await list()).find(predicate),'Missing view');
 const u=(await connect(await target(x=>x.url.includes('/index.html')&&!x.url.includes('view=')))).evaluate;
 const c=(await connect(await target(x=>x.url.includes('view=creator')))).evaluate;
 const d=(await connect(await target(x=>x.url.includes('view=dock')))).evaluate;
 const m=(await connect({webSocketDebuggerUrl:mainWs})).evaluate;
 await m("(()=>{ const e=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron'); globalThis.__dialog=e.dialog; })()");
 const setFile=p=>m('__dialog.showOpenDialog=()=>Promise.resolve({canceled:false,filePaths:['+JSON.stringify(p)+']});true');
 await setFile(video);const importedVideo=await u("gaoChuangApi.importVideoFiles()");
 assert.ok(importedVideo.noteIds.length === 1,JSON.stringify(importedVideo));
 await setFile(cover);const importedImages=await u("gaoChuangApi.importImageFiles()");
 const image=importedImages.images[0];
 assert.ok(await u("(async()=>{const p=await gaoChuangApi.loadProject();const img="+JSON.stringify(image)+";p.material.images.push(img);p.notes.push({id:'qa-cover-note',kind:'image',title:'QA Fixture Cover',content:'',sourcePath:img.path,imageAssetId:img.id,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),placement:'tray',canvasPosition:null,boundPlatformIds:[]});return (await gaoChuangApi.saveProject(p)).ok})()"));
 const imageId=await u("gaoChuangApi.loadProject().then(p=>p.material.images.find(i=>i.name==='cover.png')?.id)");
 assert.ok(imageId,JSON.stringify(importedImages));
 const videoId=importedVideo.noteIds[0];
 const imageNoteId=await u("gaoChuangApi.loadProject().then(p=>p.notes.find(n=>n.imageAssetId==="+JSON.stringify(imageId)+")?.id)");
 assert.ok(imageNoteId);
 await c("gaoChuangApi.changeModelSettings({kind:'mode',mode:'structured-local'})");
 const payload={instruction:'Write a short video outline explaining offline draft checks.',materialIds:[videoId,imageNoteId],platformIds:['youtube','tiktok']};
 await u("window.__updates=[];gaoChuangApi.onWorkflowWriteUpdate(e=>window.__updates.push(e))");
 const run=await c("gaoChuangApi.runCreatorWorkflow("+JSON.stringify(payload)+")");
 assert.ok(run.accepted,JSON.stringify(run));
 const done=await poll(()=>d("gaoChuangApi.getCreatorRuntimeState().then(x=>x.activeRun?.finishedAt?x.activeRun:null)"),'No generation',25000);
 for(const id of payload.platformIds) assert.equal(done.results[id].status,'succeeded',JSON.stringify(done.results[id]));
 const project=()=>u("gaoChuangApi.loadProject()");
 const p=await project();
 for(const id of payload.platformIds){assert.equal(p.drafts[id].videoAssetId,videoId);assert.equal(p.drafts[id].coverAssetId,imageId);assert.ok(p.drafts[id].title&&p.drafts[id].body);}
 const blocked=await d("gaoChuangApi.writeCreatorWorkflow("+JSON.stringify(run.requestId)+")");
 assert.equal(blocked.ok,false);
 const updates=await poll(()=>u("window.__updates.length>=2?window.__updates:null"),'No block receipts');
 for(const id of payload.platformIds)assert.ok(updates.some(x=>x.platformId===id&&x.state==='blocked'&&x.message.includes('没有自动上传')),JSON.stringify(updates));
 const screen=await u("Array.from(document.querySelectorAll('[data-workspace-platform].is-expanded')).map(x=>({id:x.dataset.workspacePlatform, disabled:[...x.querySelectorAll('button')].some(b=>b.disabled&&/(私密上传至 YouTube|上传视频到 TikTok 收件箱)/.test(b.textContent))}))");
 for(const id of payload.platformIds)assert.ok(screen.some(x=>x.id===id&&x.disabled),JSON.stringify(screen));
 for(const id of payload.platformIds) {
    const res=await u("gaoChuangApi.exportVideoPublishBundle("+JSON.stringify(id)+")");
    assert.equal(res.ok,true,JSON.stringify(res));
    assert.deepEqual(await readFile(res.videoFilePath),exactVideo);
    assert.deepEqual(await readFile(res.coverFilePath),exactCover);
    assert.equal(JSON.parse(await readFile(res.manifestFilePath,'utf8')).platform,id);
    const remote=await d("gaoChuangApi.loadProject().then(p=>gaoChuangApi.savePlatformDraft("+JSON.stringify(id)+",p.drafts["+JSON.stringify(id)+"],[]))");
    assert.equal(remote.status,'unsupported');
 }
 assert.ok(!(await u("gaoChuangApi.uploadYouTubePrivate(false)")).ok);
 assert.equal((await u("gaoChuangApi.uploadTikTokInbox(false)")).errorCode,'CONFIRMATION_REQUIRED');

 const natives=await import(pathToFileURL(path.resolve('dist-electron/shared/native-video-delivery.js')));
 const a=await project();
 const ytKey=natives.nativeVideoDeliveryKey(a,'youtube');
 await m("(async()=>{const require=process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json');const C=require('./dist-electron/main/services/youtube-service.js').YouTubeDesktopService;globalThis.nativeLog={start:0, cover:0,retries:[]};globalThis.releaseNative=null;C.prototype.uploadPrivateVideo=async function(p){nativeLog.start++;const receipt={stage:'uploading_video',channelId:'channel-qa',channelTitle:'QA'};await p.onStatusUpdate(receipt);await new Promise(r=>releaseNative=r);if(await p.allowCoverUpload())nativeLog.cover++;await p.onStatusUpdate({...receipt,stage:'uploaded_private',videoId:'private-video-a',privacyVerified:true,privacyStatus:'private',thumbnailApplied:false});return {ok:true,status:'uploaded_private',videoId:'private-video-a',message:'mocked upload'};};C.prototype.retryThumbnailForVideo=async function(p){if(!await p.allowCoverUpload())return {ok:false,status:'invalid_draft',message:'unsafe fixture check'};nativeLog.retries.push({id:p.currentStatus.videoId,hash:p.expectedCoverHash});await p.onStatusUpdate({...p.currentStatus,stage:'uploaded_private',thumbnailApplied:true});return {ok:true,status:'uploaded_private',message:'mocked cover'};};})()");
 const seedTikTok=a=>{
   const status={...a.status.tiktok,stage:'sent_to_inbox',publishId:'inbox-video-a',uploadStatus:'SEND_TO_USER_INBOX',videoAssetId:videoId,
     draftDeliveryKey:natives.nativeVideoDeliveryKey(a,'tiktok'),videoContentHash:createHash('sha256').update(exactVideo).digest('hex')};
   return u("(async()=>{const p=await gaoChuangApi.loadProject();p.status.tiktok="+JSON.stringify(status)+";return(await gaoChuangApi.saveProject(p)).ok})()");
 };
 assert.ok(await seedTikTok(a));
 await poll(()=>u("document.querySelector('[data-workspace-platform=tiktok] .wxmp-stage-pill')?.textContent==='已送达收件箱'"),'TikTok correct receipt not visible');
 const pending=u("gaoChuangApi.uploadYouTubePrivate(true,"+JSON.stringify(ytKey)+")");
 await poll(()=>m("Boolean(releaseNative)"),'Mock upload did not enter');
 const newVideo=path.join(material,'video-b.mp4');
 await writeFile(newVideo,Buffer.concat([exactVideo,Buffer.from('B')]));
 await setFile(newVideo);const second=await u("gaoChuangApi.importVideoFiles()");const bId=second.noteIds[0];
 assert.ok(bId&&bId!==videoId);
 const applyBindings=(vid,cover)=>u("(async()=>{const p=await gaoChuangApi.loadProject();p.drafts.youtube.videoAssetId="+JSON.stringify(vid)+";p.drafts.tiktok.videoAssetId="+JSON.stringify(vid)+";p.drafts.youtube.coverAssetId="+JSON.stringify(cover)+";return(await gaoChuangApi.saveProject(p)).ok})()");
 assert.ok(await applyBindings(bId,imageId));
 await m("releaseNative();true");
 await pending;
 assert.deepEqual(await m('nativeLog'),{start:1,cover:0,retries:[]});
 const historical=await u("gaoChuangApi.retryYouTubeThumbnail()");
 assert.equal(historical.ok,false);
 assert.equal((await u("gaoChuangApi.checkTikTokUploadStatus()")).errorCode,'DRAFT_CHANGED');
 await poll(()=>u("document.querySelector('[data-workspace-platform=youtube]').textContent.includes('原回执未核对当前稿件')&&document.querySelector('[data-workspace-platform=tiktok]').textContent.includes('旧任务回执不属于当前视频')"),'Historical receipt warning not shown');
 const badges=await u("[document.querySelector('[data-workspace-platform=youtube] .yt-stage-pill')?.textContent,document.querySelector('[data-workspace-platform=tiktok] .wxmp-stage-pill')?.textContent]");
 assert.doesNotMatch(badges[0],/已私密上传/);
 assert.doesNotMatch(badges[1],/已送达收件箱/);
 const bytesCoverB=Buffer.concat([exactCover,Buffer.from('B')]);
 const coverBFile=path.join(material,'cover-b.png');await writeFile(coverBFile,bytesCoverB);
 await setFile(coverBFile);const coverBResult=await u("gaoChuangApi.importImageFiles()");
 const coverB=coverBResult.images[0];
 assert.ok(await u("(async()=>{const p=await gaoChuangApi.loadProject();p.material.images.push("+JSON.stringify(coverB)+");return(await gaoChuangApi.saveProject(p)).ok})()"));
 assert.ok(await applyBindings(videoId,coverB.id));
 const good=await u("gaoChuangApi.retryYouTubeThumbnail()");
 assert.equal(good.ok,true,JSON.stringify(good));
 assert.deepEqual((await m('nativeLog')).retries,[{id:'private-video-a',hash:createHash('sha256').update(bytesCoverB).digest('hex')}]);
 const receiptAfter=(await project()).status.youtube;
 assert.ok(receiptAfter.thumbnailApplied);
 assert.notEqual(receiptAfter.draftDeliveryKey,ytKey);
 assert.ok(await applyBindings(videoId,imageId));
 console.log(JSON.stringify({nativeAChangedToBBlockedLateCover:true,currentBadgesHideHistoricalBoth:true,legacyOrChangedRetriesNoWrongTarget:true,explicitSameVideoReplacementCoverAccepted:true}));

 await u("(async()=>{const p=await gaoChuangApi.loadProject();const n=p.notes.find(n=>n.id===p.drafts.youtube.videoAssetId);n.sourcePath=n.sourcePath+'.missing';return gaoChuangApi.saveProject(p)})()");
 for(const id of payload.platformIds){
    const res=await u("gaoChuangApi.exportVideoPublishBundle("+JSON.stringify(id)+")");
    assert.equal(res.ok,false,JSON.stringify(res));assert.equal(res.status,'partial');
 }
 console.log(JSON.stringify({passed:true,nativeWorkspaceGenerationBoth:true,selectedMediaBoth:true,noAutoUploadBoth:true,unauthorizedButtonsDisabledBoth:true,exportExactBytesBoth:true,unconfirmedUploadBlockedBoth:true,missingMediaPartialBoth:true,liveNetworkUploads:0}));
}finally{
 for(const socket of sockets)socket.close();
 child.kill();
}
