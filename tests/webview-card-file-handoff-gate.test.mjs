import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

test('native video card permits only the two production WeChat file-handoff function bodies', () => {
  const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const adapter = read('../src/main/adapters/wechat-channels.ts');
  const host = read('../tools/webview-card/Program.cs');
  for (const [source, digestName] of [['ARM_FILE_HANDOFF','armHash'],['READ_FILE_HANDOFF','readHash']]) {
    const body = adapter.match(new RegExp('const '+source+' = `([\\s\\S]*?)`;'))?.[1];
    assert.ok(body, source);
    const hex = crypto.createHash('sha256').update(body).digest('hex').toUpperCase();
    assert.ok(host.includes('const string '+digestName+' = "'+hex+'";'), digestName);
    assert.notEqual(crypto.createHash('sha256').update(body+' ').digest('hex').toUpperCase(), hex);
  }
  assert.match(host, /method == "Runtime\.callFunctionOn"[\s\S]*?if \(dy \|\| !AllowedFileHandoffCall\(args\)\)/);
  assert.match(host, /prop\.Name is not \("functionDeclaration" or "objectId" or "returnByValue" or "arguments"\)/);
});
