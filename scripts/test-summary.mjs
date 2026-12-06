#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/**
 * Parse passed test count from Vitest CLI output.
 * @param {string} output
 * @returns {number}
 */
export function parseVitestCount(output) {
    const clean = String(output || '').replace(ANSI_ESCAPE_RE, '');
    const matches = [...clean.matchAll(/^\s*Tests\s+(?:\d+\s+failed\s*\|\s*)?(\d+)\s+passed\b/gm)];
    if (matches.length === 0) {
        throw new Error('Unable to parse passed Vitest test count from output');
    }
    const lastMatch = matches[matches.length - 1];
    return Number.parseInt(lastMatch[1], 10);
}

/**
 * Parse total check count from one or more `asar-script` suite outputs (`All N ... passed!`).
 * @param {string} output
 * @returns {number}
 */
export function parseAsarCount(output) {
    const clean = String(output || '').replace(ANSI_ESCAPE_RE, '');
    const matches = [...clean.matchAll(/All\s+(\d+)\s+(?:negative\s+)?(?:tests|checks)\s+passed!/gm)];
    if (matches.length === 0) {
        throw new Error('Unable to parse passed ASAR check count from output');
    }
    return matches.reduce((sum, match) => sum + Number.parseInt(match[1], 10), 0);
}

/**
 * Format the dual-line summary required by OPT-07 (`AC-07.6` / `TS-23`).
 * @param {{ vitestTests: number; asarChecks: number }} counts
 * @returns {string}
 */
export function formatTestSummary({ vitestTests, asarChecks }) {
    if (!Number.isInteger(vitestTests) || vitestTests < 0) {
        throw new Error(`Invalid vitest test count: ${String(vitestTests)}`);
    }
    if (!Number.isInteger(asarChecks) || asarChecks < 0) {
        throw new Error(`Invalid asar check count: ${String(asarChecks)}`);
    }
    return `vitest: ${vitestTests} tests\nasar-script: ${asarChecks} checks`;
}

/**
 * Parse `--vitest-log` / `--asar-log` flags or execute both suites directly.
 * @param {string[]} [argv]
 */
function runCli(argv = process.argv.slice(2)) {
    let vitestLogPath = '';
    let asarLogPath = '';
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--vitest-log' && argv[i + 1]) {
            vitestLogPath = argv[++i];
        } else if (argv[i] === '--asar-log' && argv[i + 1]) {
            asarLogPath = argv[++i];
        }
    }

    let vitestOut = '';
    let asarOut = '';
    if (vitestLogPath && asarLogPath) {
        vitestOut = readFileSync(resolve(vitestLogPath), 'utf8');
        asarOut = readFileSync(resolve(asarLogPath), 'utf8');
    } else {
        const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
        const vRes = spawnSync(pnpmBin, ['test'], { encoding: 'utf8' });
        if (vRes.status !== 0) {
            process.stderr.write(vRes.stdout || '');
            process.stderr.write(vRes.stderr || '');
            process.exitCode = vRes.status || 1;
            return;
        }
        const aRes = spawnSync(pnpmBin, ['test:asar'], { encoding: 'utf8' });
        if (aRes.status !== 0) {
            process.stderr.write(aRes.stdout || '');
            process.stderr.write(aRes.stderr || '');
            process.exitCode = aRes.status || 1;
            return;
        }
        vitestOut = `${vRes.stdout || ''}\n${vRes.stderr || ''}`;
        asarOut = `${aRes.stdout || ''}\n${aRes.stderr || ''}`;
    }

    const summary = formatTestSummary({
        vitestTests: parseVitestCount(vitestOut),
        asarChecks: parseAsarCount(asarOut)
    });
    console.log(summary);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    runCli();
}
