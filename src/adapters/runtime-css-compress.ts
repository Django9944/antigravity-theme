/**
 * Tokenizes quoted strings and strips CSS comments / non-semantic whitespace when embedding styles into JS.
 * Preserves spaces inside quoted attribute values and math `+`/`-` operators.
 */
export function compactEmbeddedCss(css: string): string {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const strings: string[] = [];
  const tokenized = withoutComments.replace(/(["'])(?:\\.|(?!\1).)*\1/g, (m) => {
    const token = `__AG_STR_${strings.length}__`;
    strings.push(m);
    return token;
  });
  const compacted = tokenized
    .replace(/\s+/g, ' ')
    .replace(/\s*([{};,])\s*/g, '$1')
    .replace(/:\s+/g, ':')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s*!important\b/gi, '!important')
    .replace(/;}/g, '}')
    .trim();
  return compacted.replace(/__AG_STR_(\d+)__/g, (_, idx) => strings[Number(idx)] ?? '');
}

const CSS_DICT_SENTINEL = '§';

const EMBEDDED_CSS_TOKENS: readonly string[] = [
  '[data-has-browser-hole="true"]',
  '[data-testid="voice-live-pill"]',
  'var(--ag-popover-backdrop)',
  '[data-testid="media-modal"]',
  'var(--ag-surface-popover)',
  'rgba(var(--ag-accent-rgb),',
  '-webkit-backdrop-filter:',
  'var(--ag-popover-border)',
  '[data-base-ui-portal]',
  'transparent!important',
  'background-color:',
  'rgba(255,255,255,',
  'backdrop-filter:',
  '[data-testid="',
  'border-radius:',
  'border-color:',
  'var(--ag-fg)',
  'box-shadow:',
  'rgba(0,0,0,',
  '!important',
  '[class*="',
  'var(--ag-',
].sort((a, b) => b.length - a.length);

/** Compresses compacted base & dark CSS pair via a collision-checked dictionary sentinel (`§<base36>§`). */
export function compressEmbeddedCssPair(
  baseCss: string,
  darkCss: string,
): { dict: readonly string[]; baseEncoded: string; darkEncoded: string } {
  if (baseCss.includes(CSS_DICT_SENTINEL) || darkCss.includes(CSS_DICT_SENTINEL)) {
    throw new Error(`Embedded CSS already contains dictionary sentinel "${CSS_DICT_SENTINEL}"`);
  }
  const dict: string[] = [];
  let baseEncoded = baseCss;
  let darkEncoded = darkCss;
  for (const token of EMBEDDED_CSS_TOKENS) {
    const baseCount = baseEncoded.split(token).length - 1;
    const darkCount = darkEncoded.split(token).length - 1;
    const occurrences = baseCount + darkCount;
    if (occurrences === 0) continue;
    const refLen = 2 + dict.length.toString(36).length;
    const netSavings = occurrences * (token.length - refLen) - (token.length + 3);
    if (netSavings <= 0) continue;
    const placeholder = `${CSS_DICT_SENTINEL}${dict.length.toString(36)}${CSS_DICT_SENTINEL}`;
    dict.push(token);
    baseEncoded = baseEncoded.split(token).join(placeholder);
    darkEncoded = darkEncoded.split(token).join(placeholder);
  }
  return { dict, baseEncoded, darkEncoded };
}

/** Strips internal comments and leading indentation from assembled engine template while preserving its license header. */
export function compactTemplateJs(js: string): string {
  const lines = js.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]?.trimStart();
    if (!trimmed) continue;
    if (i >= 3 && trimmed.startsWith('//')) continue;
    out.push(trimmed);
  }
  return `${out.join('\n')}\n`;
}

/** Encodes a string as a JS template literal without escaping double quotes. */
export function encodeJsTemplateLiteral(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${').replace(/\r/g, '\\r');
  return `\`${escaped}\``;
}
