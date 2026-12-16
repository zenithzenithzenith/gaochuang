import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as photo from '../dist-electron/shared/kuaishou-photo.js';

test('快手图文只计数，不提供截断或摘句入口，且预算含标题与换行', () => {
  assert.equal('compressKuaishouPhotoBody' in photo, false);
  assert.equal(photo.kuaishouPhotoCaptionLength('A', '字'.repeat(498)), 500);
  assert.equal(photo.kuaishouPhotoCaptionLength('图文', '😺'.repeat(249)), 501);
});
