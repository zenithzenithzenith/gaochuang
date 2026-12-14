const { existsSync, statSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');

if (process.platform !== 'win32') process.exit(0);
const output = join(__dirname, 'bin/Release/net10.0-windows');
const binary = join(output, 'GaoChuang.CardHost.dll');
const complete = ['GaoChuang.CardHost.exe', 'GaoChuang.CardHost.dll', 'GaoChuang.CardHost.runtimeconfig.json',
  'GaoChuang.CardHost.deps.json', 'Microsoft.Web.WebView2.Core.dll', 'runtimes/win-x64/native/WebView2Loader.dll']
  .every(file => existsSync(join(output, file)));
if (complete && ['CardHost.csproj', 'Program.cs'].every(file =>
    statSync(join(__dirname, file)).mtimeMs <= statSync(binary).mtimeMs)) process.exit(0);

const sdk = spawnSync('dotnet', ['--list-sdks'], { encoding: 'utf8', windowsHide: true });
if (sdk.status !== 0 || !/^10\./m.test(sdk.stdout)) {
  console.warn('未检测到 .NET 10 SDK，跳过 WebView2 组件构建。缺少组件时抖音和视频号将使用 Electron。');
  process.exit(0);
}
const result = spawnSync('dotnet', ['build', join(__dirname, 'CardHost.csproj'), '-c', 'Release'], {
  stdio: 'inherit', windowsHide: true
});
process.exitCode = result.status ?? 1;
