// 第二批：生产 generatePlatformDrafts 的 llm 失败行为（通过离线假 fetch，不发出真实请求）。
//
// 目的：把「双平台一成一败」的现状钉住。当前基线对 target: 'both' 只发一次模型请求并整体成功/失败，
// 因此无法只重试失败平台，也无法保留一侧成功结果。契约 §6.1 需要逐平台派发（handoff P5/P8）。

import test from 'node:test';
import assert from 'node:assert/strict';

import { generatePlatformDrafts } from '../dist-electron/main/agent.js';
import { installFakeFetch, openAiChatResponse } from './fixtures/creator/fake-fetch.mjs';
import { readV1TemplateRaw } from './fixtures/creator/materialize-v1-project.mjs';

const template = readV1TemplateRaw();
const MATERIAL = template.material;
const DRAFTS = template.drafts;

const LLM_SETTINGS = {
  mode: 'llm',
  provider: 'openai-compatible',
  baseUrl: 'https://api.fake.invalid/v1',
  apiKey: 'sk-test-offline-placeholder',
  model: 'fake-model'
};

test('llm mode: one missing platform payload fails the whole batch; both manuscripts stay untouched and only one fake request is made', async () => {
  const fake = installFakeFetch([
    openAiChatResponse({
      xhs: { title: '离线假稿标题', body: '离线假稿正文', topics: ['离线'] }
    })
  ]);

  try {
    const draftsBefore = structuredClone(DRAFTS);
    const res = await generatePlatformDrafts(
      { material: MATERIAL, target: 'both', currentDrafts: DRAFTS },
      LLM_SETTINGS
    );

    assert.equal(res.ok, false);
    assert.equal(res.modeUsed, 'llm');
    assert.equal(res.xhs, undefined, '缺少 csdn 字段时不得回传半成品小红书稿');
    assert.equal(res.csdn, undefined);
    assert.match(res.error, /csdn/i);
    assert.ok(res.factCheck);
    assert.deepEqual(DRAFTS, draftsBefore, '失败不得修改原手稿');

    // 生产实现为一次「双平台」请求：这是无法单独重试失败侧的根因
    assert.equal(fake.calls.length, 1);
    assert.match(fake.calls[0].url, /^https:\/\/api\.fake\.invalid\/v1\/chat\/completions$/);
    // 请求体是转义后的 JSON，断言字段名出现即可
    assert.ok(fake.calls[0].body.includes('xhs'));
    assert.ok(fake.calls[0].body.includes('csdn'));
    assert.ok(fake.calls[0].body.includes('outputSchema'));
  } finally {
    fake.restore();
  }
});

test('llm mode: HTTP 429 fails both platforms; auto mode degrades to local and replaces both drafts with a notice', async () => {
  const failing = installFakeFetch([{ status: 429, json: { error: { message: 'rate limited (offline fixture)' } } }]);
  try {
    const res = await generatePlatformDrafts(
      { material: MATERIAL, target: 'both', currentDrafts: DRAFTS },
      LLM_SETTINGS
    );
    assert.equal(res.ok, false);
    assert.equal(res.xhs, undefined);
    assert.equal(res.csdn, undefined);
    assert.match(res.error, /失败/);
    assert.equal(failing.calls.length, 1);
    assert.deepEqual(DRAFTS, template.drafts);
  } finally {
    failing.restore();
  }

  const degrading = installFakeFetch([{ status: 429, json: { error: { message: 'rate limited (offline fixture)' } } }]);
  try {
    const res = await generatePlatformDrafts(
      { material: MATERIAL, target: 'both', currentDrafts: DRAFTS },
      { ...LLM_SETTINGS, mode: 'auto' }
    );
    assert.equal(res.ok, true);
    assert.equal(res.modeUsed, 'structured-local');
    assert.match(res.notice, /降级/);
    assert.ok(res.xhs && res.csdn, 'auto 降级会同时替换两个平台的稿件（不是逐平台隔离）');
    assert.equal(degrading.calls.length, 1);
  } finally {
    degrading.restore();
  }
});

test('offline safety: the fixture LLM host is never reachable, so every assertion above ran without real traffic', () => {
  // 防止夹具被误改成真实服务地址
  assert.match(LLM_SETTINGS.baseUrl, /\.invalid(\/|$)/);
  assert.equal(LLM_SETTINGS.apiKey.startsWith('sk-test-'), true);
  assert.match(MATERIAL.content, /v3\.2\.0/);
});
