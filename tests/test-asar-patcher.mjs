#!/usr/bin/env node
import { runParallelAsarSuite } from '../scripts/run-asar-tests.mjs';

await runParallelAsarSuite({ includeExtras: false });
