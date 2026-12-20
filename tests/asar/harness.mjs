import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_SCOPE = process.env.AGT_ASAR_TEST_SCOPE || 'all';
const TEST_FILTER_RAW = process.env.AGT_ASAR_TEST_FILTER || '';
const TEST_FILTER_RE = TEST_FILTER_RAW ? new RegExp(TEST_FILTER_RAW) : null;

export const WINDOWS_PS_TEST_RE =
  /^(?:Windows |install\.sh and install\.ps1 |TS-04, TS-06, TS-07 & TS-27 \(install\.ps1\)|TS-18 \(Windows\)|TS-19 \(OPT-05\)|TS-24 \(OPT-08\))/;

export function shouldRunTest(name) {
  if (TEST_FILTER_RE && !TEST_FILTER_RE.test(name)) {
    return false;
  }
  if (TEST_SCOPE === 'windows-ps') {
    return WINDOWS_PS_TEST_RE.test(name);
  }
  return true;
}

export function resolveWindowsPowerShellExe(preferFullPath = false) {
  const custom = process.env.AGT_POWERSHELL_BIN?.trim();
  if (custom) {
    if (preferFullPath && !custom.includes('\\') && !custom.includes('/')) {
      const found = spawnSync('where.exe', [custom], { encoding: 'utf8' });
      if (found.status === 0 && found.stdout.trim()) {
        return found.stdout.trim().split(/\r?\n/)[0].trim();
      }
    }
    return custom;
  }
  if (!preferFullPath) {
    return 'powershell.exe';
  }
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const candidate = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(candidate) ? candidate : 'powershell.exe';
}

export function createAsarSuite(prefix = 'ag-theme-test-') {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  let passed = 0;

  function test(name, fn) {
    if (!shouldRunTest(name)) return;
    try {
      fn();
      passed++;
      console.log(`[PASS] ${name}`);
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }

  async function testAsync(name, fn) {
    if (!shouldRunTest(name)) return;
    try {
      await fn();
      passed++;
      console.log(`[PASS] ${name}`);
    } catch (err) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }

  function finish() {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (process.exitCode && process.exitCode !== 0) {
      console.error('\nSome tests failed.');
      process.exit(process.exitCode);
    }
    if (passed > 0 || (!TEST_FILTER_RE && TEST_SCOPE === 'all')) {
      console.log(`\nAll ${passed} tests passed!`);
    }
    return passed;
  }

  return { tmpDir, test, testAsync, finish };
}
