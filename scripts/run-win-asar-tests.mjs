#!/usr/bin/env node
import { spawn } from 'node:child_process';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_ASAR_SHARDS } from './run-asar-tests.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const WIN_INSTALLER_SHARD = 'tests/asar/installer-windows.test.mjs';
// Split the 13-test Windows installer suite into two balanced halves (exhaustive via negative-lookahead complement).
const WIN_HALF1_SRC =
    '^(?:install\\.|installers |Windows (?:Get-ClientResources|install\\.ps1 (?:end-to-end|uninstall never|syncs the engine dir)))';
const WIN_SUBSHARDS = [
    { suffix: 'part 1/2', filter: WIN_HALF1_SRC },
    { suffix: 'part 2/2', filter: `^(?!${WIN_HALF1_SRC})` }
];

// Exclude macOS-only shards (0 tests on win32) and Python fallback parity (asar_patcher.py is macOS-only and runs on Linux + macOS).
const MACOS_ONLY_SHARDS = new Set(['tests/asar/installer-macos.test.mjs', 'tests/asar/installer-macos-autoheal.test.mjs']);
const OTHER_CORE_SHARDS = CORE_ASAR_SHARDS.filter((shard) => shard !== WIN_INSTALLER_SHARD && !MACOS_ONLY_SHARDS.has(shard));
const OTHER_PWSH_SHARDS = ['tests/asar/installer-contracts.test.mjs', 'tests/asar/hook-v4.test.mjs'];

const TASKS = [
    ...WIN_SUBSHARDS.map((sub) => ({
        label: `${WIN_INSTALLER_SHARD} [${sub.suffix}] (PS 5.1)`,
        args: [WIN_INSTALLER_SHARD],
        env: {
            ...process.env,
            AGT_ASAR_TEST_FILTER: sub.filter
        }
    })),
    ...WIN_SUBSHARDS.map((sub) => ({
        label: `${WIN_INSTALLER_SHARD} [${sub.suffix}] (PS 7 windows-ps)`,
        args: [WIN_INSTALLER_SHARD],
        env: {
            ...process.env,
            AGT_POWERSHELL_BIN: 'pwsh',
            AGT_ASAR_TEST_SCOPE: 'windows-ps',
            AGT_ASAR_TEST_FILTER: sub.filter
        }
    })),
    ...OTHER_PWSH_SHARDS.map((shard) => ({
        label: `${shard} (PS 7 windows-ps)`,
        args: [shard],
        env: {
            ...process.env,
            AGT_POWERSHELL_BIN: 'pwsh',
            AGT_ASAR_TEST_SCOPE: 'windows-ps'
        }
    })),
    ...OTHER_CORE_SHARDS.map((shard) => ({
        label: `${shard} (PS 5.1)`,
        args: [shard],
        env: process.env
    })),
    {
        label: 'tests/asar/negative.test.mjs',
        args: ['tests/asar/negative.test.mjs'],
        env: process.env
    }
];

/**
 * Run a single test shard child process and capture its output and exit code.
 * @param {{ label: string; args: string[]; env: NodeJS.ProcessEnv }} task
 */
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
    // 2x logical CPUs (8 workers on 4-vCPU runners) overlaps PowerShell I/O sleeps without 18-process CLR thrashing.
    const concurrency = Math.max(4, Math.min(TASKS.length, os.availableParallelism() * 2));
    const results = new Array(TASKS.length);
    let nextIdx = 0;
    const workers = Array.from({ length: concurrency }, async () => {
        while (nextIdx < TASKS.length) {
            const idx = nextIdx++;
            results[idx] = await runTask(TASKS[idx]);
        }
    });
    await Promise.all(workers);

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
    console.log(`\nParallel Windows ASAR suite (${TASKS.length} shards, concurrency=${concurrency}) finished in ${wallSec}s.`);
    if (failed) {
        process.exitCode = 1;
    }
}

main();
