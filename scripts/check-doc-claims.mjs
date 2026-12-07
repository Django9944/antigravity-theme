import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HISTORY_START = '<!-- RELEASE_HISTORY:START -->';
const HISTORY_END = '<!-- RELEASE_HISTORY:END -->';
const EXPECTED_CONTEXT_KEYWORDS = ['封印校验', 'seal verification', 'CodeResources', '_CodeSignature', 'seal'];
const REQUIRED_DISALLOWED_TERMS = ['零重签', '无损', 'zero-resign', 'no resign', 'signature intact', '签名仍然有效'];
const TCC_PERSIST_RE =
  /(?:without breaking|stay intact|stays intact|remain intact|remains intact|persist|preserv(?:e|ing)|保留|完整保留|不受影响)/i;
const NAV_INDEX_ROW_RE = /^\|[^|\n]*\[[^\]]+\]\([^)]+\)[^|\n]*\|$/;
const TOC_ITEM_RE = /^\s*(?:[-*]|\d+\.)\s+\[[^\]]+\]\(#[^)]+\)\s*$/;

/**
 * Strip the synchronized release-history block from README files before claim linting.
 * @param {string} content
 * @returns {string}
 */
function stripReleaseHistory(content) {
  const start = content.indexOf(HISTORY_START);
  const end = content.indexOf(HISTORY_END);
  if (start !== -1 && end !== -1 && end >= start) {
    return `${content.slice(0, start)}\n${content.slice(end + HISTORY_END.length)}`;
  }
  return content;
}

/**
 * Remove exempt TOC lines and navigation index table rows, then split into paragraphs.
 * @param {string} content
 * @returns {string[]}
 */
function extractCheckableParagraphs(content) {
  const filteredLines = stripReleaseHistory(content)
    .split(/\r?\n/)
    .filter((line) => !TOC_ITEM_RE.test(line) && !NAV_INDEX_ROW_RE.test(line.trim()));
  return filteredLines
    .join('\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * Case-insensitive substring check suitable for both ASCII and CJK phrases.
 * @param {string} haystack
 * @param {string} needle
 * @returns {boolean}
 */
function containsTerm(haystack, needle) {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

/**
 * Validate governance documentation claims, disallowed terms, TCC qualifiers, and 1.0 readiness gates.
 * @param {string} [rootDir]
 * @returns {{ ok: boolean; errors: string[] }}
 */
export function checkDocClaims(rootDir = resolve(fileURLToPath(import.meta.url), '../..')) {
  /** @type {string[]} */
  const errors = [];

  const readUtf8 = (relPath) => {
    const absPath = resolve(rootDir, relPath);
    if (!existsSync(absPath)) {
      errors.push(`Missing required file: ${relPath}`);
      return '';
    }
    return readFileSync(absPath, 'utf8');
  };

  // 1. Validate docs/disallowed-terms.json
  const termsRaw = readUtf8('docs/disallowed-terms.json');
  /** @type {{ requiredContext?: string[]; terms?: Array<{ term?: string; requiredContext?: string[] }> }} */
  let termsConfig = {};
  if (termsRaw) {
    try {
      termsConfig = JSON.parse(termsRaw);
    } catch (err) {
      errors.push(`Invalid JSON in docs/disallowed-terms.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const rootContext = Array.isArray(termsConfig.requiredContext) ? termsConfig.requiredContext : [];
  for (const kw of EXPECTED_CONTEXT_KEYWORDS) {
    if (!rootContext.includes(kw)) {
      errors.push(`docs/disallowed-terms.json missing requiredContext keyword: ${kw}`);
    }
  }

  const configuredTerms = Array.isArray(termsConfig.terms) ? termsConfig.terms : [];
  for (const reqTerm of REQUIRED_DISALLOWED_TERMS) {
    if (!configuredTerms.some((entry) => entry && entry.term === reqTerm)) {
      errors.push(`docs/disallowed-terms.json missing disallowed term entry: ${reqTerm}`);
    }
  }
  for (const entry of configuredTerms) {
    if (!entry || typeof entry.term !== 'string' || !Array.isArray(entry.requiredContext)) {
      errors.push('docs/disallowed-terms.json contains malformed term entry');
      continue;
    }
    for (const kw of EXPECTED_CONTEXT_KEYWORDS) {
      if (!entry.requiredContext.includes(kw)) {
        errors.push(`docs/disallowed-terms.json entry "${entry.term}" missing requiredContext keyword: ${kw}`);
      }
    }
  }

  // 2. Check target docs for disallowed terms without requiredContext & unqualified TCC claims
  for (const relPath of ['README.md', 'README.zh-CN.md', 'SECURITY.md', 'VISION.md']) {
    const body = readUtf8(relPath);
    if (!body) continue;
    const paragraphs = extractCheckableParagraphs(body);
    for (const para of paragraphs) {
      for (const entry of configuredTerms) {
        if (!entry?.term || !Array.isArray(entry.requiredContext)) continue;
        if (containsTerm(para, entry.term)) {
          const hasContext = entry.requiredContext.some((kw) => containsTerm(para, kw));
          if (!hasContext) {
            errors.push(
              `${relPath}: disallowed term "${entry.term}" lacks requiredContext in paragraph: ${para.slice(0, 100)}`,
            );
          }
        }
      }
      if (/\bTCC\b/.test(para) && TCC_PERSIST_RE.test(para) && !containsTerm(para, 'designated requirement')) {
        errors.push(
          `${relPath}: TCC persistence claim must mention "designated requirement" in same paragraph: ${para.slice(0, 100)}`,
        );
      }
    }
  }

  // 3. Check package.json description (AC-01.2)
  const pkgRaw = readUtf8('package.json');
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw);
      const desc = typeof pkg.description === 'string' ? pkg.description : '';
      for (const entry of configuredTerms) {
        if (entry?.term && containsTerm(desc, entry.term)) {
          const hasContext =
            Array.isArray(entry.requiredContext) && entry.requiredContext.some((kw) => containsTerm(desc, kw));
          if (!hasContext) {
            errors.push(`package.json description contains disallowed term "${entry.term}"`);
          }
        }
      }
    } catch (err) {
      errors.push(`Invalid JSON in package.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 4. Check SECURITY.md (AC-01.3, AC-02.1, TS-08, OPT-19)
  let currentHookNum = 4;
  const manifestPath = resolve(rootDir, 'manifest.json');
  if (existsSync(manifestPath)) {
    try {
      const manifestJson = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const hookMatch =
        typeof manifestJson.hookVersion === 'string' ? /^v(\d+)$/i.exec(manifestJson.hookVersion) : null;
      if (hookMatch?.[1]) {
        currentHookNum = Number(hookMatch[1]);
      }
    } catch (err) {
      errors.push(`Invalid JSON in manifest.json: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const findStaleHooks = (text) => {
    const matches = [];
    for (const m of text.matchAll(/\bHook v(\d+)\b/gi)) {
      if (Number(m[1]) < currentHookNum) {
        matches.push(m[0]);
      }
    }
    return [...new Set(matches)];
  };

  const security = readUtf8('SECURITY.md');
  if (security) {
    if (!/^## Code signature impact\s*$/m.test(security)) {
      errors.push('SECURITY.md must include standalone H2 "## Code signature impact"');
    } else {
      if (!security.includes('codesign --verify')) {
        errors.push('SECURITY.md "## Code signature impact" must include codesign --verify command');
      }
      if (!security.includes('sealed resource is missing or invalid')) {
        errors.push(
          'SECURITY.md "## Code signature impact" must include expected "sealed resource is missing or invalid" output',
        );
      }
    }
    if (!/^## Trust boundary\s*$/m.test(security)) {
      errors.push('SECURITY.md must include standalone H2 "## Trust boundary"');
    } else {
      for (const expected of ['$USER_DATA_DIR/custom-theme', '$ENGINE_DIR', '0700', 'App Management']) {
        if (!security.includes(expected)) {
          errors.push(`SECURITY.md "## Trust boundary" must mention "${expected}"`);
        }
      }
    }
    const staleSeries = /\b0\.[23]\.x\b/.exec(security);
    if (staleSeries) {
      errors.push(`SECURITY.md still contains stale "${staleSeries[0]}" version reference`);
    }
    for (const staleHook of findStaleHooks(security)) {
      errors.push(`SECURITY.md still contains stale "${staleHook}" reference`);
    }
  }

  // 5. Check README.md & README.zh-CN.md affected scenarios (AC-01.4), Known-Good Version Matrix (AC-10.3), & stale Hook refs (OPT-19)
  const readmeEn = readUtf8('README.md');
  if (readmeEn) {
    for (const needle of [
      'MDM',
      'EDR',
      'notarization',
      '### Known-Good Version Matrix',
      '| Host Version | Theme Version | Minimum Direct-Upgrade Version | Verified Date | Source |',
    ]) {
      if (!readmeEn.includes(needle)) {
        errors.push(`README.md missing required section/phrase: ${needle}`);
      }
    }
    for (const staleHook of findStaleHooks(stripReleaseHistory(readmeEn))) {
      errors.push(`README.md still contains stale "${staleHook}" reference outside release history`);
    }
  }
  const readmeZh = readUtf8('README.zh-CN.md');
  if (readmeZh) {
    for (const needle of [
      'MDM',
      '安全软件',
      '公证',
      '### 已知可用版本矩阵',
      '| 宿主版本 | 主题版本 | 最低可直升版本 | 验证日期 | 来源 |',
    ]) {
      if (!readmeZh.includes(needle)) {
        errors.push(`README.zh-CN.md missing required section/phrase: ${needle}`);
      }
    }
    for (const staleHook of findStaleHooks(stripReleaseHistory(readmeZh))) {
      errors.push(`README.zh-CN.md still contains stale "${staleHook}" reference outside release history`);
    }
  }

  // 6. Check .github/ISSUE_TEMPLATE/visual-bug.yml (AC-10.1, AC-10.2)
  const issueTemplate = readUtf8('.github/ISSUE_TEMPLATE/visual-bug.yml');
  if (issueTemplate) {
    for (const needle of ['--doctor', 'id: host_version', 'id: os', 'id: theme_version', 'Mode', 'Static Missing']) {
      if (!issueTemplate.includes(needle)) {
        errors.push(`.github/ISSUE_TEMPLATE/visual-bug.yml missing required field/phrase: ${needle}`);
      }
    }
  }

  // 7. Check VISION.md v1.0.0 maturity gates (AC-10.4)
  const vision = readUtf8('VISION.md');
  if (vision) {
    if (!/^## v1\.0\.0 Maturity Gates\s*$/m.test(vision)) {
      errors.push('VISION.md missing "## v1.0.0 Maturity Gates"');
    }
    for (const pattern of [
      /two .*host major versions/i,
      /stable public apis/i,
      /second .*maintainer/i,
      /zero open p0/i,
    ]) {
      if (!pattern.test(vision)) {
        errors.push(`VISION.md v1.0.0 maturity gates missing criterion matching ${pattern}`);
      }
    }
  }

  // 8. Check MAINTAINERS.md (AC-10.5)
  const maintainers = readUtf8('MAINTAINERS.md');
  if (maintainers) {
    if (!/^## Maintainer Responsibilities\s*$/m.test(maintainers)) {
      errors.push('MAINTAINERS.md missing "## Maintainer Responsibilities"');
    }
    const handoverItems = maintainers.match(/^- \[ \] \*\*/gm) ?? [];
    if (handoverItems.length < 4) {
      errors.push(`MAINTAINERS.md handover checklist must contain at least 4 items (found ${handoverItems.length})`);
    }
  }

  return { ok: errors.length === 0, errors };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkDocClaims();
  if (!result.ok) {
    console.error(`check-doc-claims failed with ${result.errors.length} issue(s):`);
    for (const msg of result.errors) {
      console.error(`  - ${msg}`);
    }
    process.exitCode = 1;
  } else {
    console.log('check-doc-claims: all governance, code-signature, TCC, and 1.0 gate checks passed.');
  }
}
