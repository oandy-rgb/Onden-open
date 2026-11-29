export type PinnedAsvs = {
  version: string;
  source: { file: string; url: string; sha256: string };
  text: { base: string; chapters: Record<string, string> };
  requirementsSha256: string;
  requirements: [string, number][];
};
export type AsvsEntry = { id: string; level: number; status: string; tests?: string[]; reason?: string; issue?: number; note?: string; how?: string; lastChecked?: string };
export type AsvsMap = { version: string; requirements: AsvsEntry[] };
export type TestRef = { id: string; file: string; title: string };
export const MANUAL_MAX_DAYS: number;
export function requirementsDigest(requirements: [string, number][]): string;
export function pinRelease(releaseText: string, options: { version: string; tag: string; file: string; url: string }): PinnedAsvs;
export function checkAsvsMap(pinned: PinnedAsvs, map: AsvsMap, today: string): string[];
export function testRefs(map: AsvsMap): TestRef[];
export function checkTestRefs(refs: TestRef[], view: { exists: (file: string) => boolean; titles: (file: string) => { title: string; skipped: boolean; fails: boolean }[]; unreached: Set<string> }): string[];
export function checkPinnedRelease(pinned: PinnedAsvs, expected: { version: string; sourceSha256: string; requirementsSha256: string; rows: number; mapRows: number }): string[];
