// 把 project-v1.json 落成一个「真实磁盘上的 version:1 项目目录」。
//
// 为什么要模板替换：真实 v1 存档里的图片与项目路径是绝对路径，直接提交会绑定到某台机器。
// 夹具保留 {{ASSETS_DIR}} / {{PROJECT_PATH}} 占位符，本模块在临时目录里替换为绝对路径，
// 并复制两张真实 PNG。素材正文保持 CRLF，用于验证 Windows 换行兼容。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURE_DIR = fileURLToPath(new URL('.', import.meta.url));
export const V1_TEMPLATE_PATH = path.join(FIXTURE_DIR, 'project-v1.json');
export const ASSETS_DIR = path.join(FIXTURE_DIR, 'assets');
export const V1_STALE_IMAGE_PATH =
  'C:\\Users\\fixture\\AppData\\Roaming\\gaochuang\\legacy-missing-shot.png';

export function readV1TemplateRaw() {
  return JSON.parse(fs.readFileSync(V1_TEMPLATE_PATH, 'utf8'));
}

export function makeTempDir(prefix = 'gaochuang-v1-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * 在 baseDir 下生成真实的 v1 项目：
 *   baseDir/assets/*.png          复制自夹具（绝对路径可读）
 *   baseDir/project-workspace.json 替换占位符后的存档
 *
 * 返回原始模板（含占位符）、实际写盘文本与关键绝对路径，供断言使用。
 */
export function materializeV1Project(baseDir) {
  const assetsDir = path.join(baseDir, 'assets');
  const projectFilePath = path.join(baseDir, 'project-workspace.json');
  fs.mkdirSync(assetsDir, { recursive: true });

  for (const name of ['fixture-cover.png', 'fixture-timeline.png']) {
    fs.copyFileSync(path.join(ASSETS_DIR, name), path.join(assetsDir, name));
  }

  const template = readV1TemplateRaw();

  // 在已解析的对象上替换占位符，避免手工转义 Windows 反斜杠；
  // 先处理 `{{ASSETS_DIR}}/` 形式，保证分隔符与宿主一致。
  const replaceTokens = (value) => {
    if (typeof value === 'string') {
      return value
        .split('{{ASSETS_DIR}}/').join(`${assetsDir}${path.sep}`)
        .split('{{ASSETS_DIR}}').join(assetsDir)
        .split('{{PROJECT_PATH}}').join(projectFilePath);
    }
    if (Array.isArray(value)) return value.map(replaceTokens);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, val]) => [key, replaceTokens(val)]));
    }
    return value;
  };

  const raw = replaceTokens(template);
  const serialized = JSON.stringify(raw, null, 2);
  fs.writeFileSync(projectFilePath, serialized, 'utf8');
  return {
    baseDir,
    assetsDir,
    projectFilePath,
    template,
    raw,
    serialized
  };
}
