import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { exportArticlePublishBundle } from '../dist-electron/main/adapters/article-export.js';
import { exportVideoPublishBundle } from '../dist-electron/main/adapters/video-export.js';

const draft = (platform, values = {}) => ({
  platform, title: '稿窗导出', body: '完整正文', topics: ['标签'], imageIds: [], ...values
});
const media = values => ({
  videoAssetId: null, videoPath: null, videoName: null,
  coverAssetId: null, coverPath: null, coverName: null, ...values
});
const readManifest = async out => JSON.parse(await fs.readFile(out.manifestFilePath, 'utf8'));

async function makeFixture(t) {
  const tempRoot = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(tempRoot, 'gc-publish-integrity-'));
  t.after(async () => {
    const resolved = await fs.realpath(root);
    assert.equal(path.dirname(resolved), tempRoot);
    assert.match(path.basename(resolved), /^gc-publish-integrity-/);
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const file = async (name, content) => {
    const filename = path.join(root, name);
    await fs.writeFile(filename, content);
    return filename;
  };
  return { root, file, exportDir: path.join(root, 'exports') };
}

test('article export reports a missing image by ID without exposing original source paths', async t => {
  const f = await makeFixture(t);
  const okImage = await f.file('present.png', 'image-bytes');
  const missingImage = path.join(f.root, 'private-source-does-not-exist.png');
  const result = await exportArticlePublishBundle('zhihu',
    draft('zhihu', { imageIds: ['available', 'missing', 'removed'] }),
    [{ id: 'available', name: 'available.png', path: okImage },
      { id: 'missing', name: 'missing.png', path: missingImage }], f.exportDir);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'partial');
  assert.match(result.message, /不完整.*缺少 2 项素材/);
  assert.deepEqual(result.exportedImages, ['images/available.png']);
  const manifest = await readManifest(result);
  assert.equal(manifest.status, 'partial');
  assert.deepEqual(manifest.missingAssets, [
    { kind: 'image', id: 'missing', name: 'missing.png', reason: 'not_found' },
    { kind: 'image', id: 'removed', name: null, reason: 'unlinked' }
  ]);
  assert.ok(!JSON.stringify(manifest).includes('private-source-does-not-exist'));
  assert.equal(await fs.readFile(path.join(result.bundleDir, result.exportedImages[0]), 'utf8'), 'image-bytes');
  assert.match(await fs.readFile(result.markdownFilePath, 'utf8'), /完整正文/);
});

test('two colliding article image names keep distinct bytes and selection order', async t => {
  const f = await makeFixture(t);
  const a = await f.file('a.png', 'first image');
  const b = await f.file('b.png', 'second image');
  const result = await exportArticlePublishBundle('juejin', draft('juejin', { imageIds: ['b', 'a'] }),
    [{ id: 'a', name: 'same.png', path: a }, { id: 'b', name: 'SAME.png', path: b }], f.exportDir);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'complete');
  assert.equal(new Set(result.exportedImages.map(name => name.toLowerCase())).size, 2);
  assert.equal(await fs.readFile(path.join(result.bundleDir, result.exportedImages[0]), 'utf8'), 'second image');
  assert.equal(await fs.readFile(path.join(result.bundleDir, result.exportedImages[1]), 'utf8'), 'first image');
  assert.deepEqual((await readManifest(result)).localImages, result.exportedImages);
});

test('article export includes linked video and cover and never overwrites article or manifest', async t => {
  const f = await makeFixture(t);
  const video = await f.file('video.mp4', 'video bytes');
  const cover = await f.file('cover.png', 'cover bytes');
  const chosen = { id: 'cover', name: 'cover.png', path: cover };
  const result = await exportArticlePublishBundle('zhihu',
    draft('zhihu', { videoAssetId: 'video', coverAssetId: 'cover' }), [chosen], f.exportDir,
    media({ videoAssetId: 'video', videoPath: video, videoName: 'manifest.json' }));
  assert.equal(result.ok, true);
  assert.equal(await fs.readFile(result.videoFilePath, 'utf8'), 'video bytes');
  assert.equal(await fs.readFile(result.coverFilePath, 'utf8'), 'cover bytes');
  assert.equal((await readManifest(result)).videoFile, path.basename(result.videoFilePath));
  assert.equal((await readManifest(result)).coverFile, path.basename(result.coverFilePath));
});

test('concurrent same-title article exports never reuse a folder or retain the first bundle media in the second', async t => {
  const f = await makeFixture(t);
  const first = await f.file('a.png', 'first image');
  const second = await f.file('b.png', 'second image');
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-13T09:00:00Z') });
  const [a, b] = await Promise.all([
    exportArticlePublishBundle('zhihu', draft('zhihu', { body: '第一版正文', imageIds: ['a'] }),
      [{ id: 'a', name: 'first.png', path: first }], f.exportDir),
    exportArticlePublishBundle('zhihu', draft('zhihu', { body: '第二版正文', imageIds: ['b'] }),
      [{ id: 'b', name: 'second.png', path: second }], f.exportDir)
  ]);
  assert.ok(a.ok && b.ok);
  assert.notEqual(a.bundleDir, b.bundleDir);
  assert.match(await fs.readFile(a.markdownFilePath, 'utf8'), /第一版正文/);
  assert.deepEqual(await fs.readdir(path.join(b.bundleDir, 'images')), ['second.png']);
});

test('video export marks absent bindings and original files as partial, not success', async t => {
  const f = await makeFixture(t);
  const result = await exportVideoPublishBundle('bilibili',
    draft('bilibili', { videoAssetId: 'video', coverAssetId: 'cover' }),
    media({ coverAssetId: 'cover', coverPath: path.join(f.root, 'gone-cover.png') }), f.exportDir);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'partial');
  assert.match(result.message, /不完整.*缺少 2 项素材/);
  const manifest = await readManifest(result);
  assert.equal(manifest.status, 'partial');
  assert.equal(manifest.videoFile, null);
  assert.equal(manifest.coverFile, null);
  assert.deepEqual(manifest.missingAssets.map(x => [x.kind, x.id, x.reason]),
    [['video', 'video', 'unlinked'], ['cover', 'cover', 'not_found']]);
  const caption = await fs.readFile(result.captionFilePath, 'utf8');
  assert.match(caption, /完整正文/);
  assert.match(caption, /已绑定，但文件缺失或不可用/);
});

test('even surprising video media names cannot overwrite a reserved output file or another asset', async t => {
  const f = await makeFixture(t);
  const video = await f.file('video.txt', 'bound video bytes');
  const cover = await f.file('cover.txt', 'bound cover bytes');
  const result = await exportVideoPublishBundle('bilibili', draft('bilibili'),
    media({ videoPath: video, videoName: 'CAPTION.txt', coverPath: cover, coverName: 'caption.txt' }), f.exportDir);
  assert.equal(result.ok, true);
  const output = await readManifest(result);
  assert.equal(new Set([output.videoFile, output.coverFile, output.captionFile].map(x => x.toLowerCase())).size, 3);
  assert.equal(await fs.readFile(result.videoFilePath, 'utf8'), 'bound video bytes');
  assert.equal(await fs.readFile(result.coverFilePath, 'utf8'), 'bound cover bytes');
  assert.match(await fs.readFile(result.captionFilePath, 'utf8'), /完整正文/);
});
