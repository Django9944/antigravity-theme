#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const CORE_ASAR_SHARDS = [
    'tests/asar/patcher-core.test.mjs',
    'tests/asar/installer-windows.test.mjs',
    'tests/asar/installer-macos.test.mjs',
    'tests/asar/installer-macos-autoheal.test.mjs',
    'tests/asar/updater-upstream.test.mjs',
    'tests/asar/hook-v4.test.mjs',
    'tests/asar/installer-contracts.test.mjs'
];

export const EXTRA_ASAR_SHARDS = ['tests/asar/negative.test.mjs', 'tests/asar/parity.test.mjs'];

function runShard(scriptRel, env = process.env) {
    return new Promise((resolveShard) => {
        const startedAt = Date.now();
        const child = spawn(process.execPath, [scriptRel], {
            cwd: ROOT,
            env,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        const stdoutChunks = [];
        const stderrChunks = [];
        child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
        child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
        child.on('error', (err) => {
            resolveShard({
                label: scriptRel,
                code: 1,
                signal: null,
                durationMs: Date.now() - startedAt,
                stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                stderr: `${Buffer.concat(stderrChunks).toString('utf8')}\n${err.stack || err.message}`
            });
        });
        child.on('close', (code, signal) => {
            resolveShard({
                label: scriptRel,
                code,
                signal,
                durationMs: Date.now() - startedAt,
                stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                stderr: Buffer.concat(stderrChunks).toString('utf8')
            });
        });
    });
}

export async function runParallelAsarSuite({ includeExtras = true, env = process.env } = {}) {
    const shards = includeExtras ? [...CORE_ASAR_SHARDS, ...EXTRA_ASAR_SHARDS] : CORE_ASAR_SHARDS;
    const totalStart = Date.now();
    const results = await Promise.all(shards.map((s) => runShard(s, env)));
    let failed = false;
    let totalPassed = 0;

    for (const res of results) {
        const sec = (res.durationMs / 1000).toFixed(1);
        const statusText = res.signal ? `signal=${res.signal}` : `exit=${res.code}`;
        if (res.stdout || res.stderr || res.code !== 0 || res.signal) {
            console.log(`\n=== ${res.label} (${statusText}, ${sec}s) ===`);
        }
        if (res.stdout) {
            process.stdout.write(res.stdout);
            for (const m of res.stdout.matchAll(/All\s+(\d+)\s+(?:negative\s+)?(?:tests|checks)\s+passed!/g)) {
                totalPassed += Number.parseInt(m[1], 10);
            }
        }
        if (res.stderr) process.stderr.write(res.stderr);
        if (res.code !== 0 || res.signal) {
            failed = true;
        }
    }

    if ((env.AGT_ASAR_TEST_SCOPE || 'all') === 'windows-ps' && !env.AGT_ASAR_TEST_FILTER) {
        const minExpected = process.platform === 'win32' ? 12 : 1;
        if (totalPassed < minExpected) {
            console.error(`AGT_ASAR_TEST_SCOPE=windows-ps matched only ${totalPassed} test(s); expected at least ${minExpected}.`);
            failed = true;
        }
    }

    const wallSec = ((Date.now() - totalStart) / 1000).toFixed(1);
    console.log(`\nParallel ASAR suite (${shards.length} shards) finished in ${wallSec}s.`);
    if (failed) {
        process.exitCode = 1;
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const coreOnly = process.argv.includes('--core-only');
    await runParallelAsarSuite({ includeExtras: !coreOnly });
}
