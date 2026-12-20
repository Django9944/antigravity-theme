#!/usr/bin/env node
/**
 * Runs TypeScript 7 (`tsc`) `checkJs` validation against `tsconfig.runtime.json`
 * (`src/runtime/modules/*.js` + `core/hook-body.js`), staging a normalized copy of
 * `core/hook-body.js` (`'__AGT_ANCHOR_SOURCE__'` -> typed string expression) in
 * `os.tmpdir()` so `core/hook-body.js` stays 100% byte-identical on disk (`HOOK_CHANGED=0`).
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_CONFIG_PATH = resolve(ROOT_DIR, 'tsconfig.runtime.json');
const HOOK_BODY_PATH = resolve(ROOT_DIR, 'core', 'hook-body.js');

const scratchDir = mkdtempSync(join(tmpdir(), 'agt-tc-runtime-'));
try {
    const stagedCoreDir = join(scratchDir, 'core');
    mkdirSync(stagedCoreDir, { recursive: true });
    const hookRaw = readFileSync(HOOK_BODY_PATH, 'utf8');
    const hookNormalized = hookRaw.replace("'__AGT_ANCHOR_SOURCE__'", "/** @type {string} */ ('__AGT_ANCHOR_SOURCE__')");
    const stagedHookPath = join(stagedCoreDir, 'hook-body.js');
    writeFileSync(stagedHookPath, hookNormalized, 'utf8');

    const baseConfig = JSON.parse(readFileSync(BASE_CONFIG_PATH, 'utf8'));
    const stagedConfigPath = join(scratchDir, 'tsconfig.runtime.staged.json');
    writeFileSync(
        stagedConfigPath,
        JSON.stringify(
            {
                compilerOptions: {
                    ...baseConfig.compilerOptions,
                    typeRoots: [resolve(ROOT_DIR, 'node_modules/@types')]
                },
                include: [
                    resolve(ROOT_DIR, 'src/runtime/runtime-globals.d.ts'),
                    resolve(ROOT_DIR, 'src/runtime/modules/*.js'),
                    stagedHookPath
                ]
            },
            null,
            2
        ),
        'utf8'
    );

    const tscBin = resolve(ROOT_DIR, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
    const res = spawnSync(tscBin, ['-p', stagedConfigPath, '--noEmit'], {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        shell: process.platform === 'win32'
    });
    if (res.stdout) process.stdout.write(res.stdout.replaceAll(stagedHookPath, 'core/hook-body.js'));
    if (res.stderr) process.stderr.write(res.stderr.replaceAll(stagedHookPath, 'core/hook-body.js'));
    if (res.status !== 0) {
        process.exit(res.status ?? 1);
    }
} finally {
    rmSync(scratchDir, { recursive: true, force: true });
}
