// ESM resolve hook：把生产模块里的 `electron` 解析到本目录的离线桩。
// 通过 `node:module` 的 register() 在测试文件内启用，不修改 src/ 与 package.json。

const ELECTRON_STUB_URL = new URL('./electron-stub.mjs', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'electron') {
    return { url: ELECTRON_STUB_URL, shortCircuit: true, format: 'module' };
  }
  return nextResolve(specifier, context);
}
