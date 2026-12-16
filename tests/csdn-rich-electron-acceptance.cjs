// Run with Electron, not Node. All HTTPS responses are local fixtures.
const assert = require('node:assert/strict');
const { app, BrowserWindow, session, nativeImage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fillCsdnDraft } = require('../dist-electron/main/adapters/csdn.js');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-rich-fixture-'));
app.setPath('userData', dataDir);
app.commandLine.appendSwitch('proxy-server','http://127.0.0.1:9');
app.commandLine.appendSwitch('disable-background-networking');
const base = 'https://mp.csdn.net';
const editor = base + '/mp_blog/creation/editor?not_checkout=1';
const fixtureFrame = '/__gaochuang_test__/frame';
const draft = { platform:'csdn', title:'稿窗富文本回归', body:'第一段 <b>保留字面文本</b>。\n\n第二段与版本 2.4.0。', topics:[], imageIds:[],
  updatedAt:null, generatedBy:'manual', modelLabel:'' };
const made = new Set();
const doc = (url, mode) => {
  const imageToolbar = mode === 'one-image' ? [
    '<div class="cke_toolgroup"><a href="#" class="cke_button__imageoutside" title="图像">图像</a></div>',
    '<script>window.selectedImageCount=0; window.fixtureFileOk=false;',
    'document.querySelector("a.cke_button__imageoutside").onclick = event => {',
    '  event.preventDefault(); const popup=document.createElement("div"); popup.setAttribute("role","dialog");',
    '  const choose=document.createElement("button"); choose.type="button"; choose.textContent="选择图片";',
    '  const picker=document.createElement("input"); picker.type="file"; picker.accept="image/jpeg"; picker.style.display="none";',
    '  picker.onchange=()=>{ const file=picker.files[0];window.selectedImageCount+=picker.files.length;',
    '    window.fixtureFileOk=picker.files.length===1 && file.name==="fixture-solid.jpg" && file.size>100;',
    '    const d=document.querySelector("iframe.cke_wysiwyg_frame").contentDocument;',
    '    const line=d.createElement("p"); const widget=d.createElement("span");',
    '    widget.className="cke_widget_wrapper cke_widget_inline cke_widget_image cke_image_nocaption";',
    '    widget.appendChild(d.createTextNode("\\u200B"));',
    '    const img=d.createElement("img");img.src="https://image-fixture.invalid/fixture-solid.jpg";widget.appendChild(img);',
    '    const chrome=d.createElement("span");chrome.className="cke_widget_drag_handler_container";',
    '    const handle=d.createElement("img");handle.width=handle.height=1;handle.src="https://image-fixture.invalid/fixture-solid.jpg";',
    '    chrome.appendChild(handle);widget.appendChild(chrome);widget.appendChild(d.createTextNode("编辑"));',
    '    line.appendChild(widget);d.body.appendChild(line);popup.remove();',
    '  };choose.onclick=()=>picker.click();popup.append(choose,picker);document.body.append(popup);',
    '};</script>'
  ].join('') : '';
  if (url.pathname === fixtureFrame) return '<!doctype html><html lang="zh"><body class="cke_editable" contenteditable="true" style="min-height:230px">'+
    (mode === 'existing' ? '<p>已存在的测试正文</p>' : '<p><br></p>')+'</body></html>';
  return '<!doctype html><html lang="zh"><body><textarea id="txtTitle" style="display:block;width:600px;height:48px">'+
    (mode === 'existing' ? '旧测试标题' : '')+'</textarea><div class="cke"><iframe class="cke_wysiwyg_frame" title="正文" style="width:600px;height:330px" src="'+
    (mode === 'cross' ? 'https://safe-fixture.invalid' : base)+fixtureFrame+'?mode='+mode+
    '"></iframe></div><button id="save" onclick="window.saveCount=(window.saveCount||0)+1">保存草稿</button><button id="publish" onclick="window.publishCount=(window.publishCount||0)+1">发布文章</button>'+imageToolbar+'</body></html>';
};
async function windowFor(mode, extra = '') {
  const local = session.fromPartition('gc-csdn-rich-fixture-'+mode+extra.replace(/\W/g,''));
  await local.protocol.handle('https', req => {
    const url = new URL(req.url);
    if (url.origin === 'https://image-fixture.invalid' && url.pathname === '/fixture-solid.jpg') {
      return new Response(fs.readFileSync(path.join(dataDir,'fixture-solid.jpg')), { headers:{'content-type':'image/jpeg'} });
    }
    const allowedHost = url.origin === base || url.origin === 'https://safe-fixture.invalid';
    if (!allowedHost || !['/mp_blog/creation/editor',fixtureFrame].includes(url.pathname)) {
      return new Response('', { status:404 });
    }
    return new Response(doc(url, mode), { headers:{'content-type':'text/html; charset=utf-8'} });
  });
  const win = new BrowserWindow({ show:false, width:1000, height:720, webPreferences:{
    session:local, backgroundThrottling:false, sandbox:true, contextIsolation:true, nodeIntegration:false
  }});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  made.add(win);
  await win.loadURL(editor+extra);
  return win;
}
async function snapshot(win) {
  return win.webContents.executeJavaScript("(() => { const body = document.querySelector('.cke_wysiwyg_frame').contentDocument?.body; return {title:document.querySelector('#txtTitle').value,paragraphs:body ? Array.from(body.children).map(p=>p.textContent):null,activeMarkup:!!body?.querySelector('b'),save:window.saveCount||0, publish:window.publishCount||0}; })()");
}
(async()=>{
  await app.whenReady();
  const blank=await windowFor('blank');
  const filled=await fillCsdnDraft(blank.webContents,draft,[]);
  assert.equal(filled.ok,true,filled.message);
  assert.equal(filled.details?.titleVerified,true);
  assert.equal(filled.details?.bodyVerified,true);
  assert.deepEqual(await snapshot(blank),{title:draft.title,paragraphs:draft.body.split('\n'),activeMarkup:false,save:0,publish:0});
  const fixture=path.join(dataDir,'fixture-solid.jpg');
  const pixels=Buffer.alloc(160*160*4).fill(Buffer.from('a06b34ff','hex'));
  fs.writeFileSync(fixture,nativeImage.createFromBitmap(pixels,{width:160,height:160}).toJPEG(85));
  const photo=await windowFor('one-image');
  const filledPhoto=await fillCsdnDraft(photo.webContents,{...draft,imageIds:['one']},
    [{id:'one',name:'fixture-solid.jpg',path:fixture,sizeBytes:fs.statSync(fixture).size}]);
  assert.equal(filledPhoto.ok,true,filledPhoto.message+' '+JSON.stringify(filledPhoto.details?.imageValidation));
  assert.equal(filledPhoto.details?.imageVerified,true);
  assert.equal(filledPhoto.details?.titleVerified,true);
  assert.equal(filledPhoto.details?.bodyVerified,true);
  const photoDOM=await photo.webContents.executeJavaScript("({count:window.selectedImageCount,fileOK:window.fixtureFileOk,save:window.saveCount||0,publish:window.publishCount||0})");
  assert.deepEqual(photoDOM,{count:1,fileOK:true,save:0,publish:0});
  const existing=await windowFor('existing','&articleId=9981');
  const before=await snapshot(existing);
  const rejected=await fillCsdnDraft(existing.webContents,draft,[]);
  assert.equal(rejected.ok,false);
  assert.deepEqual(await snapshot(existing),before);
  const cross=await windowFor('cross');
  const unsafe=await fillCsdnDraft(cross.webContents,draft,[]);
  assert.equal(unsafe.ok,false);
  assert.deepEqual(await snapshot(cross),{title:'',paragraphs:null,activeMarkup:false,save:0,publish:0});
  console.log(JSON.stringify({ passed:true, titleExact:true, multilineExact:true, blankLinePreserved:true,
    literalMarkupStayedText:true, existingDraftUntouched:true, crossOriginRejected:true, saveClicks:0,publishClicks:0,
    offline:true, singleImageHandoff:true, singleImageAndTextVerified:true }));
  app.exit(0);
})().catch(error=>{console.error(error);app.exit(1)}).finally(()=>{for(const win of made){if(!win.isDestroyed())win.destroy()}});
