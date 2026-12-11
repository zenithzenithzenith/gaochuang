import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { KNOWN_PLATFORM_IDS } from '../dist-electron/shared/creator-contract.js';

const dir = new URL('../src/renderer/assets/platforms/', import.meta.url);
const registry = readFileSync(new URL('../src/renderer/components/PlatformBrandIcon.tsx', import.meta.url), 'utf8');

test('each platform has exactly one offline brand icon and a first-party source record', () => {
  const assets = readdirSync(dir).filter((file) => /\.(?:png|jpg|ico)$/.test(file));
  assert.deepEqual(assets.map((file) => file.replace(/\.[^.]+$/, '')).sort(), [...KNOWN_PLATFORM_IDS].sort());
  const sources = readFileSync(new URL('SOURCES.tsv', dir), 'utf8').trim().split(/\r?\n/).map((row) => row.split('\t'));
  assert.deepEqual(sources.map(([key]) => key).sort(), [...KNOWN_PLATFORM_IDS].sort());
  for (const [key, page, assetUrl] of sources) {
    const file = assets.find((name) => name.startsWith(key + '.'));
    assert.ok(registry.includes('/platforms/' + file + '?url'), file);
    assert.ok(['apps.apple.com', 'dev.to', 'channels.weixin.qq.com'].includes(new URL(page).hostname), page);
    assert.equal(new URL(assetUrl).protocol, 'https:');
    const bytes = readFileSync(new URL(file, dir));
    if (file.endsWith('.png')) assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', file);
    if (file.endsWith('.jpg')) assert.equal(bytes.subarray(0, 2).toString('hex'), 'ffd8', file);
    if (file.endsWith('.ico')) assert.equal(bytes.subarray(0, 4).toString('hex'), '00000100', file);
  }
});
