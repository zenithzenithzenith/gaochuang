import test from 'node:test';
import assert from 'node:assert/strict';
import { canOpenCsdnRichFallback, CSDN_RICH_EDITOR_URL, CSDN_MARKDOWN_EDITOR_URL } from '../dist-electron/shared/csdn-entry.js';
import { isAllowedPlatformCardUrl } from '../dist-electron/shared/navigation.js';

test('CSDN Markdown stays separate; explicit rich fallback is limited to its implemented media scope', () => {
  const draft = {body:'纯正文',imageIds:[]};
  assert.equal(canOpenCsdnRichFallback(draft),true);
  assert.equal(canOpenCsdnRichFallback({...draft,imageIds:['one']}),true);
  for (const body of ['![图](https://example.org/photo.png)', '![图][ref]', '<img src="x">']) {
    assert.equal(canOpenCsdnRichFallback({...draft,body}),false);
  }
  for(const extra of [{imageIds:['one','two']},{body:'![示例](image:one)'},{videoAssetId:'vid'},{coverAssetId:'cover'}]){
    assert.equal(canOpenCsdnRichFallback({...draft,...extra}),false);
  }
  assert.notEqual(CSDN_RICH_EDITOR_URL,CSDN_MARKDOWN_EDITOR_URL);
  assert.equal(isAllowedPlatformCardUrl('csdn',CSDN_RICH_EDITOR_URL),true);
  assert.equal(isAllowedPlatformCardUrl('csdn',CSDN_MARKDOWN_EDITOR_URL),true);
});
