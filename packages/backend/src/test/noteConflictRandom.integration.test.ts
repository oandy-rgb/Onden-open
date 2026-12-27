// Random histories of notes changed on two or three devices, then settled by random choices (services/noteConflicts.ts). Held for EVERY choice:
//   1. no paragraph stands more often in the result (or in a version offered) than in the version holding it most;
//   2. every word on screen that the result does not have is listed with that choice (`keep_drops`, `drops`, `both_drops`);
//   3. cutting the result into paragraphs again finds the ones it was made of: none is two of them run together for want of the blank line between;
//   and keeping changes nothing, using gives what was shown, every text is in history, no placeholder is written and the devices end alike.
// What else it notices (an old word coming back under "both", a word only history still has) is logged, not failed: see the report line of each run.
// RSEEDS=1,2 RDEV=2|3 RNOTES=n RLOG=file run other histories than the fixed ones. SAFETY: databases made from the migrated template.
import { afterEach, describe, expect, it } from "vitest";
import { appendFileSync } from "node:fs";
import type { NoteConflictView } from "@onden/contract";
import { q } from "../db.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { exchange, manyPeers, type Peer, settleOver, everyPair } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
registerShippedModules();
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });
const mul = (a: number) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const LOG = process.env.RLOG;
const log = (o: unknown) => { if (LOG) appendFileSync(LOG, JSON.stringify(o) + "\n"); };
const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
/** The findings that break a rule above. */
const BROKEN = new Set(["VIEW-LOST", "PLAIN-LOST", "OVER", "UNSAID", "KEEP-CHANGED", "USE-NOT-AS-SHOWN", "NOT-IN-HISTORY", "AFTER-SHAPE", "DIVERGED", "CANNOT", "GLUED"]);
/** Paragraphs of `text` standing more often than in the one of `versions` holding it most (once where none holds it). */
const over = (text: string, versions: readonly string[]) => {
  const count = (t: string) => paras(t).reduce((all, p) => all.set(p, (all.get(p) ?? 0) + 1), new Map<string, number>());
  const held = versions.map(count);
  return [...count(text)].filter(([p, n]) => n > Math.max(1, ...held.map((h) => h.get(p) ?? 0))).map(([p]) => p);
};
/** Paragraphs of `text` that no one of `versions` holds but that are two paragraphs they hold, one directly under the other. */
const glued = (text: string, versions: readonly string[]) => {
  const held = new Set(versions.flatMap(paras));
  return paras(text).filter((p) => !held.has(p) && p.split("\n").some((_, i, lines) => i > 0 && held.has(lines.slice(0, i).join("\n")) && held.has(lines.slice(i).join("\n"))));
};
/** The texts of the versions of the note held here, as written. */
const heads = (p: Peer, id: string) => on(p, async () => (await q<{ t: string }>(
  `SELECT value AS t FROM sync_stamp_heads WHERE row_key = $1 AND table_name = 'content_nodes' AND field = 'body' AND value IS NOT NULL
   UNION ALL SELECT markdown FROM content_nodes WHERE id::text = $1`, [id])).rows.map((r) => r.t));
const TOK = /\bw[A-Z]\d+x\b/g;
const toks = (t: string) => new Set(t.match(TOK) ?? []);
const EM = ["😀", "😁", "😂", "👩‍👩‍👧", "👍🏽", "🇹🇼"];
type Para = string;
function start(r: () => number): string {
  const kinds: Para[] = [
    "第一段文字 alpha beta。", "Second paragraph with words.", "```js\nlet total = 0;\n\nprint(total);\n```", "| 名稱 | 值 |\n| --- | --- |\n| 甲 | 1 |\n| 乙 | 2 |",
    "- 蘋果\n- 香蕉\n- 橘子", "[圖 一](https://example.com/one.png)", "心情 😀 很好 👩‍👩‍👧 end", "```\nrun(1);\n```", "1. one\n2. two", "$$\na = b\n\nc = d\n$$", "最後一段。",
  ];
  const n = 5 + Math.floor(r() * 5);
  const pool = kinds.slice();
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(pool.splice(Math.floor(r() * pool.length), 1)[0]!);
  return "# 計畫\n\n" + out.join(r() < 0.2 ? "\n\n\n" : "\n\n") + "\n";
}
/** split at blank lines outside fences */
function paras(t: string): string[] {
  const out: string[] = []; let cur: string[] = []; let f: string | null = null;
  for (const l of t.split("\n")) {
    const m = /^(```|\$\$)/.exec(l);
    if (m) { if (f === null) f = m[1]!; else if (f === m[1]) f = null; }
    if (f === null && !m && l.trim() === "") { if (cur.length) out.push(cur.join("\n")); cur = []; } else cur.push(l);
  }
  if (cur.length) out.push(cur.join("\n"));
  return out;
}
function edit(text: string, w: string, r: () => number): { text: string; what: string } {
  const p = paras(text); if (p.length === 0) return { text: `${w}\n`, what: "fill" };
  const i = Math.floor(r() * p.length); const s = p[i]!; const roll = r();
  let what: string;
  if (roll < 0.1 && p.length > 3) { p.splice(i, 1); const j = Math.min(i, p.length - 1); p.splice(j + 1, 0, `${w} 換掉`); what = `delete+add@${i}`; }
  else if (roll < 0.17 && p.length > 3) { p.splice(i, 1); what = `delete@${i}`; }
  else if (roll < 0.32) { p.splice(i + 1, 0, r() < 0.3 ? "```\n" + w + "\n\nnew();\n```" : r() < 0.3 ? `[${w}](https://example.com/${w}.png)` : `${w} 新的一段`); what = `insert@${i + 1}`; }
  else if (s.startsWith("```") || s.startsWith("$$")) { const l = s.split("\n"); const k = 1 + Math.floor(r() * (l.length - 2)); if (r() < 0.6) l[k] = `${w}();`; else l.splice(k, 0, `${w}();`); p[i] = l.join("\n"); what = `code@${i}`; }
  else if (s.startsWith("|")) { const l = s.split("\n"); if (r() < 0.5) l.push(`| ${w} | 9 |`); else { const k = l.length - 1; l[k] = `| ${w} | 5 |`; } p[i] = l.join("\n"); what = `table@${i}`; }
  else if (/^(- |\d+\. )/.test(s)) { const l = s.split("\n"); const k = Math.floor(r() * l.length); const b = s.startsWith("-") ? "- " : `${k + 1}. `; if (r() < 0.5) l[k] = `${b}${w} 項`; else l.splice(k + 1, 0, `${b}${w}`); p[i] = l.join("\n"); what = `list@${i}`; }
  else if (s.startsWith("!")) { p[i] = `[${w}](https://example.com/${w}.png)`; what = `image@${i}`; }
  else if (/\p{Extended_Pictographic}/u.test(s)) { p[i] = s.replace(/(😀|😁|😂|👩‍👩‍👧|👍🏽)/u, EM[Math.floor(r() * EM.length)]!) + ` ${w}`; what = `emoji@${i}`; }
  else if (r() < 0.5) { p[i] = `${w} 改寫`; what = `rewrite@${i}`; }
  else { p[i] = r() < 0.5 ? `${w} ${s}` : `${s} ${w}`; what = `touch@${i}`; }
  return { text: p.join("\n\n") + "\n", what };
}
const on = <T>(p: Peer, fn: () => Promise<T>) => onNode(p.node, fn);
const call = (p: Peer, m: string, path: string, b?: unknown) => on(p, () => p.call(m, path, b));
const loaded = async (p: Peer, id: string) => (await call(p, "GET", `/api/nodes/${id}`)) as { markdown: string; body_version?: string };
const said = (p: Peer, id: string) => on(p, async () => toks(JSON.stringify((await q(`SELECT payload FROM domain_events WHERE target_id = $1 AND event_type = 'BODY_CONFLICT'`, [id])).rows)));
const history = (p: Peer, id: string) => on(p, async () => toks((await q<{ c: string }>(`SELECT b.content AS c FROM note_versions v JOIN blobs b ON b.hash = v.content_hash WHERE v.note_id = $1 AND v.unit = 'body'`, [id])).rows.map((x) => x.c).join("\n")));
const badShape = (t: string): string[] => {
  const out: string[] = [];
  if (/undefined|[\ue000-\uf8ff]/.test(t)) out.push("undefined/pua");
  if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(t)) out.push("lone surrogate");
  if ((t.match(/^```/gm) ?? []).length % 2) out.push("open fence");
  if ((t.match(/^\$\$/gm) ?? []).length % 2) out.push("open math");
  return out;
};
const dups = (t: string) => { const c = new Map<string, number>(); for (const p of paras(t)) c.set(p, (c.get(p) ?? 0) + 1); return [...c].filter(([, n]) => n > 1).map(([p]) => p); };

/** [devices, seed, notes]; 70020005 and 70020007 doubled a paragraph before rule 1 was held, 91226023 glued two (blank lines two apart). */
const RUNS: ReadonlyArray<readonly [number, number, number]> = process.env.RSEEDS
  ? process.env.RSEEDS.split(",").map((s) => [Number(process.env.RDEV ?? 2), Number(s), Number(process.env.RNOTES ?? 3)] as const)
  : [[2, 70010001, 3], [3, 70020005, 3], [3, 70020007, 3], [3, 91226023, 5]];
describe.skipIf(!isTestDb)("random histories of two versions", () => {
  for (const [DEV, seed, NOTES] of RUNS) it(`${DEV} devices, seed ${seed}`, async () => {
    const r = mul(seed); const pick = <T>(a: readonly T[]) => a[Math.floor(r() * a.length)]!;
    const peers = await manyPeers(open, DEV); let n = 0; let found = 0; const count = { conflicts: 0, use: 0, both: 0, keep: 0 };
    type S = { id: string; base: string; know: Set<string>[]; gone: Set<string>[]; trace: string[]; open: Array<{ d: number; text: string }> };
    const notes: S[] = [];
    for (let k = 0; k < NOTES; k++) {
      const d = Math.floor(r() * DEV), base = start(r), p = peers[d]!;
      const made = (await call(p, "POST", "/api/nodes", { title: `N${k}`, markdown: base, space_id: p.space })) as { id: string };
      notes.push({ id: made.id, base, know: peers.map(() => new Set()), gone: peers.map(() => new Set()), trace: [`made by ${p.name}`], open: [] });
    }
    const exchangeNotes = async (f: number, t: number) => { const report = await exchange(peers[f]!, peers[t]!); for (const s of notes) { s.know[f]!.forEach((x) => s.know[t]!.add(x)); s.gone[f]!.forEach((x) => s.gone[t]!.add(x)); s.trace.push(`${peers[f]!.name}→${peers[t]!.name}`); } return report; };
    const all = () => settleOver(everyPair(peers), { send: (x, y) => exchangeNotes(peers.indexOf(x), peers.indexOf(y)) });
    await all(); for (const s of notes) s.trace = [s.trace[0]!];
    const broken: string[] = [], noticed: Record<string, number> = {};
    const report = (s: S, kind: string, more: object) => { found++; noticed[kind] = (noticed[kind] ?? 0) + 1; if (BROKEN.has(kind)) broken.push(`${kind} note ${notes.indexOf(s)} ${JSON.stringify(more)} ${s.trace.join(", ")}`); log({ seed, dev: DEV, kind, note: notes.indexOf(s), ...more, base: s.base, trace: s.trace }); };
    const type = async (s: S, d: number, stale: boolean) => {
      const p = peers[d]!; const now = await loaded(p, s.id);
      const old = stale ? s.open.filter((o) => o.d === d).at(-1)?.text : undefined; const base = old ?? now.markdown;
      const w = `w${p.name}${++n}x`; const e = edit(base, w, r);
      if (old !== undefined && old !== now.markdown) s.trace.push("(older text)");
      s.trace.push(`${p.name} ${w} ${e.what}`);
      const gone = [...toks(base)].filter((x) => !toks(e.text).has(x));
      await call(p, "PATCH", `/api/nodes/${s.id}`, { markdown: e.text, base_markdown: base, ...(old === undefined && now.body_version && r() < 0.7 ? { based_on_version: now.body_version } : {}) });
      if (toks(e.text).has(w)) s.know[d]!.add(w); gone.forEach((x) => s.gone[d]!.add(x));
      await new Promise((z) => setTimeout(z, 3));
    };
    const check = async (s: S, d: number): Promise<NoteConflictView> => {
      const p = peers[d]!; const v = (await call(p, "GET", `/api/sync/conflicts/${s.id}`)) as NoteConflictView;
      const texts = [v.current.text, ...v.versions.map((x) => x.text ?? "")]; const here = toks(texts.join("\n")); const inbox = new Set<string>(); for (const o of peers) (await said(o, s.id)).forEach((x) => inbox.add(x));
      const lost = [...s.know[d]!].filter((x) => !s.gone[d]!.has(x) && !here.has(x) && !inbox.has(x));
      if (lost.length) report(s, v.parts.length ? "VIEW-LOST" : "PLAIN-LOST", { d, lost, inHistory: [...await history(p, s.id)].filter((x) => lost.includes(x)), current: v.current.text, versions: v.versions });
      const odd = badShape(v.current.text); if (odd.length) report(s, "SHOWN-SHAPE", { d, odd, current: v.current.text });
      v.versions.forEach((x) => { const o = x.text === null ? [] : badShape(x.text); if (o.length && !odd.length) report(s, "VERSION-SHAPE", { d, o, current: v.current.text, text: x.text }); });
      return v;
    };
    const steps = 4 + Math.floor(r() * 4);
    for (let i = 0; i < steps; i++) {
      for (const s of notes) for (let d = 0; d < DEV; d++) {
        if (r() < 0.25) s.open.push({ d, text: (await loaded(peers[d]!, s.id)).markdown });
        if (r() < (i === 0 ? 0.8 : 0.45)) await type(s, d, r() < 0.12);
      }
      for (let e = 0; e < 1 + Math.floor(r() * DEV); e++) { const f = Math.floor(r() * DEV); await exchangeNotes(f, (f + 1 + Math.floor(r() * (DEV - 1))) % DEV); }
    }
    for (let round = 0; round < 4; round++) {
      let left = 0;
      for (const s of notes) {
        const d = Math.floor(r() * DEV), p = peers[d]!; let v = await check(s, d);
        if (v.parts.length === 0) continue; left++;
        if (r() < 0.3) { await type(s, d, false); v = await check(s, d); if (v.parts.length === 0) continue; }
        if (!v.can_resolve) { report(s, "CANNOT", {}); continue; }
        count.conflicts++; const roll = r(); const kind = v.versions.length === 0 || roll < 0.2 ? "keep" : roll < 0.6 ? "use" : "both";
        const chosen = pick(v.versions.length ? v.versions : [undefined]); count[kind]++;
        const versions = [v.current.text, ...await heads(p, s.id)];
        for (const x of v.versions) { const o = x.text === null ? [] : over(x.text, versions); if (o.length) report(s, "OVER", { offered: o, versions, text: x.text }); }
        s.trace.push(`${p.name} CHOOSES ${kind}`);
        await call(p, "POST", `/api/sync/conflicts/${s.id}/resolve`, { token: v.token, choice: kind === "use" ? { use: chosen!.id } : kind });
        const after = (await loaded(p, s.id)).markdown, have = toks(after), cur = toks(v.current.text), hist = await history(p, s.id);
        const every = new Set([...cur, ...v.versions.flatMap((x) => [...toks(x.text ?? "")])]);
        const more = { d, round, current: v.current.text, versions: v.versions, after };
        const twice = over(after, versions); if (twice.length) report(s, "OVER", { twice, choice: kind, ...more });
        const run = glued(after, [...versions, ...v.versions.map((x) => x.text ?? "")]); if (run.length) report(s, "GLUED", { run, choice: kind, ...more });
        const said = (kind === "keep" ? v.keep_drops : kind === "use" ? chosen!.drops : v.both_drops).join("\n");
        const unsaid = [...every].filter((x) => !have.has(x) && !toks(said).has(x)); if (unsaid.length) report(s, "UNSAID", { unsaid, choice: kind, ...more });
        const nohist = [...every].filter((x) => !hist.has(x)); if (nohist.length) report(s, "NOT-IN-HISTORY", { nohist, choice: kind, ...more });
        if (kind === "keep" && after !== v.current.text) report(s, "KEEP-CHANGED", more);
        if (kind === "use" && after !== (chosen!.text ?? v.current.text)) report(s, "USE-NOT-AS-SHOWN", more);
        if (kind === "both") {
          const lost = [...every].filter((x) => !have.has(x) && !s.gone[d]!.has(x)); if (lost.length) report(s, "BOTH-LOST", { lost, ...more });
          const back = [...have].filter((x) => s.gone[d]!.has(x) && !cur.has(x)); if (back.length) report(s, "both-old-word-back", { back, ...more });
          const plain = paras(after).filter((x) => !toks(x).size && !paras(v.current.text).includes(x) && !v.versions.some((o) => paras(o.text ?? "").includes(x))); if (plain.length) report(s, "both-odd-paragraph", { plain, ...more });
        }
        const odd = badShape(after); if (odd.length && !badShape(v.current.text).length) report(s, "AFTER-SHAPE", { odd, choice: kind, ...more });
        const dd = dups(after).filter((x) => !dups(v.current.text).includes(x)); if (dd.length) report(s, "DOUBLED", { dd, choice: kind, ...more });
        every.forEach((x) => { if (!have.has(x)) s.gone[d]!.add(x); });
        // a word they chose back stands again for everyone, but only over a removal they had taken in: one made elsewhere that has not reached them is not
        // part of what they chose between, and takes the word out when it arrives, as it does from any text that kept it (seed 70020005: A removed B's line)
        have.forEach((x) => { if (s.gone[d]!.has(x)) s.gone.forEach((g) => g.delete(x)); });
        if (r() < 0.3) await type(s, pick(peers.map((_, i) => i)), false);
      }
      await all();
      for (const s of notes) { const t = await Promise.all(peers.map((p) => loaded(p, s.id))); if (new Set(t.map((x) => x.markdown)).size > 1) report(s, "DIVERGED", { texts: t.map((x) => x.markdown) }); }
      if (left === 0) break;
    }
    const mark = await Promise.all(peers.map(async (p) => ((await call(p, "POST", "/api/sync", { since: 0 })) as { note_conflicts: string[] }).note_conflicts.length));
    for (const s of notes) await check(s, 0);
    const summary = { kind: "SUMMARY", seed, dev: DEV, notes: NOTES, ...count, found, noticed, marksLeft: mark };
    log(summary);
    console.log(JSON.stringify(summary));
    expect(broken).toEqual([]);
  }, 3_600_000);
});
