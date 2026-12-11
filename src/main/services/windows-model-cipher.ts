import { spawn } from 'node:child_process';
import path from 'node:path';
import type { SecretCipher } from './model-store';

const PREFIX = Buffer.from('gc-win-dpapi-v1\0');
const ERROR = 'Windows 系统密钥保护不可用';
const EXECUTABLE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** DPAPI CurrentUser: request and result travel through private pipes, never argv, logs, or plaintext files. */
function dpapi(operation: 'Protect' | 'Unprotect', bytes: Buffer): Promise<Buffer> {
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser',
    '$result=[Security.Cryptography.ProtectedData]::' + operation + '($b,$null,$scope)',
    '[Console]::Out.Write([Convert]::ToBase64String($result))'
  ].join('; ');
  return new Promise((resolve, reject) => {
    const child = spawn(EXECUTABLE, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore']
    });
    let encoded = '';
    const timeout = setTimeout(() => child.kill(), 8000);
    const fail = () => reject(new Error(ERROR));
    child.once('error', () => { clearTimeout(timeout); fail(); });
    child.stdin.on('error', fail);
    child.stdout.setEncoding('ascii');
    child.stdout.on('data', (chunk: string) => {
      encoded += chunk;
      if (encoded.length > 65536) child.kill();
    });
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (code !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return fail();
      resolve(Buffer.from(encoded, 'base64'));
    });
    child.stdin.end(bytes.toString('base64'), 'ascii');
  });
}

export function createWindowsModelCipher(legacy: SecretCipher): SecretCipher {
  let availability: Promise<boolean> | undefined;
  return {
    isAvailable: () => (availability ??= (async () => {
      try {
        const probe = Buffer.from('model-storage-availability');
        return (await dpapi('Unprotect', await dpapi('Protect', probe))).equals(probe);
      } catch {
        return false;
      }
    })()),
    encrypt: async (value) => Buffer.concat([PREFIX, await dpapi('Protect', Buffer.from(value, 'utf8'))]),
    decrypt: async (ciphertext) => {
      if (!ciphertext.subarray(0, PREFIX.length).equals(PREFIX)) return legacy.decrypt(ciphertext);
      return (await dpapi('Unprotect', ciphertext.subarray(PREFIX.length))).toString('utf8');
    }
  };
}
