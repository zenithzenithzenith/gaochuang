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
    querySelector: () => null,
    querySelectorAll: () => [],
    dataset: { topic: chip === undefined ? undefined : JSON.stringify({name:chip}) },
    getBoundingClientRect: box
  };
  for (const child of children) child.parentNode = node;
  return node;
}

function page({ transform = (input) => input, fixedNodes, chips = [] } = {}) {
  let body = '';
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
          body += transform(params.text);
        }
        return {};
      }
    },
    async executeJavaScript(script) {
      if (script.includes('(nextTitle)')) { title.value = '回读回归测试'; return true; }
      if (script.includes('range.selectNodeContents(el)')) return true;
      if (!script.includes('const href = location.href')) throw Error('unexpected document operation');
      const nodes = fixedNodes ?? body.split('\n').map((line,i) =>
        element(i === 0 ? 'P' : 'DIV', line ? [text(line)] : [element('BR')]));
      const editor = element('DIV', nodes);
      editor.querySelectorAll = () => chips;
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
