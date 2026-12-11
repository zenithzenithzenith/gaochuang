import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRevisionContent, getHistoryForPlatform, getRevisionDraft, formatRevisionTime } from '../dist-electron/shared/review-history.js';

const draft = { platform:'csdn', title:'标题', body:'一段\r\n二段', topics:['话题'], imageIds:['img'],
  generatedBy:'manual', modelLabel:'', updatedAt:null };
const rev = (id, platform, drafts={}) => ({ id, platform, drafts, xhs:{...draft,platform:'xhs'}, csdn:draft });

test('the latest snapshot can differ from the actual draft; metadata-only edits do not mark content different',()=>{
  assert.equal(compareRevisionContent(draft,{...draft,body:'一段\n二段',updatedAt:'2026-12-11'}).identical,true);
  assert.equal(compareRevisionContent(draft,{...draft,title:'已在左栏新编辑'}).identical,false);
  assert.equal(compareRevisionContent(draft,null),null);
});

test('tags, attachments and platform links are considered separately from title and body',()=>{
  const d=compareRevisionContent(draft,{...draft,topics:['新话题'],imageIds:['img-new'],canonicalUrl:'https://example.com'});
  assert.deepEqual(d,{title:false,body:false,topics:true,media:true,links:true,identical:false});
});

test('a legacy incomplete multi-platform snapshot is not presented as an empty restorable draft',()=>{
  const old=rev('old','all',{});
  const relevant=rev('t1','tiktok',{tiktok:{...draft,platform:'tiktok'}});
  const unrelated=rev('other','zhihu',{tiktok:{...draft,platform:'tiktok'}});
  assert.equal(getRevisionDraft(old,'tiktok'),null);
  assert.deepEqual(getHistoryForPlatform([old,relevant,unrelated],'tiktok').map(x=>x.id),['t1']);
  assert.deepEqual(getHistoryForPlatform([old,relevant],'csdn').map(x=>x.id),['old']);
});

test('legacy local timestamps remain readable and ISO times are rendered using local clock',()=>{
  assert.equal(formatRevisionTime('2026-12-11 21:30:00'),'2026-12-11 21:30');
  const v='2026-12-11T08:12:00Z';
  const date = new Date(v);
  const pad=n=>String(n).padStart(2,'0');
  assert.equal(formatRevisionTime(v),date.getFullYear()+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate())+' '+pad(date.getHours())+':'+pad(date.getMinutes()));
});
