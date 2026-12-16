import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { captureEditorCards, compareCsdnViewport, summarizeEditorFill } from '../dist-electron/main/editor-card-diagnostic.js';

test('editor diagnostics only persist allowlisted structure and stages', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-check-fixture-'));
  try {
    const last = summarizeEditorFill({ ok: false, platform: 'douyin', details: {
      titleVerified: false, ignoredPrivateBody: 'never store this', captionProgress: { writtenSteps: 0, stopReason: 'prefix_mismatch', token: 'fake-secret' },
      photoScopeDiagnostics: { photoOwned: true, bodyFieldsCount: 1, leakedUrl: 'https://example.invalid/private' },
      photoCaptionEvidence: { logicalLength: 0, expectedLength: 23, content: 'never store this' }
    } });
    assert.deepEqual(last, { titleVerified: false, writtenSteps: 0, caption: { logicalLength: 0, expectedLength: 23 }, scope: { photoOwned: true, bodyFieldsCount: 1 }, stopReason: 'prefix_mismatch' });
    const calls = [];
    await captureEditorCards(folder, { csdn: { async executeJavaScript(code) {
      calls.push(code);
      assert.doesNotMatch(code, /\.innerText|\.textContent|\.click\(|\.focus\(|\.value/);
      return { editorRoute: true, visibleInputs: 1, namedTitle: 'not a valid count', privateBody: 'never store this' };
    } } }, new Map([['douyin',last]]));
    assert.equal(calls.length, 1);
    const text = fs.readFileSync(path.join(folder,fs.readdirSync(folder)[0],'editor-check.json'),'utf8');
    assert.deepEqual(JSON.parse(text), { csdn: { attached: true, scriptReturned: true, editorRoute: true, visibleInputs: 1, lastFill: null }, douyin: { attached: false } });
    assert.doesNotMatch(text, /privateBody|never store|fake-secret/);
  } finally {
    const resolved = path.resolve(folder);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.match(path.basename(resolved), /^gc-check-fixture-/);
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});

test('CSDN diagnostic identifies an ancestor hiding a real title, without treating it as writable', async () => {
  const { runInNewContext } = await import('node:vm');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-check-fixture-'));
  try {
    const bar={parentElement:null,style:{display:'none',visibility:'visible'},hasAttribute:()=>false};
    const input={tagName:'INPUT',parentElement:bar,style:{display:'block',visibility:'visible'},
      getAttribute:k=>k==='placeholder'?'请输入文章标题':null, hasAttribute:()=>false, closest:()=>null,
      matches: sel=>sel.includes('.article-bar__title'), getBoundingClientRect:()=>({width:0,height:0})};
    const body={tagName:'DIV',parentElement:null,style:{display:'block',visibility:'visible'},
      getAttribute:k=>k==='contenteditable'?'true':null, hasAttribute:()=>false, closest:()=>null,
      matches:sel=>sel.startsWith('.editor__inner'), getBoundingClientRect:()=>({width:500,height:400})};
    const document={visibilityState:'visible',hasFocus:()=>true,documentElement:{hasAttribute:()=>false},
      querySelector:()=>bar,querySelectorAll:sel=>sel.startsWith('input:not')?[input,body]:[input]};
    await captureEditorCards(folder,{csdn:{async executeJavaScript(code){
      return runInNewContext(code,{URL,location:{href:'https://editor.csdn.net/md/'},document,window:{innerWidth:1378},
        getComputedStyle:node=>node.style});
    }}},new Map());
    const receipt=JSON.parse(fs.readFileSync(path.join(folder,fs.readdirSync(folder)[0],'editor-check.json'),'utf8')).csdn;
    assert.equal(receipt.titleCandidateCount,1);
    assert.equal(receipt.titleHiddenCount,1);
    assert.equal(receipt.titleCollapsedCount,1);
    assert.equal(receipt.titleAncestorDisplayNoneCount,1);
    assert.equal(receipt.titleOwnDisplayNoneCount,0);
    assert.equal(receipt.titleZeroWithBoxStyleCount,0);
    assert.equal(receipt.markdownBody,1);
    assert.equal(receipt.visibleInputs,0);
  } finally {
    for(const name of fs.readdirSync(folder)){
      const dir=path.join(folder,name);
      fs.unlinkSync(path.join(dir,'editor-check.json'));
      fs.rmdirSync(dir);
    }
    fs.rmdirSync(folder);
  }
});

test('CSDN viewport comparison restores presentation and does not navigate or write', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gc-check-viewport-'));
  const changes=[];
  let zoom=0.7;
  try{
    await compareCsdnViewport(dir,{
      getZoomFactor:()=>zoom,
      setZoomFactor:z=>{zoom=z;changes.push(z)},
      executeJavaScript:async code=>{
        assert.doesNotMatch(code,/\.value|\.click\(|\.focus\(|\.innerText|location\s*=/);
        return {editorRoute:true,documentVisible:true,viewportWidth:Math.round(840/zoom),titleHiddenCount:1};
      }
    },()=>true,async()=>{});
    assert.deepEqual(changes,[1,0.56,0.7]);
    const file=path.join(dir,fs.readdirSync(dir)[0],'viewport-check.json');
    const receipt=JSON.parse(fs.readFileSync(file,'utf8'));
    assert.equal(receipt.restored,true);
    assert.equal(receipt.samples.length,3);
    fs.unlinkSync(file);fs.rmdirSync(path.dirname(file));
  } finally {fs.rmdirSync(dir)}
});
