import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { sanitizeDomOutline } = require('../core/asar-patcher.js');

export { sanitizeDomOutline };

export function runDumpDomOutline(argv = process.argv.slice(2)) {
    if (argv.includes('--help') || argv.includes('-h')) {
        console.log('Usage: node scripts/dump-dom-outline.mjs [--input <html-file>] [--output <outline-file>]');
        return 0;
    }
    let inputFile = null;
    let outputFile = null;
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--input' && argv[i + 1]) {
            inputFile = argv[++i];
        } else if (argv[i] === '--output' && argv[i + 1]) {
            outputFile = argv[++i];
        }
    }
    const rawHtml = inputFile ? readFileSync(inputFile, 'utf8') : readFileSync(0, 'utf8');
    const outline = sanitizeDomOutline(rawHtml);
    if (outputFile) {
        writeFileSync(outputFile, outline, 'utf8');
    } else {
        process.stdout.write(outline);
    }
    return 0;
}

if (import.meta.main) {
    process.exitCode = runDumpDomOutline(process.argv.slice(2));
}
