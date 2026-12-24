#!/usr/bin/env node
import { spawn } from 'node:child_process';
import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_ASAR_SHARDS, EXTRA_ASAR_SHARDS } from './run-asar-tests.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const WIN_INSTALLER_SHARD = 'tests/asar/installer-windows.test.mjs';
const WIN_PART1_SRC =
    '^(?:install\\.|installers |Windows (?:Get-ClientResources|install\\.ps1 (?:-AutoHeal rotates|builds Register|checks target)))';
const WIN_PART2_SRC = '^Windows install\\.ps1 (?:uninstall never|syncs the engine dir|verifies AGT_NODE_OK)';
const WIN_SUBSHARDS = [
    { suffix: 'part 1/3', filter: WIN_PART1_SRC },
    { suffix: 'part 2/3', filter: WIN_PART2_SRC },
    { suffix: 'part 3/3', filter: `^(?!(?:${WIN_PART1_SRC}|${WIN_PART2_SRC}))` }
];

const OTHER_CORE_SHARDS = CORE_ASAR_SHARDS.filter((shard) => shard !== WIN_INSTALLER_SHARD);
const OTHER_PWSH_SHARDS = ['tests/asar/installer-contracts.test.mjs', 'tests/asar/hook-v4.test.mjs'];

// Queue heavy shards first so a bounded worker pool keeps all vCPUs busy without tail stragglers.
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
    ...EXTRA_ASAR_SHARDS.map((shard) => ({
        label: shard,
        args: [shard],
        env: process.env
    }))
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
    const concurrency = Math.max(2, Math.min(TASKS.length, os.availableParallelism()));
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
