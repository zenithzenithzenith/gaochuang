import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { fillXhsDraft, snapshotXhsDom, XHS_IMAGE_URL } from '../dist-electron/main/adapters/xhs.js';

const first = '这是创作者测试的第一段。';
const second = '这是换行后必须保留的第二段。';
const last = '这段用来验证空行之后的内容。';
const preview = 'https://fixture.invalid/preview.png';
const box = () => ({ width: 120, height: 120 });
const text = (data) => ({ nodeType: 3, nodeName: '#text', data });

function element(tagName, children = [], { classes = [], chip } = {}) {
  const node = {
    nodeType: 1, nodeName: tagName, tagName, isConnected: true, childNodes: children,
    classList: { contains: (name) => classes.includes(name) },
    matches: () => chip !== undefined,
    closest: () => null,
    getAttribute: () => '',
    querySelector: () => children.find(child => child.dataset?.topic !== undefined) ?? null,
    querySelectorAll: () => [],
    dataset: { topic: chip === undefined ? undefined : JSON.stringify({name:chip}) },
    getBoundingClientRect: box
  };
  for (const child of children) child.parentNode = node;
  return node;
}

function page({ transform = (input) => input, fixedNodes, chips = [], shiftAfterHash = false,
  insertChipInsideBody = false } = {}) {
  let body = '';
  let cursor = 0;
  const topicNames = [];
  const title = {
    tagName: 'INPUT', isConnected: true, value: '',
    closest: () => null, getAttribute: () => '', getBoundingClientRect: box
  };
  const insertions = [];
  const image = { complete: true, naturalWidth: 640, naturalHeight: 480, currentSrc: preview,
    className: '', getBoundingClientRect: box, closest: () => ({}) };
  const wc = {
    getURL: () => XHS_IMAGE_URL, isDestroyed: () => false,
    loadURL: () => { throw Error('this operation must not navigate away'); },
    debugger: {
      isAttached: () => false, attach() {}, detach() {},
      async sendCommand(method, params) {
        // Chromium's rawKeyDown + keyUp Enter pair does not produce a paragraph.
        if (method === 'Input.insertText') {
          insertions.push(params.text);
          const inserted = transform(params.text);
          body = body.slice(0, cursor) + inserted + body.slice(cursor);
          cursor += inserted.length;
          if (shiftAfterHash && params.text === '\n#') cursor = body.indexOf('表现') + 1;
        }
        return {};
      }
    },
    async executeJavaScript(script) {
      if (script.includes('(nextTitle)')) { title.value = '回读回归测试'; return true; }
      if (script.includes('range.selectNodeContents(el)')) return true;
      // A toolbar click would reset the contenteditable cursor between 表 and 现.
      // Any regression to that older script is a hard fixture failure.
      if (script.includes('topicBtn')) throw Error('toolbar sends cursor back between 表 / 现');
      if (script.includes('(expectedUrl, action, token)')) {
        if (script.includes(',"place",""')) { cursor = body.length; return true; }
        if (script.includes(',"verify",""')) return cursor === body.length;
        return false;
      }
      if (script.includes('(expectedUrl, targetTopic)')) {
        const token = /\n#([^\n]+)$/.exec(body);
        if (!token || cursor !== body.length) return false;
        topicNames.push(token[1]);
        body = body.slice(0, token.index);
        cursor = body.length;
        return true;
      }
      if (!script.includes('const href = location.href')) throw Error('unexpected document operation');
      const rendered = topicNames.map(name => element('SPAN', [text('#' + name)], { chip: name }));
      const nodes = fixedNodes ?? body.split('\n').map((line,i,lines) => {
        let children = line ? [text(line)] : [element('BR')];
        if (i === lines.length - 1 && rendered.length && insertChipInsideBody) {
          const mid = line.indexOf('表现') + 1;
          if (mid > 0) children = [text(line.slice(0, mid)), ...rendered, text(line.slice(mid))];
        }
        return element(i === 0 ? 'P' : 'DIV', children);
      });
      if (!fixedNodes && !insertChipInsideBody && rendered.length) {
        const where = /\n#[^\n]*$/.test(body) ? nodes.length - 1 : nodes.length;
        nodes.splice(where, 0, ...rendered.map(chip => element('DIV', [chip])));
      }
      const editor = element('DIV', nodes);
      editor.querySelectorAll = () => [...chips, ...rendered];
      const document = {
        body: { innerText: '' },
        querySelector: () => null,
        querySelectorAll(sel) {
          if (sel.startsWith('input[')) return [title];
          if (sel.startsWith('.tiptap[')) return [editor];
          if (sel.includes(' img')) return [image];
          return [];
        }
      };
      return vm.runInNewContext(script, {
        document,
        location: { href: XHS_IMAGE_URL },
        URL,
        getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
        Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 }
      });
    }
  };
  return { wc, insertions };
}

const draft = (body) => ({ platform: 'xhs', title: '回读回归测试', body, topics: [], imageIds: [] });

test('XHS inserts two Chinese paragraphs in one native operation and verifies the full body and existing preview', async () => {
  const f = page();
  const body = first + '\n' + second;
  const result = await fillXhsDraft(f.wc, draft(body), []);
  assert.deepEqual(f.insertions, [body]);
  assert.equal(result.status, 'filled_verified');
  assert.equal(result.details.imageCountActual, 1);
  assert.equal((await snapshotXhsDom(f.wc)).bodyText, body);
});

test('XHS rejects omitted paragraphs, collapsed blank lines, and a stale body with the same prefix', async () => {
  const body = first + '\n\n' + second + '\n' + last;
  for (const corrupted of [first, body.replace('\n\n','\n'), first + '\n\n' + second + '\n旧的最后一段。']) {
    const f = page({ transform: () => corrupted });
    const result = await fillXhsDraft(f.wc, draft(body), []);
    assert.deepEqual(f.insertions, [body]);
    assert.equal(result.status, 'filled_partial');
    assert.equal(result.details.bodyVerified, false);
  }
});

test('TipTap block and BR boundaries preserve a blank line without ingesting a real topic-chip label', async () => {
  const chip = element('SPAN', [text('#排版测试[话题]#')], { chip: '排版测试' });
  const f = page({ chips: [chip], fixedNodes: [
    element('P', [text(first), element('BR'), element('BR'), text(second)]),
    element('P', [element('SPAN', [text(last)]), chip, element('BR', [], { classes: ['ProseMirror-trailingBreak'] })])
  ] });
  const snap = await snapshotXhsDom(f.wc);
  assert.equal(snap.bodyText, first + '\n\n' + second + '\n' + last);
  assert.deepEqual(Array.from(snap.tags), ['排版测试']);
});

const topicBody = first + '\n\n' + '预计取得更好的表现。';
const taggedDraft = () => ({ ...draft(topicBody), topics: ['鸿蒙7', '操作系统'] });

test('XHS never clicks the stale-caret topic toolbar; each chip follows the intact 表现 and blank line', async () => {
  const f = page();
  const result = await fillXhsDraft(f.wc, taggedDraft(), []);
  assert.equal(result.status, 'filled_verified', result.message);
  assert.deepEqual(f.insertions, [topicBody, '\n#', '鸿蒙7', '\n#', '操作系统']);
  assert.deepEqual(result.details.resolvedTopics, ['鸿蒙7', '操作系统']);
  const snap = await snapshotXhsDom(f.wc);
  assert.equal(snap.bodyText, topicBody);
  assert.equal(snap.hasInlineTopic, false);
});

test('XHS stops before typing topic when caret jumps back between 表 and 现', async () => {
  const f = page({ shiftAfterHash: true });
  const result = await fillXhsDraft(f.wc, taggedDraft(), []);
  assert.equal(result.status, 'filled_partial');
  assert.match(result.message, /停止自动添加话题/);
  assert.deepEqual(f.insertions, [topicBody, '\n#']);
  assert.match((await snapshotXhsDom(f.wc)).bodyText, /表现。/);
});

test('XHS detects a platform-inserted chip between 表 and 现 even when stripped body still compares equal', async () => {
  const f = page({ insertChipInsideBody: true });
  const result = await fillXhsDraft(f.wc, taggedDraft(), []);
  assert.equal(result.status, 'filled_partial');
  assert.equal(result.details.bodyVerified, false);
  assert.deepEqual(f.insertions, [topicBody, '\n#', '鸿蒙7']);
  const snap = await snapshotXhsDom(f.wc);
  assert.equal(snap.bodyText, topicBody);
  assert.equal(snap.hasInlineTopic, true);
});
