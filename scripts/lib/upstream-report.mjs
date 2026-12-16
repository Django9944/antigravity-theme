// @ts-check

/** Wraps text in a Markdown code span that the text cannot close; mentions and formatting inside it stay inert. */
export function markdownCode(value) {
  const text = String(value ?? '').replace(/[\r\n]+/g, ' ');
  const longestRun = Math.max(0, ...(text.match(/`+/g) || []).map((run) => run.length));
  const fence = '`'.repeat(longestRun + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || longestRun > 0 ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** Renders the tracking issue body. Every value that comes from upstream goes through markdownCode. */
export function renderTrackingIssueBody(result, prUrl = '') {
  const v = result.asarVerification || {};
  const doc = v.doctor || {};
  const ok = Boolean(v.compatible);
  const badge = ok
    ? '✅ COMPATIBLE (真实 app.asar 注入 & 字节级剥离校验通过)'
    : '❌ INCOMPATIBLE (注入锚点或结构变更，需适配 manifest.json)';
  const lines = [
    `<!-- antigravity-build:${result.buildId} -->`,
    '云端巡检已从 Google Antigravity 官方自动更新通道拉取最新版本，核对 `size` 与 `sha512` 后完成真实 `app.asar` 注入回归测试（仅 macOS arm64 包）：',
    '',
    '| 项目 | 状态 |',
    '| :--- | :--- |',
    `| **官方最新版本** | ${markdownCode(result.latestHostVersion)} (build: ${markdownCode(result.buildId)}) |`,
    `| **仓库已登记版本** | ${markdownCode(result.verifiedHostVersion)} (主题版本: ${markdownCode(result.themeVersion)}) |`,
    `| **版本比较** | ${markdownCode(result.hostVersionStatus)} |`,
    `| **真实 ASAR 兼容性** | ${badge} |`,
    `| **命中注入锚点** | ${markdownCode(doc.matchedAnchor || '<NONE>')} |`,
    `| **ASAR SHA256 (前16位)** | ${markdownCode(`${doc.asarSha256 || 'N/A'}...`)} (${Number(doc.asarSize) || 0} bytes) |`,
  ];
  for (const [key, label] of [
    ['mac_arm64', 'macOS arm64 官方包'],
    ['mac_x64', 'macOS x64 官方包'],
    ['win_x64', 'Windows x64 官方包'],
  ]) {
    lines.push(`| **${label}** | ${markdownCode(result.platforms?.[key]?.url || 'N/A')} |`);
  }
  if (prUrl) lines.push(`| **自动同步 PR** | ${markdownCode(prUrl)} |`);
  const hints = Array.isArray(v.candidateHints) ? v.candidateHints.map((line) => String(line)) : [];
  if (hints.length) {
    const body = hints.join('\n');
    const longestRun = Math.max(2, ...(body.match(/`+/g) || []).map((run) => run.length));
    const fence = '`'.repeat(longestRun + 1);
    lines.push('', '### 候选锚点代码片段 (`dist/utils.js`)', `${fence}text`, body, fence);
  }
  return `${lines.join('\n')}\n`;
}
