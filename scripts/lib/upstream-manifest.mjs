// @ts-check

import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';

/** Hosts allowed to serve host installers, and the path every installer URL must start with. */
export const UPSTREAM_DOWNLOAD_HOSTS = Object.freeze(['storage.googleapis.com']);
export const UPSTREAM_DOWNLOAD_PATH_PREFIX = '/antigravity-public/antigravity-hub/';
export const MAX_UPDATER_YAML_BYTES = 64 * 1024;
export const MAX_HOST_PACKAGE_BYTES = 1024 * 1024 * 1024;

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const BUILD_ID_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,127}$/;

export class UpstreamError extends Error {}

function sortKeysDeep(value) {
  if (Array.isArray(value)) {
    return value.map((item) => sortKeysDeep(item));
  }
  if (value !== null && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeysDeep(value[key]);
    }
    return sorted;
  }
  return value;
}

export function syncManifestHostVersion(manifestPath, latestHostVersion) {
  const cleanVer = String(latestHostVersion || '').trim();
  if (!/^\d+\.\d+\.\d+(?:[+-][0-9A-Za-z.-]+)?$/.test(cleanVer)) {
    throw new Error(`Invalid host version for manifest sync: ${String(latestHostVersion)}`);
  }
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(raw);
  const previousVersion = typeof manifest.verifiedHostVersion === 'string' ? manifest.verifiedHostVersion : '';
  if (previousVersion === cleanVer) {
    return { updated: false, previousVersion, verifiedHostVersion: cleanVer };
  }
  manifest.verifiedHostVersion = cleanVer;
  fs.writeFileSync(manifestPath, `${JSON.stringify(sortKeysDeep(manifest), null, 2)}\n`, 'utf8');
  return { updated: true, previousVersion, verifiedHostVersion: cleanVer };
}

export function parseElectronUpdaterYaml(yamlText) {
  const text = String(yamlText || '');
  const versionMatch = text.match(/^version:\s*([^\r\n]+)/m);
  const urlMatch = text.match(/^\s*-\s*url:\s*([^\r\n]+)/m);
  const sha512Match = text.match(/^sha512:\s*([^\r\n]+)/m) || text.match(/^\s*sha512:\s*([^\r\n]+)/m);
  const sizeMatch = text.match(/^\s*size:\s*(\d+)/m);
  const pathMatch = text.match(/^path:\s*([^\r\n]+)/m);

  const url = urlMatch ? urlMatch[1].trim() : '';
  const buildIdMatch = url.match(/\/antigravity-hub\/([^/]+)\//);

  return {
    version: versionMatch ? versionMatch[1].trim() : '',
    buildId: buildIdMatch ? buildIdMatch[1].trim() : '',
    url,
    sha512: sha512Match ? sha512Match[1].trim() : '',
    size: sizeMatch ? Number(sizeMatch[1]) : 0,
    fileName: pathMatch ? pathMatch[1].trim() : url ? path.basename(url) : '',
  };
}

/** Parses a SemVer string, or returns null when it is not valid SemVer. */
export function parseSemver(value) {
  const m = SEMVER_RE.exec(String(value ?? '').trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

function comparePrerelease(a, b) {
  if (a.length === 0 || b.length === 0) return Math.sign(b.length - a.length);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    const an = /^\d+$/.test(a[i]);
    const bn = /^\d+$/.test(b[i]);
    if (an && bn) {
      const d = Number(a[i]) - Number(b[i]);
      if (d !== 0) return Math.sign(d);
    } else if (an !== bn) {
      return an ? -1 : 1;
    } else if (a[i] !== b[i]) {
      return a[i] < b[i] ? -1 : 1;
    }
  }
  return 0;
}

/** SemVer precedence: -1, 0 or 1. Throws UpstreamError on invalid input. */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa) throw new UpstreamError(`Invalid SemVer version: ${JSON.stringify(String(a))}`);
  if (!pb) throw new UpstreamError(`Invalid SemVer version: ${JSON.stringify(String(b))}`);
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  return comparePrerelease(pa.pre, pb.pre);
}

/** "new" when latest is newer than verified, "same", or "rollback" when the upstream version went backwards. */
export function classifyHostVersion(latestHostVersion, verifiedHostVersion) {
  const order = compareSemver(latestHostVersion, verifiedHostVersion);
  return order > 0 ? 'new' : order === 0 ? 'same' : 'rollback';
}

/** Throws unless `rawUrl` is an https URL on an allowlisted host (and, when given, under `pathPrefix`). */
export function assertAllowedUrl(rawUrl, allowedHosts, pathPrefix = '') {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    throw new UpstreamError(`Invalid URL: ${JSON.stringify(String(rawUrl))}`);
  }
  if (parsed.protocol !== 'https:')
    throw new UpstreamError(`Refusing non-https URL: ${parsed.protocol}//${parsed.host}`);
  if (parsed.username || parsed.password)
    throw new UpstreamError(`Refusing URL with embedded credentials: ${parsed.host}`);
  if (!allowedHosts.includes(parsed.hostname.toLowerCase())) {
    throw new UpstreamError(`Refusing URL on a host outside the allowlist: ${parsed.hostname}`);
  }
  if (
    pathPrefix &&
    (!parsed.pathname.startsWith(pathPrefix) || parsed.pathname.includes('/../') || parsed.pathname.includes('%2e'))
  ) {
    throw new UpstreamError(`Refusing URL outside ${pathPrefix}: ${parsed.pathname}`);
  }
  return parsed;
}

/** Validates one updater channel YAML and returns its normalized entry. Throws UpstreamError on anything unexpected. */
export function parseUpstreamChannel(yamlText, channel) {
  const text = String(yamlText ?? '');
  const label = `Upstream ${channel}`;
  if (!text.trim()) throw new UpstreamError(`${label}: empty updater manifest`);
  if (/^\s*</.test(text) || /<html[\s>]/i.test(text))
    throw new UpstreamError(`${label}: got an HTML page instead of updater YAML`);
  const entry = parseElectronUpdaterYaml(text);
  if (!parseSemver(entry.version))
    throw new UpstreamError(`${label}: invalid version ${JSON.stringify(entry.version)}`);
  if (!entry.url) throw new UpstreamError(`${label}: no download url`);
  assertAllowedUrl(entry.url, UPSTREAM_DOWNLOAD_HOSTS, UPSTREAM_DOWNLOAD_PATH_PREFIX);
  if (!BUILD_ID_RE.test(entry.buildId) || !entry.buildId.startsWith(`${entry.version}-`)) {
    throw new UpstreamError(
      `${label}: unexpected build id ${JSON.stringify(entry.buildId)} for version ${entry.version}`,
    );
  }
  if (!/^[A-Za-z0-9+/]{86}==$/.test(entry.sha512))
    throw new UpstreamError(`${label}: sha512 is not a base64 SHA-512 digest`);
  if (!Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > MAX_HOST_PACKAGE_BYTES) {
    throw new UpstreamError(`${label}: size ${entry.size} is outside 1..${MAX_HOST_PACKAGE_BYTES}`);
  }
  return entry;
}

function defaultRequest(url, options, onResponse) {
  return https.get(url, options, onResponse);
}

/**
 * GETs `url` and passes the 2xx response stream to `onBody(res)`. Every hop must be https on an
 * allowlisted host. `requestFn(url, options, onResponse)` is injectable for tests.
 */
function httpsGet(
  url,
  { allowedHosts, pathPrefix = '', maxRedirects = 5, timeoutMs = 30000, requestFn = defaultRequest },
  onBody,
) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = assertAllowedUrl(url, allowedHosts, pathPrefix).toString();
    } catch (err) {
      reject(err);
      return;
    }
    const req = requestFn(
      target,
      { headers: { 'User-Agent': 'Antigravity-Theme-HostWatcher', 'x-app-version': '2.0.0' }, timeout: timeoutMs },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          if (maxRedirects <= 0) return reject(new UpstreamError(`Too many redirects: ${target}`));
          const next = new URL(res.headers.location, target).toString();
          return resolve(
            httpsGet(next, { allowedHosts, pathPrefix, maxRedirects: maxRedirects - 1, timeoutMs, requestFn }, onBody),
          );
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new UpstreamError(`HTTP ${res.statusCode}: ${target}`));
        }
        onBody(res, req).then(resolve, reject);
      },
    );
    req.on('timeout', () => req.destroy(new UpstreamError(`Request timed out after ${timeoutMs} ms: ${target}`)));
    req.on('error', reject);
  });
}

/**
 * Buffers a response of at most `maxBytes`.
 * @param {string} url
 * @param {{ maxBytes: number, allowedHosts: readonly string[], pathPrefix?: string, maxRedirects?: number, timeoutMs?: number, requestFn?: (url: string, options: import('node:https').RequestOptions, onResponse: (res: import('node:http').IncomingMessage) => void) => import('node:http').ClientRequest }} options
 */
export function fetchBuffer(url, { maxBytes, ...options }) {
  return httpsGet(
    url,
    options,
    (res, req) =>
      new Promise((resolve, reject) => {
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
          req.destroy();
          reject(new UpstreamError(`Response declares ${declared} bytes, over the ${maxBytes}-byte limit: ${url}`));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy();
            reject(new UpstreamError(`Response exceeds the ${maxBytes}-byte limit: ${url}`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      }),
  );
}

/**
 * Streams `url` into `destPath`, stopping as soon as more than `expected.size` bytes arrive, then
 * checks the exact size and the base64 SHA-512. Deletes `destPath` on any failure.
 */
export async function downloadVerified(url, destPath, expected, options = {}) {
  const hash = crypto.createHash('sha512');
  let total = 0;
  try {
    await httpsGet(
      url,
      {
        allowedHosts: UPSTREAM_DOWNLOAD_HOSTS,
        pathPrefix: UPSTREAM_DOWNLOAD_PATH_PREFIX,
        timeoutMs: 600000,
        ...options,
      },
      (res, req) =>
        new Promise((resolve, reject) => {
          const out = fs.createWriteStream(destPath, { flags: 'wx', mode: 0o600 });
          const fail = (err) => {
            req.destroy();
            out.destroy();
            reject(err);
          };
          out.on('error', fail);
          res.on('error', fail);
          res.on('data', (chunk) => {
            total += chunk.length;
            if (total > expected.size) {
              fail(new UpstreamError(`Download exceeds the declared size of ${expected.size} bytes`));
              return;
            }
            hash.update(chunk);
            if (!out.write(chunk)) {
              res.pause();
              out.once('drain', () => res.resume());
            }
          });
          res.on('end', () => out.end(resolve));
        }),
    );
    if (total !== expected.size) throw new UpstreamError(`Downloaded ${total} bytes, expected ${expected.size}`);
    const digest = hash.digest('base64');
    if (digest !== expected.sha512) throw new UpstreamError('Downloaded file does not match the declared sha512');
  } catch (err) {
    fs.rmSync(destPath, { force: true });
    throw err;
  }
}
