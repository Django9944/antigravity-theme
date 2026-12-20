#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_ASAR_SHARDS, EXTRA_ASAR_SHARDS } from './run-asar-tests.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const PWSH_SHARDS = ['tests/asar/installer-windows.test.mjs', 'tests/asar/hook-v4.test.mjs', 'tests/asar/installer-contracts.test.mjs'];

const TASKS = [
    ...CORE_ASAR_SHARDS.map((shard) => ({
        label: `${shard} (PS 5.1)`,
        args: [shard],
        env: process.env
    })),
    ...EXTRA_ASAR_SHARDS.map((shard) => ({
        label: shard,
        args: [shard],
        env: process.env
    })),
    ...PWSH_SHARDS.map((shard) => ({
        label: `${shard} (PS 7 windows-ps)`,
        args: [shard],
        env: {
            ...process.env,
            AGT_POWERSHELL_BIN: 'pwsh',
            AGT_ASAR_TEST_SCOPE: 'windows-ps'
        }
    }))
];

function runTask(task) {
    return new Promise((resolveTask) => {
        const startedAt = Date.now();
        const child = spawn(process.execPath, task.args, {
            cwd: ROOT,
            env: task.env,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        const stdoutChunks = [];
        const stderrChunks = [];
        child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
        child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
        child.on('error', (err) => {
            resolveTask({
                label: task.label,
                code: 1,
                signal: null,
                durationMs: Date.now() - startedAt,
                stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                stderr: `${Buffer.concat(stderrChunks).toString('utf8')}\n${err.stack || err.message}`
            });
        });
        child.on('close', (code, signal) => {
            resolveTask({
                label: task.label,
                code,
                signal,
                durationMs: Date.now() - startedAt,
                stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                stderr: Buffer.concat(stderrChunks).toString('utf8')
            });
        });
    });
}

async function main() {
    const totalStart = Date.now();
    const results = await Promise.all(TASKS.map(runTask));
    let failed = false;
    let pwshPassed = 0;

    for (const res of results) {
        const sec = (res.durationMs / 1000).toFixed(1);
        const statusText = res.signal ? `signal=${res.signal}` : `exit=${res.code}`;
        console.log(`\n=== ${res.label} (${statusText}, ${sec}s) ===`);
        if (res.stdout) {
            process.stdout.write(res.stdout);
            if (res.label.includes('PS 7 windows-ps')) {
                for (const m of res.stdout.matchAll(/All\s+(\d+)\s+tests\s+passed!/g)) {
                    pwshPassed += Number.parseInt(m[1], 10);
                }
            }
        }
        if (res.stderr) process.stderr.write(res.stderr);
        if (res.code !== 0 || res.signal) {
            failed = true;
        }
    }

    const minPwsh = process.platform === 'win32' ? 12 : 1;
    if (pwshPassed < minPwsh) {
        console.error(`PS 7 windows-ps shards matched only ${pwshPassed} test(s); expected at least ${minPwsh}.`);
        failed = true;
    }

    const wallSec = ((Date.now() - totalStart) / 1000).toFixed(1);
    console.log(`\nParallel Windows ASAR suite (${TASKS.length} shards) finished in ${wallSec}s.`);
    if (failed) {
        process.exitCode = 1;
    }
}

main();
