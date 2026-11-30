/**
 * Ed25519 public keys that sign SHA256SUMS.txt for GitHub releases. `src/build.ts` copies
 * them into the root manifest.json as `releaseSigningKeys`; the updater verifies a new
 * release with the keys of the *installed* manifest, never with keys from the download.
 *
 * `publicKey` is the base64 SPKI DER encoding. The private key lives only in the
 * `production-release` environment secret RELEASE_SIGNING_KEY (plus an offline backup).
 *
 * Rotation: release N adds the new key (still signed with the old one), release N+1 signs
 * with the new key, release N+2 removes the old key.
 */
export interface ReleaseSigningKey {
  readonly id: string;
  readonly algorithm: 'ed25519';
  readonly publicKey: string;
}

export const RELEASE_SIGNING_KEYS: readonly ReleaseSigningKey[] = [
  {
    id: '2026-11',
    algorithm: 'ed25519',
    publicKey: 'MCowBQYDK2VwAyEA7GpP1ZNjErQcT1ZeEXgtIuM4YzqjnwAPZHqMnm88IS4=',
  },
];
