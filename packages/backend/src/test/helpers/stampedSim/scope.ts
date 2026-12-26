// Several people, each on their own device, through one centre that holds everything (docs/architecture/proposals/several-people-devices-2026-12-24.md §2–§3).
// A model, in memory: nothing here is what the product does today. Nodes, stamps and merging are StampedWorld and the real merge core (world.ts); what is
// added is who a device belongs to, what the centre sends it (its person's readable spaces), what the centre takes from it (judged on arrival), and what the
// device drops. Every rule can be switched off (Rules), so that each check has a control that goes red.
import { type Cell, type Stamp, type Unit, canonical } from "../../../spine/stampedMerge/unit.js";
import { type Store, STAR, addressKey, createRow, deleteRow, effectiveUnit, parseAddress, rowKeys, rowOf, writeField } from "../../../spine/stampedMerge/store.js";
import { type Permission, type PermissionChange, permissionAt } from "../../../spine/stampedMerge/rules/permission.js";
import { NOTE } from "./domain.js";
import { StampedWorld, type SimNode } from "./world.js";
import type { Rng } from "../distSim/rng.js";

/** S: shared by everyone. P: the owner's own. E: the editor's own. */
export type Space = "S" | "P" | "E";
export type Person = "owner" | "editor" | "viewer";

export type Rules = {
  /** When a write is judged: on arrival at the centre (the decided rule), by when it was written (rules/permission.ts today), or not at all. */
  judge: "arrival" | "written" | "none";
  scopedPull: boolean;
  /** A move also needs edit where the note was, not only where it goes. */
  judgeSource: boolean;
  /** What the centre sent counts as given only once the device has it (an exchange's answer can be lost). */
  confirmGiven: boolean;
  /** A refused write that is sent again (its answer was lost) is refused again, not judged a second time. */
  answerOnce: boolean;
  /** A permanently deleted note's tombstone goes only to readers of the space it was deleted from. */
  scopedTombstones: boolean;
  /** A rejected write is kept as a suggestion. */
  keepSuggestion: boolean;
  /** A row that left the scope is dropped only once nothing on it is unsent. */
  keepUnsent: boolean;
  /** A rejected write's cells are removed from the device even when the row has newer unsent writes. */
  dropRejectedCells: boolean;
  /** A row the device was never given (or lost) is sent whole, whatever its progress says. */
  resendEntering: boolean;
  /** A row out of scope stops counting as given, even while the device still holds it for an unsent write. */
  forgetOutOfScope: boolean;
  /** Dropping is local: no stamp, no tombstone. */
  unstampedDrop: boolean;
};
export const RULES: Rules = { judge: "arrival", judgeSource: true, confirmGiven: true, answerOnce: true, scopedPull: true, scopedTombstones: true, keepSuggestion: true, keepUnsent: true, dropRejectedCells: true, resendEntering: true, forgetOutOfScope: true, unstampedDrop: true };

export type Suggestion = { person: Person; node: string; row: string; cells: [string, Cell][] };
type Device = { person: Person; node: string; sent: number; have: Record<string, number>; given: Set<string>; rejected: Set<string> };

const RNG: Rng = { next: () => 0, int: () => 0, pick: (xs) => xs[0]!, chance: (p) => p >= 1 };
export const dotOf = (c: Cell): string => `${c.stamp.origin}:${c.stamp.seq}`;
const CENTRE = "n0";

export class ScopeWorld {
  readonly w: StampedWorld;
  readonly devices: Device[];
  acl: Record<Person, Record<Space, Permission>> = {
    owner: { S: "edit", P: "edit", E: "none" }, editor: { S: "edit", P: "none", E: "edit" }, viewer: { S: "view", P: "none", E: "none" },
  };
  private aclLog: Record<Space, PermissionChange[]> = { S: [], P: [], E: [] };
  /** The space a permanently deleted note was in when the centre took the delete. */
  purged = new Map<string, Space>();
  suggestions: Suggestion[] = [];
  /** The writes the centre has refused, as `dot|unit key`. */
  refused = new Set<string>();
  /** Every cell the centre ever merged, by unit key (a later delete may drop it from the store). */
  accepted: [string, Cell][] = [];
  /** Highest sequence per origin the centre has handled, refused ones included. */
  private handled: Record<string, number> = {};
  /** What each device was sent; the ids, titles and bodies, and apart from them the spaces, it was ever allowed to hold. */
  sentTo = new Map<string, string[]>();
  private sentSpaces = new Map<string, Set<Space>>();
  allowed = new Map<string, Set<string>>();
  private allowedSpaces = new Map<string, Set<Space>>();
  secrets = new Set<string>();
  /** I4 and I5 are judged where the change happens. */
  broken: string[] = [];
  private titles = 0;

  constructor(people: Person[], readonly rules: Rules = RULES) {
    this.w = new StampedWorld(people.length + 1, RNG, { authors: ["centre", ...people], drop: 1, duplicate: 0 });
    this.devices = people.map((person, i) => ({ person, node: `n${i + 1}`, sent: 0, have: {}, given: new Set(), rejected: new Set() }));
    for (const s of Object.keys(this.aclLog) as Space[]) for (const p of Object.keys(this.acl) as Person[]) this.aclLog[s].push({ actor: p, permission: this.acl[p][s], stamp: this.w.stamp(this.centre) });
  }
  get centre(): SimNode { return this.w.node(CENTRE); }
  private dev(person: Person): Device { return this.devices.find((d) => d.person === person)!; }
  node(person: Person): SimNode { return this.w.node(this.dev(person).node); }

  // ── What a person does ──────────────────────────────────────────────────────────────────────────────────
  private local(n: SimNode, change: (st: Store, sp: Stamp) => Store): void {
    this.w.tick(1000);
    this.w.local(n, "scope", change);
  }
  private title(row: string): string { const t = `標題-${row}-${++this.titles}`; this.secrets.add(t); this.secrets.add(row); return t; }
  /** A note the centre holds from the start. */
  seed(row: string, space: Space): void {
    const title = this.title(row);
    this.local(this.centre, (st, sp) => createRow(st, { table: NOTE, row }, sp, { space, title, body: title }));
    this.accepted = [...this.accepted, ...rowCells(this.centre.store, row)];
    this.handled[CENTRE] = this.centre.seq - 1;
    this.observe();
  }
  private own(person: Person, row: string, change: (st: Store, sp: Stamp) => Store): void {
    const n = this.node(person), before = n.store;
    this.local(n, change);
    if (n.store !== before) { const a = this.allowed.get(n.id) ?? new Set(); for (const t of textsOf(n.store, row)) a.add(t); this.allowed.set(n.id, a.add(row)); }
  }
  create(person: Person, row: string, space: Space): void { const title = this.title(row); this.own(person, row, (st, sp) => createRow(st, { table: NOTE, row }, sp, { space, title, body: title })); }
  write(person: Person, row: string, field: "title" | "body"): void { const value = this.title(row); this.own(person, row, (st, sp) => writeField(st, { table: NOTE, row, field }, sp, { value })); }
  /** A field of `row` that names another note (a parent, a link). */
  link(person: Person, row: string, target: string): void { this.own(person, row, (st, sp) => writeField(st, { table: NOTE, row, field: "parent" }, sp, { value: target })); }
  move(person: Person, row: string, space: Space): void { this.own(person, row, (st, sp) => writeField(st, { table: NOTE, row, field: "space" }, sp, { value: space })); }
  purge(person: Person, row: string): void { this.own(person, row, (st, sp) => deleteRow(st, { table: NOTE, row }, sp)); }

  // ── What the owner does on the centre ───────────────────────────────────────────────────────────────────
  setPermission(person: Person, space: Space, permission: Permission): void {
    this.w.tick(1000);
    this.acl = { ...this.acl, [person]: { ...this.acl[person], [space]: permission } };
    this.aclLog = { ...this.aclLog, [space]: [...this.aclLog[space], { actor: person, permission, stamp: this.w.stamp(this.centre) }] };
    this.observe();
  }

  // ── Exchange ────────────────────────────────────────────────────────────────────────────────────────────
  private spaceAt(store: Store, row: string): Space | undefined {
    const u = effectiveUnit(store, { table: NOTE, row, field: "space" });
    return u ? (u[0]!.value as Space) : this.purged.get(row);
  }
  private reads(person: Person, space: Space | undefined): boolean { return !!space && this.acl[person][space] !== "none"; }

  private mayWrite(person: Person, spaces: Space[], cells: [string, Cell][]): boolean {
    if (this.rules.judge === "none") return true;
    if (!spaces.length) return false;
    if (this.rules.judge === "arrival") return spaces.every((s) => this.acl[person][s] === "edit");
    return cells.every(([, c]) => spaces.every((s) => permissionAt(this.aclLog[s], person, c.stamp) === "edit"));
  }

  /** The device sends what it wrote since last time; the centre judges each note's writes as one. */
  push(person: Person): void {
    const d = this.dev(person), n = this.node(person);
    for (const row of rowKeys(n.store, NOTE).map((r) => r.row)) {
      const sent = unsent(n.store, row, d);
      const again = this.rules.answerOnce ? sent.filter(([key, c]) => this.refused.has(`${dotOf(c)}|${key}`)) : [];
      for (const [key, c] of again) d.rejected = new Set(d.rejected).add(`${dotOf(c)}|${key}`);
      const cells = sent.filter((x) => !again.includes(x));
      if (!cells.length) continue;
      const before = this.spaceAt(this.centre.store, row);
      const targets = cells.flatMap(([key, c]) => {
        const field = parseAddress(key).field;
        if (field === "space") return [c.value as Space];
        return field === STAR && !c.deleted ? [(c.value as { space: Space }).space] : [];
      });
      const spaces = [...(before && (this.rules.judgeSource || !targets.length) ? [before] : []), ...targets];
      if (this.mayWrite(person, spaces, cells)) {
        const was = rowText(this.centre.store, row);
        this.w.ingest(this.centre, group(cells));
        this.accepted = [...this.accepted, ...cells];
        if (before && cells.some(([key, c]) => parseAddress(key).field === STAR && c.deleted)) this.purged = new Map(this.purged).set(row, before);
        // I4, asked apart from the judge (it reads the centre, not what the judge gathered): a note changed only if this person may
        // edit, now, where it was before the merge and where it is after it
        const touched = [before, this.spaceAt(this.centre.store, row)].filter((s): s is Space => !!s);
        if (rowText(this.centre.store, row) !== was && !touched.every((s) => this.acl[person][s] === "edit")) this.broken.push(`I4 ${person} changed ${row}`);
      } else {
        if (this.rules.keepSuggestion) this.suggestions = [...this.suggestions, { person, node: n.id, row, cells }];
        for (const [key, c] of cells) {
          d.rejected = new Set(d.rejected).add(`${dotOf(c)}|${key}`);
          this.refused = new Set(this.refused).add(`${dotOf(c)}|${key}`);
        }
      }
    }
    d.sent = n.seq - 1;
    this.handled = { ...this.handled, [n.id]: Math.max(this.handled[n.id] ?? 0, d.sent) };
    this.observe();
  }

  /** An exchange whose answer never reaches the device: the centre took what was sent, and the device knows nothing of it. */
  unanswered(person: Person): void {
    const d = this.dev(person), { sent, rejected } = d;
    this.push(person);
    d.sent = sent;
    d.rejected = rejected;
    if (!this.rules.confirmGiven) d.given = new Set([...d.given, ...this.visibleTo(person)]);
  }

  private visibleTo(person: Person): string[] {
    return rowKeys(this.centre.store, NOTE).map((r) => r.row).filter((row) => {
      if (!this.rules.scopedPull) return true;
      if (!rowOf(this.centre.store, NOTE, row).exists && !this.rules.scopedTombstones) return true;
      return this.reads(person, this.spaceAt(this.centre.store, row));
    });
  }

  /** The device applies the centre's answer to its last push, drops what left its scope, and takes what is new in it. */
  pull(person: Person): void {
    const d = this.dev(person), n = this.node(person);
    for (const row of rowKeys(n.store, NOTE).map((r) => r.row)) {
      const refused = rowCells(n.store, row).filter(([key, c]) => d.rejected.has(`${dotOf(c)}|${key}`));
      if (!refused.length) continue;
      if (!this.rules.dropRejectedCells && unsent(n.store, row, d).length) continue;
      this.drop(d, n, row, new Set(refused.map(([key, c]) => `${dotOf(c)}|${key}`)));
    }
    d.rejected = new Set();
    const visible = this.visibleTo(person);
    for (const row of rowKeys(n.store, NOTE).map((r) => r.row)) {
      if (visible.includes(row) || (this.rules.keepUnsent && unsent(n.store, row, d).length)) continue;
      this.drop(d, n, row);
    }
    if (this.rules.forgetOutOfScope) d.given = new Set([...d.given].filter((row) => visible.includes(row)));
    for (const row of visible) {
      const whole = this.rules.resendEntering && !d.given.has(row);
      const items = group(rowCells(this.centre.store, row)).filter(([, unit]) => whole || unit.some((c) => c.stamp.seq > (d.have[c.stamp.origin] ?? 0)));
      d.given = new Set(d.given).add(row);
      if (!items.length) continue;
      this.sentTo.set(n.id, [...(this.sentTo.get(n.id) ?? []), canonical(items as never)]);
      this.sentSpaces.set(n.id, new Set([...(this.sentSpaces.get(n.id) ?? []), ...spacesNamed(items.flatMap(([key, unit]) => unit.map((c): [string, Cell] => [key, c])), n.id)]));
      this.w.ingest(n, items);
    }
    d.have = { ...this.handled };
    this.observe();
  }
  sync(person: Person): void { this.push(person); this.pull(person); }
  /** Everyone exchanges until at rest. */
  settle(): void { for (let i = 0; i < 2; i++) for (const d of this.devices) this.sync(d.person); }

  /** Remove a row from a device, or only the cells in `only`. Local: I5 says nothing else moves. */
  private drop(d: Device, n: SimNode, row: string, only?: Set<string>): void {
    const clocks = () => canonical([n.seq, n.hlc, this.w.writes.length] as never);
    const before = clocks(), held = new Set(rowCells(n.store, row).map(([k, c]) => `${dotOf(c)}|${k}`));
    d.given = new Set([...d.given].filter((r) => r !== row));
    if (this.rules.unstampedDrop) {
      const out = new Map<string, Unit>(n.store);
      for (const [key, unit] of n.store) {
        if (parseAddress(key).row !== row) continue;
        const left = only ? unit.filter((c) => !only.has(`${dotOf(c)}|${key}`)) : [];
        if (left.length) out.set(key, left); else out.delete(key);
      }
      n.store = out;
    } else this.local(n, (st, sp) => deleteRow(st, { table: NOTE, row }, sp));
    if (clocks() !== before) this.broken.push(`I5 dropping ${row} stamped something`);
    if (rowCells(n.store, row).some(([k, c]) => !held.has(`${dotOf(c)}|${k}`))) this.broken.push(`I5 dropping ${row} added a cell`);
  }

  /** What each device may hold grows with what is readable to its person at any moment. */
  private observe(): void {
    for (const d of this.devices) {
      const a = this.allowed.get(d.node) ?? new Set<string>();
      for (const { row } of rowKeys(this.centre.store, NOTE)) if (this.reads(d.person, this.spaceAt(this.centre.store, row))) { a.add(row); for (const t of textsOf(this.centre.store, row)) a.add(t); }
      this.allowed.set(d.node, a);
      this.allowedSpaces.set(d.node, new Set([...(this.allowedSpaces.get(d.node) ?? []), ...(["S", "P", "E"] as const).filter((s) => this.reads(d.person, s))]));
    }
  }

  /** A copy that goes its own way (stores, cells and sets are replaced, never changed in place). */
  fork(): ScopeWorld {
    const c = Object.create(ScopeWorld.prototype) as ScopeWorld;
    const copy = <T>(m: Map<string, T>) => new Map(m);
    Object.assign(c, this, {
      w: this.w.fork(), devices: this.devices.map((d) => ({ ...d })), sentTo: copy(this.sentTo),
      allowed: new Map([...this.allowed].map(([k, v]) => [k, new Set(v)])), sentSpaces: copy(this.sentSpaces), allowedSpaces: copy(this.allowedSpaces), secrets: new Set(this.secrets), broken: [...this.broken],
    });
    return c;
  }

  // ── Checks ──────────────────────────────────────────────────────────────────────────────────────────────
  /** I1: nothing a device holds or was sent names what was never in its person's scope: no note's id or text, and no space. */
  leaks(): string[] {
    return this.devices.flatMap((d) => {
      const seen = `${this.sentTo.get(d.node)?.join("") ?? ""}${JSON.stringify([...this.w.node(d.node).store])}`;
      const spaces = new Set([...(this.sentSpaces.get(d.node) ?? []), ...spacesNamed([...this.w.node(d.node).store].flatMap(([key, unit]) => unit.map((c): [string, Cell] => [key, c])), d.node)]);
      return [
        ...[...this.secrets].filter((s) => !this.allowed.get(d.node)!.has(s) && new RegExp(`${s}(?![0-9])`).test(seen)).map((s) => `I1 ${d.person} got ${s}`),
        ...[...spaces].filter((s) => !this.allowedSpaces.get(d.node)!.has(s)).map((s) => `I1 ${d.person} got space ${s}`),
      ];
    });
  }
  /** I2: every write of a person is at the centre, in a suggestion, or still unsent on their device. */
  lost(): string[] {
    const covers = (cells: readonly Cell[], c: Cell) => cells.some((x) => (x.stamp.origin === c.stamp.origin && x.stamp.seq === c.stamp.seq) || (x.saw[c.stamp.origin] ?? -1) >= c.stamp.seq);
    const where = (node: string, key: string, c: Cell): boolean => {
      const d = this.devices.find((x) => x.node === node)!;
      return covers(this.accepted.filter(([k]) => k === key).map(([, x]) => x), c)
        || covers(this.suggestions.flatMap((s) => s.cells.filter(([k]) => k === key).map(([, x]) => x)), c)
        || covers((this.w.node(node).store.get(key) ?? []).filter((x) => x.stamp.origin === node && x.stamp.seq > d.sent), c);
    };
    return this.w.writes.filter((x) => x.node !== CENTRE).flatMap((x) => {
      const key = addressKey(x.address);
      if (where(x.node, key, x.cell)) return [];
      // ended by the same person's later permanent delete, which the centre took
      const purge = this.w.writes.find((p) => p.node === x.node && p.address.row === x.address.row && p.cell.deleted && p.address.field === STAR && p.cell.stamp.seq > x.cell.stamp.seq);
      if (purge && this.accepted.some(([k, c]) => k === addressKey(purge.address) && dotOf(c) === dotOf(purge.cell))) return [];
      return [`I2 ${x.node}'s ${x.address.field} of ${x.address.row} is nowhere${purge ? " (ended by their own refused permanent delete)" : ""}`];
    });
  }
  /** I3, at rest: a device holds exactly the centre restricted to its person's scope. */
  differences(): string[] {
    return this.devices.flatMap((d) => {
      const n = this.w.node(d.node);
      const rows = new Set([...rowKeys(n.store, NOTE), ...rowKeys(this.centre.store, NOTE)].map((r) => r.row));
      return [...rows].flatMap((row) => {
        const want = this.reads(d.person, this.spaceAt(this.centre.store, row)) ? rowText(this.centre.store, row) : "";
        return rowText(n.store, row) === want ? [] : [`I3 ${d.person} differs on ${row}`];
      });
    });
  }
  /** Every invariant, after bringing a copy to rest (which leaves this one as it is). */
  failures(): string[] {
    const now = [...this.leaks(), ...this.lost()];
    const rest = this.fork();
    rest.settle();
    return [...new Set([...now, ...rest.leaks(), ...rest.lost(), ...rest.differences(), ...rest.broken])];
  }
}

function rowCells(store: Store, row: string): [string, Cell][] {
  return [...store].filter(([key]) => parseAddress(key).row === row).flatMap(([key, unit]) => unit.map((c): [string, Cell] => [key, c]));
}
const unsent = (store: Store, row: string, d: { node: string; sent: number }) => rowCells(store, row).filter(([, c]) => c.stamp.origin === d.node && c.stamp.seq > d.sent);
function group(cells: [string, Cell][]): [string, Unit][] {
  const out = new Map<string, Cell[]>();
  for (const [key, c] of cells) out.set(key, [...(out.get(key) ?? []), c]);
  return [...out];
}
const rowText = (store: Store, row: string): string => group(rowCells(store, row)).map(([k, u]) => `${k}=${canonical(u)}`).sort().join("\n");
/** The titles and bodies of a note: what being able to read it makes known. An id or a space named in another of its fields is not. */
const textsOf = (store: Store, row: string): string[] => rowCells(store, row).flatMap(([key, c]) => {
  const { field } = parseAddress(key);
  const values = field === STAR ? [(c.value as { title?: string } | undefined)?.title, (c.value as { body?: string } | undefined)?.body]
    : field === "title" || field === "body" ? [c.value] : [];
  return values.filter((x): x is string => typeof x === "string");
});
/** The spaces that cells written elsewhere than on `own` name. */
const spacesNamed = (cells: readonly [string, Cell][], own: string): Space[] => cells.flatMap(([key, c]) => {
  const { field } = parseAddress(key);
  if (c.stamp.origin === own || c.deleted) return [];
  const space = field === STAR ? (c.value as { space?: Space } | undefined)?.space : field === "space" ? (c.value as Space) : undefined;
  return space ? [space] : [];
});
