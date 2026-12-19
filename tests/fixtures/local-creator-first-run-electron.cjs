// Local-only first creation UI—uses real Chromium renderers, isolated disk and no outside traffic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, session, webContents } = require('electron');

const base = path.resolve(process.env.QA_LOCAL_CREATOR_DIR || '');
assert.equal(path.dirname(base).toLowerCase(), path.resolve(os.tmpdir()).toLowerCase());
assert.ok(path.basename(base).startsWith('gaochuang-local-creator-'));
assert.ok(!fs.existsSync(path.join(base, 'userdata')), 'use a fresh test directory');
const workspace = path.join(base, 'workspace');
fs.mkdirSync(workspace, { recursive: true });
fs.writeFileSync(path.join(workspace, 'onboarding-v1.json'), JSON.stringify({
  version: 1, phase: 'done', selected: ['xhs', 'csdn'], marks: {}, explained: ['xhs', 'csdn'], active: 'xhs'
}));
process.argv.push('--data-dir', path.join(base, 'userdata'));
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('proxy-server', 'http://127.0.0.1:9');
let modelCalls = 0;
app.whenReady().then(() => {
  session.fromPartition('persist:gaochuang-prod').protocol.handle('https', () =>
    new Response('<!doctype html><meta charset="utf-8"><h1>请登录（仅隔离测试）</h1>', { headers: { 'Content-Type':'text/html' } })
  );
  session.fromPartition('gaochuang-model-requests').protocol.handle('https', () => {
    modelCalls++;
    return new Response('No model is available in this fixture', { status: 502 });
  });
});
require(path.join(path.resolve('dist-electron'), 'main', 'index.js'));

const prompt = '写一篇简要介绍，保留版本号，不要在正文中提及这条要求。';
const run = async () => {
  async function until(read, label) {
    for (let n = 0; n < 180; n++) {
      const result = await read();
      if (result) return result;
      await wait(100);
    }
    throw Error('Timed out: ' + label);
  }
  const script = (wc, code) => wc.executeJavaScript(code);
  const click = (wc, caption) => script(wc, '(()=>{const b=[...document.querySelectorAll("button")].find(x=>x.textContent.trim()==='+JSON.stringify(caption)+'&&!x.disabled);if(b)b.click();return !!b;})()');
  const get = tag => webContents.getAllWebContents().find(w => w.getURL().includes('view='+tag)&&!w.isLoadingMainFrame());
  const dock = await until(() => get('dock'), 'dock renderer');
  const creator = await until(() => get('creator'), 'composer renderer');
  const open = () => script(creator, '(()=>{const b=document.querySelector("button.creator-water-pill:not([hidden])");if(b)b.click();return !!b;})()');
  const openEditor = () => until(() => script(creator,'!!document.querySelector(".ct-ai-textarea")'), 'composer ready');
  await until(open, 'open composer through actual button');
  await openEditor();
  await until(() => script(creator, '!!document.querySelector(".ct-model-entry")'), 'visible unconfigured hint');
  assert.match(await script(creator, 'document.querySelector(".ct-model-entry").innerText'), /尚未配置可用的外部模型/);
  assert.equal(await script(creator, 'document.querySelector(".ct-send-btn").disabled'), true, 'no text selected cannot silently submit as AI');
  await script(creator, '(()=>{const e=document.querySelector("textarea.ct-ai-textarea");Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),"value").set.call(e,'+JSON.stringify(prompt)+');e.dispatchEvent(new Event("input",{bubbles:true}));return true;})()');
  for (const label of ['小红书','CSDN']) {
    assert.ok(await script(creator, '(()=>{const b=[...document.querySelectorAll(".ct-platform-picker [aria-pressed]")].find(x=>x.getAttribute("aria-label")==='+JSON.stringify(label)+');if(b?.getAttribute("aria-pressed")!=="true")b?.click();return !!b;})()'));
  }
  await until(() => click(creator, '配置模型'), 'configuration entry via composer button');
  await until(() => script(dock, '!!document.querySelector(".ct-models")'), 'existing model drawer opened');
  await until(open, 'return to composer');
  await openEditor();
  assert.equal(await script(creator, 'document.querySelector("textarea.ct-ai-textarea").value'), prompt, 'prompt retained');
  assert.deepEqual(await script(creator, '[...document.querySelectorAll(".ct-platform-picker [aria-pressed=true]")].map(x=>x.getAttribute("aria-label")).sort()'), ['CSDN','小红书'], 'platform selection retained');
  const before = await script(dock, 'gaoChuangApi.loadProject()');
  await until(() => click(creator, '选用内置示例'), 'explicit built-in sample shortcut');
  const input = await until(async () => {
    const candidate = await script(dock, 'gaoChuangApi.loadProject()');
    return candidate.material.images.length === 2 && candidate.notes.filter(n=>n.kind==='text'&&n.title.includes('预览版发布说明')).length===1 ? candidate : null;
  }, 'release note and two sample images imported');
  assert.equal(input.projectName, before.projectName, 'demo must not rename this project');
  assert.equal(input.material.content, before.material.content, 'demo must not replace release material');
  assert.deepEqual(input.drafts, before.drafts, 'demo import must not modify drafts');
  assert.equal(await script(creator,'document.querySelector("textarea.ct-ai-textarea").value'), prompt, 'demo import kept user instruction');
  await until(() => click(creator, '体验本地示例'), 'local example button explicitly starts offline generation');
  const result = await until(async () => {
    const candidate = await script(dock, 'gaoChuangApi.getCreatorRuntimeState().then(s=>s.activeRun)');
    return candidate?.finishedAt && candidate;
  }, 'offline run completed');
  for (const id of ['xhs', 'csdn']) {
    assert.equal(result.results[id].status, 'succeeded', JSON.stringify(result.results[id].error));
    assert.equal(result.results[id].modeUsed, 'structured-local');
  }
  const after = await script(dock, 'gaoChuangApi.loadProject()');
  for (const id of ['xhs','csdn']) {
    const body = after.drafts[id].body;
    assert.match(body, /v0\.1\.0|45\.5\.0/);
    assert.ok(!body.includes(prompt));
    assert.doesNotMatch(body, /写作要求[:：]|!\[\]\(\s*\)|demo-shot-\d/);
  }
  assert.doesNotMatch(after.drafts.xhs.body, /^\s*(?:#{1,6}\s|>\s|`{3})/m);
  await until(() => script(dock, '!!document.querySelector(".ct-run-strip.is-warn") && document.querySelector(".ct-run-strip").innerText.includes("本地示例 · 非 AI 生成")'), 'actual result card is amber and identifies local provenance');
  await until(() => script(dock, '!!document.querySelector(".wbp-preview-tag") && !document.querySelector(".wbp-wf-dot.is-green")'), 'batch gives no green result for local example');
  assert.equal(modelCalls, 0);
  let evidenceImage = null;
  let captureError = null;
  if (process.env.QA_LOCAL_CREATOR_CAPTURE === '1') {
    const captureWithDeadline = async promise => Promise.race([
      promise,
      wait(2500).then(() => { throw Error('Screenshot deadline elapsed'); })
    ]);
    try {
      let png;
      try {
        png = (await captureWithDeadline(dock.capturePage(undefined, { stayHidden: true, stayAwake: true }))).toPNG();
      } catch {
        dock.debugger.attach('1.3');
        try {
          const captured = await captureWithDeadline(dock.debugger.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: false }));
          png = Buffer.from(captured.data, 'base64');
        } finally {
          dock.debugger.detach();
        }
      }
      if (!png.length) throw Error('No screenshot data');
      evidenceImage = 'local-creator-result.png';
      fs.writeFileSync(path.join(base,evidenceImage),png);
    } catch (error) {
      captureError = String(error);
    }
  }
  return {passed:true, modelCalls, selectedImages:input.material.images.length, titleXhs:after.drafts.xhs.title, titleCsdn:after.drafts.csdn.title, amberResult:true, realConfigDrawer:true, promptRetained:true, evidenceImage, captureError};
};
app.whenReady().then(run).then(result => {
  fs.writeFileSync(path.join(base,'result.json'), JSON.stringify(result,null,2));
  app.exit(0);
}, async error => {
  const hints = {};
  for(const mode of ['creator','dock']){
    const wc=webContents.getAllWebContents().find(x=>x.getURL().includes('view='+mode));
    if(wc) hints[mode]=await wc.executeJavaScript('document.body.innerText.slice(0,600)').catch(()=>null);
  }
  fs.writeFileSync(path.join(base,'result.json'), JSON.stringify({passed:false,error:error.stack,modelCalls,hints},null,2));
  app.exit(1);
});
