
import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { CSDN_RICH_EDITOR_URL, fillCsdnDraft } from '../dist-electron/main/adapters/csdn.js';

test('CSDN rich editor emits executable scripts for multiline text and verifies full body', async () => {
  const url = CSDN_RICH_EDITOR_URL;
  const title = '稿窗验收';
  const body = '第一段。\n\n第二段。\n第三段。';
  let reads = 0, writes = 0;
  const view = {
    isDestroyed: () => false,
    getURL: () => url,
    executeJavaScript: async (code) => {
      assert.doesNotThrow(() => new Script(code));
      if (code.includes('const __gcRichSnap')) {
        reads++;
        return { url,state:'editor_ready', richEditor:{
          detected:true,isOfficialOrigin:true,isNewEditorUrl:true,pageVisible:true,
          hasTitleInput:true,titleInputVisible:true,iframeCount:1,visibleIframeCount:1,multiEditorDetected:false,
          iframeCrossOrigin:false,hasEditableBody:true,bodyEditable:true,bodyRichMediaCount:0,titleValue:'',bodyText:'',isBlank:true,rejectReason:null
        }};
      }
      if (code.includes('const writeOutcome') || code.includes('args.nextBody.split')) {
        writes++;
        return {ok:true,wrote:true};
      }
      if (code.includes('actualTitle: normalizeTitleInPage')) {
        return {ok:true,actualTitle:title,actualBody:body,bodyRichMediaCount:0,url};
      }
      if (code.includes('delete (typeof window')) return undefined;
      throw new Error('unexpected CSDN fixture call');
    }
  };
  const result = await fillCsdnDraft(view,{platform:'csdn',title,body,topics:[],imageIds:[]},[]);
  assert.equal(result.ok,true);
  assert.equal(writes,1);
  assert.equal(reads,1);
});


for (const wrongPicker of [false, true]) {
  test('CSDN rich single image: ' + (wrongPicker ? 'wrong chooser never attaches' : 'true chooser and full readback'), async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gc-csdn-chooser-'));
    const photo = path.join(dir,'qa.jpg');
    fs.writeFileSync(photo,Buffer.from([255,216,255,217]));
    let listener, marker, attached = false, selected = 0, intercepted = false;
    const title = '稿窗验收', body = '第一段。\n\n第二段需要编辑。', url = CSDN_RICH_EDITOR_URL;
    const view = {
      getURL:()=>url, isDestroyed:()=>false,
      debugger:{
        isAttached:()=>attached, attach(){attached=true;}, detach(){assert.equal(intercepted,false);attached=false;},
        on(_,fn){listener=fn;},removeListener(_,fn){assert.equal(listener,fn);listener=undefined;},
        async sendCommand(cmd,arg){
          if(cmd==='Page.setInterceptFileChooserDialog')intercepted=arg.enabled;
          if(cmd==='DOM.describeNode')return {node:{nodeName:'INPUT',attributes:['type','file','accept','image/jpeg','data-gc-csdn-rich-image',wrongPicker?'wrong-node':marker]}};
          if(cmd==='DOM.setFileInputFiles'){assert.deepEqual(arg,{backendNodeId:2,files:[photo]});selected++;}
        }
      },
      async executeJavaScript(code){
        assert.doesNotThrow(()=>new Script(code));
        if(code.includes('const __gcRichSnap')){
          return {url,state:'editor_ready',richEditor:{detected:true,isOfficialOrigin:true,isNewEditorUrl:true,pageVisible:true,hasTitleInput:true,
            titleInputVisible:true,iframeCount:1,visibleIframeCount:1,multiEditorDetected:false,iframeCrossOrigin:false,hasEditableBody:true,bodyEditable:true,
            bodyRichMediaCount:0,titleValue:'',bodyText:'',isBlank:true,rejectReason:null}};
        }
        if(code.includes('args.nextBody.split'))return {ok:true,wrote:true};
        if(code.includes('actualTitle: normalizeTitleInPage'))return {ok:true,actualTitle:title,actualBody:body,bodyRichMediaCount:0,url};
        if(code.includes('a.cke_button__imageoutside'))return true;
        if(code.includes('dataset.gcCsdnRichImage')){
          marker=JSON.parse(code.slice(code.lastIndexOf('})(')+3,-1)).pinToken;
          listener({},'Page.fileChooserOpened',{backendNodeId:2});
          return true;
        }
        if(code.includes('images[0].naturalHeight')){
          const start=code.indexOf('      const v =',code.indexOf('const verifyPinnedRichEditor'));
          const end=code.lastIndexOf('    })(');
          const evaluate=new Function('verifyPinnedRichEditor','normalizeTitleInPage','normalizeRichBodyInPage','readRichDomText','a',code.slice(start,end));
          const run=(count,missingBlank,{control=false,captioned=false,hasRealCaption=false,loseEditorWord=false}={})=>{
            const chrome={remove(){}};
            const widgetText=hasRealCaption?'\u200B编辑用户图注':control?'\u200B编辑':'\u200B\uFEFF\u00A0';
            const figure={tagName:'P',textContent:widgetText,childElementCount:1,firstElementChild:{textContent:widgetText,matches:q=>control&&!captioned&&q.includes('.cke_image_nocaption')},querySelector:()=>({}),remove(){this.removed=true}};
            const real={complete:true,naturalWidth:900,naturalHeight:1200,src:'https://i-blog.csdnimg.cn/same.jpg',closest:()=>null};
            const drag={complete:true,naturalWidth:1,naturalHeight:1,closest:()=>chrome};
            const paragraph=(textContent)=>({tagName:'P',textContent,querySelector:()=>null,remove(){throw Error('ordinary paragraph was removed')}});
            const paragraphs=[paragraph('第一段。'),...(missingBlank?[]:[paragraph('')]),paragraph(loseEditorWord?'第二段需要。':'第二段需要编辑。'),figure];
            const clone={children:paragraphs,querySelectorAll:q=>q.includes('.cke_widget')?[chrome]:[]};
            const probe={titleEl:{value:title},bodyEl:{querySelectorAll:()=>[drag,...Array(count).fill(real)],cloneNode:()=>clone}};
            return evaluate(()=>({ok:true,probe}),v=>v,v=>v,
              el=>el.children.filter(x=>!x.removed).map(x=>x.textContent).join('\n'),{title,body});
          };
          const flags=({ok,done})=>({ok,done});
          assert.deepEqual(flags(run(1,false)),{ok:true,done:true});
          assert.deepEqual(flags(run(2,false)),{ok:true,done:false},'two real images with the same URL must not pass as one');
          assert.deepEqual(flags(run(1,true)),{ok:false,done:true},'a missing article blank paragraph still fails');
          assert.deepEqual(flags(run(1,false,{control:true})),{ok:true,done:true},'exact captionless CSDN image control is not article content');
          assert.deepEqual(flags(run(1,false,{control:true,loseEditorWord:true})),{ok:false,done:true},'identical wording in the article is still required');
          assert.deepEqual(flags(run(1,false,{control:true,captioned:true})),{ok:false,done:true},'a caption using exactly the same label is not ignored');
          assert.deepEqual(flags(run(1,false,{control:true,hasRealCaption:true})),{ok:false,done:true},'additional real caption text is not ignored');
          return run(selected,false);
        }
        if(code.includes('delete (typeof window'))return undefined;
        throw Error('unexpected rich editor test command');
      }
    };
    try {
      const res = await fillCsdnDraft(view,{platform:'csdn',title,body,topics:[],imageIds:['a']},[{id:'a',path:photo}]);
      assert.equal(res.ok,!wrongPicker);
      assert.equal(res.status,wrongPicker?'inline_images_unverified':'filled_verified');
      assert.equal(selected,wrongPicker?0:1);
    } finally {
      fs.unlinkSync(photo);
      fs.rmdirSync(dir);
    }
  });
}


test('CSDN single picture can open a new editor only from exact creator home; existing Markdown is untouched', async () => {
  const photo = path.resolve('tests/fixtures/creator/assets/fixture-cover.png');
  const draft = {platform:'csdn',title:'新图文',body:'正文。',topics:[],imageIds:['img']};
  for (const launchedFromHome of [true,false]) {
    let url = launchedFromHome ? 'https://mp.csdn.net/mp_blog/creation/home' : 'https://editor.csdn.net/md/?articleId=10';
    const loads = [];
    const view = {
      getURL:()=>url, isDestroyed:()=>false,
      async loadURL(next){loads.push(next);url=next;},
      async executeJavaScript(code){
        assert.doesNotThrow(()=>new Script(code));
        if(code.includes('delete (typeof window')) return undefined;
        if(loads.length) return {url,state:'editor_ready',richEditor:{
          detected:true,isOfficialOrigin:true,isNewEditorUrl:true,pageVisible:true,
          hasTitleInput:true,hasEditableBody:true,bodyEditable:true,bodyRichMediaCount:0,
          titleValue:'网页上已有标题',bodyText:'已有草稿正文',isBlank:false,rejectReason:null
        }};
        return {url,state:launchedFromHome?'unknown':'editor_ready',
          hasTitleInput:!launchedFromHome,hasMdEditor:!launchedFromHome,
          titleValue:launchedFromHome?'':'已有标题',mdText:launchedFromHome?'':'已有草稿正文',markdownImageLinks:[]};
      }
    };
    const res = await fillCsdnDraft(view,draft,[{id:'img',path:photo}]);
    assert.equal(res.status,'existing_content');
    assert.deepEqual(loads,launchedFromHome?[CSDN_RICH_EDITOR_URL]:[]);
  }
});

