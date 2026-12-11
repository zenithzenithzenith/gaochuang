import test from 'node:test';
import assert from 'node:assert/strict';
import { getWebDraftNextAction, DELIVERY_STEP_LABEL } from '../dist-electron/shared/editor-delivery.js';

const ready = { cardOpen:true, collapsed:false, pageState:'editor_ready', busy:false,
  title:'短标题', body:'测试正文', titleOverLimit:false };
const action = (overrides={}) => getWebDraftNextAction({...ready,...overrides});

test('closed, collapsed, signed out, and loading work cards explain the actual next step', () => {
  assert.equal(action({cardOpen:false}).action,'open-card');
  assert.match(action({collapsed:true}).hint,/双击/);
  assert.match(action({pageState:'login_required'}).hint,/登录/);
  assert.equal(action({pageState:'loading'}).action,'wait');
  assert.equal(action({pageState:'draftbox'}).action,'open-editor');
});

test('web fill is not advertised until required inputs pass preflight', () => {
  assert.equal(action({busy:true}).action,'wait');
  assert.match(action({titleOverLimit:true}).hint,/上限/);
  assert.equal(action({body:'  '}).action,'blocked');
  assert.equal(action({title:''}).action,'blocked');
  assert.equal(action({validationError:'请绑定视频'}).hint,'请绑定视频');
  assert.equal(action({title:'', requireTextFields:false}).action,'fill');
  assert.match(action().hint,/不会自动保存或发布/);
});

test('local and website outcomes retain different labels throughout edit and verification', () => {
  assert.equal(DELIVERY_STEP_LABEL.local,'本地版本');
  assert.equal(DELIVERY_STEP_LABEL.save,'网页草稿');
  assert.equal(DELIVERY_STEP_LABEL.verify,'重开核对');
});
