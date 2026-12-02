// 离线测试用 electron 桩。
//
// src/main/store.ts 顶层 `import { nativeImage } from 'electron'`，node:test 无法加载真实 electron。
// 这里只实现 store.ts 实际用到的 nativeImage 子集：把图片解码视为「无法解码」，
// 从��让 hydrateImagePreviews 保留 id/path/sizeBytes，仅跳过 previewDataUrl / 宽高。
// 该桩只用于测试进程，不进入生产代码，也不读取任何账号或平台数据。

const emptyImage = {
  isEmpty: () => true,
  getSize: () => ({ width: 0, height: 0 }),
  resize() {
    return emptyImage;
  },
  toDataURL: () => ''
};

export const nativeImage = {
  createFromPath: () => emptyImage
};

export default { nativeImage };
