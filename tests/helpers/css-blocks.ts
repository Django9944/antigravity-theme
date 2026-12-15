import { expect } from 'vitest';

export function parseCssVariableBlocks(
  css: string,
  variantId: string,
): {
  baseVars: Map<string, string>;
  reducedVars: Map<string, string>;
} {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const escapedId = variantId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const reducedHeaderRe = /@media\s*\(\s*prefers-reduced-transparency\s*:\s*reduce\s*\)\s*\{/;
  const reducedIdx = stripped.search(reducedHeaderRe);
  expect(reducedIdx, 'Missing @media (prefers-reduced-transparency: reduce)').toBeGreaterThan(-1);

  const baseSection = stripped.slice(0, reducedIdx);
  const reducedSection = stripped.slice(reducedIdx);

  const baseBlockMatch = new RegExp(`\\[data-antigravity-theme="${escapedId}"\\]\\s*\\{([^}]*)\\}`).exec(baseSection);
  expect(baseBlockMatch, `Missing base selector block for ${variantId}`).not.toBeNull();
  if (!baseBlockMatch) {
    throw new Error(`Missing base selector block for ${variantId}`);
  }

  const reducedBlockMatch = new RegExp(`\\[data-antigravity-theme="${escapedId}"\\]\\s*\\{([^}]*)\\}`).exec(
    reducedSection,
  );
  expect(reducedBlockMatch, `Missing reduced-transparency selector block for ${variantId}`).not.toBeNull();
  if (!reducedBlockMatch) {
    throw new Error(`Missing reduced-transparency selector block for ${variantId}`);
  }

  const extractVars = (blockBody: string): Map<string, string> => {
    const map = new Map<string, string>();
    const declRe = /^\s*(--[a-z0-9-]+)\s*:\s*([^;\n]+?)\s*;/gm;
    for (const m of blockBody.matchAll(declRe)) {
      if (m[1] && m[2]) {
        map.set(m[1], m[2]);
      }
    }
    return map;
  };

  return {
    baseVars: extractVars(baseBlockMatch[1] ?? ''),
    reducedVars: extractVars(reducedBlockMatch[1] ?? ''),
  };
}
