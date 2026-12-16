// @ts-check

/**
 * Splits a selector list on top-level commas, respecting (...) and [...].
 * @param {string} selectorText
 * @returns {string[]}
 */
export function splitSelectorList(selectorText) {
  const out = [];
  let parenDepth = 0;
  let bracketDepth = 0;
  let quoteChar = '';
  let current = '';

  for (let i = 0; i < selectorText.length; i++) {
    const ch = selectorText[i];
    if (quoteChar) {
      current += ch;
      if (ch === '\\' && i + 1 < selectorText.length) {
        current += selectorText[++i];
      } else if (ch === quoteChar) {
        quoteChar = '';
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quoteChar = ch;
      current += ch;
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '[') bracketDepth++;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);

    if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      const trimmed = current.trim();
      if (trimmed) out.push(trimmed);
      current = '';
    } else {
      current += ch;
    }
  }
  const last = current.trim();
  if (last) out.push(last);
  return out;
}

/**
 * Normalizes a CSS selector for static DOM query matching by stripping
 * pseudo-elements and dynamic interactive pseudo-classes while keeping
 * structural selectors intact.
 * @param {string} selector
 * @returns {string}
 */
export function normalizeSelectorForQuery(selector) {
  let cleaned = selector
    .replace(
      /::(?:before|after|selection|placeholder|backdrop|file-selector-button|marker|-webkit-scrollbar[a-z-]*)/gi,
      '',
    )
    .replace(
      /:(?:hover|focus-visible|focus-within|focus|active|visited|target|placeholder-shown|horizontal|vertical)\b/gi,
      '',
    )
    .replace(/,(\s*,)+/g, ',')
    .replace(/\(\s*,+\s*/g, '(')
    .replace(/\s*,+\s*\)/g, ')')
    .replace(/:(?:is|where)\(\s*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  // Handle orphaned combinators after pseudo stripping (unlikely but safe)
  cleaned = cleaned.replace(/^[>+~]\s*|\s*[>+~]$/g, '').trim();
  return cleaned;
}

/**
 * Determines whether a selector targets host UI rather than global root/self chrome.
 * @param {string} selector
 * @returns {boolean}
 */
export function isHostTargetedSelector(selector) {
  const trimmed = selector.trim();
  if (!trimmed) return false;
  if (
    /^(?::root|html|body|\*)(?:[.:[\s>+~].*)?$/i.test(trimmed) &&
    !/[.#[]/.test(trimmed.replace(/^html\.dark/i, ''))
  ) {
    return false;
  }
  if (/^#ag-theme-|^\.ag-theme-/i.test(trimmed)) return false;
  return true;
}

/**
 * Extracts CSS rule entries recursively, handling @media/@supports nesting.
 * @param {string} cssText
 * @param {string} fileName
 * @param {Array<{ file: string, selector: string, querySelector: string, paintsOpaqueSurface: boolean, isHostTargeted: boolean }>} out
 */
export function walkCssBlocks(cssText, fileName, out) {
  let i = 0;
  const len = cssText.length;
  while (i < len) {
    while (i < len && /\s/.test(cssText[i])) i++;
    if (i >= len) break;

    let headerEnd = i;
    let quoteChar = '';
    let bracketDepth = 0;
    let parenDepth = 0;
    while (headerEnd < len) {
      const ch = cssText[headerEnd];
      if (quoteChar) {
        if (ch === '\\') headerEnd++;
        else if (ch === quoteChar) quoteChar = '';
        headerEnd++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quoteChar = ch;
      } else if (ch === '[') {
        bracketDepth++;
      } else if (ch === ']') {
        bracketDepth = Math.max(0, bracketDepth - 1);
      } else if (ch === '(') {
        parenDepth++;
      } else if (ch === ')') {
        parenDepth = Math.max(0, parenDepth - 1);
      } else if (bracketDepth === 0 && parenDepth === 0) {
        if (ch === '{' || ch === ';') break;
      }
      headerEnd++;
    }

    if (headerEnd >= len) break;
    const header = cssText.slice(i, headerEnd).trim();
    if (cssText[headerEnd] === ';') {
      i = headerEnd + 1;
      continue;
    }

    // Find matching closing brace for '{'
    let depth = 1;
    const bodyStart = headerEnd + 1;
    let pos = bodyStart;
    quoteChar = '';
    while (pos < len && depth > 0) {
      const ch = cssText[pos];
      if (quoteChar) {
        if (ch === '\\') pos++;
        else if (ch === quoteChar) quoteChar = '';
        pos++;
        continue;
      }
      if (ch === '"' || ch === "'") quoteChar = ch;
      else if (ch === '{') depth++;
      else if (ch === '}') depth--;
      pos++;
    }
    const body = cssText.slice(bodyStart, Math.max(bodyStart, pos - 1));
    i = pos;

    if (!header) continue;
    if (header.startsWith('@')) {
      if (/^@(?:media|supports|layer)\b/i.test(header)) {
        walkCssBlocks(body, fileName, out);
      }
      continue;
    }

    const paintsOpaqueSurface =
      /background(?:-color)?\s*:\s*var\(--ag-surface-(?:popover|popover-opaque|modal)\)/i.test(body);
    const selectors = splitSelectorList(header);
    for (const selector of selectors) {
      out.push({
        file: fileName,
        selector,
        querySelector: normalizeSelectorForQuery(selector),
        paintsOpaqueSurface,
        isHostTargeted: isHostTargetedSelector(selector),
      });
    }
  }
}

/**
 * Extracts flattened rule entries from a CSS stylesheet string.
 * @param {string} css
 * @param {string} fileName
 */
export function extractCssRules(css, fileName) {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  walkCssBlocks(stripped, fileName, out);
  return out;
}
