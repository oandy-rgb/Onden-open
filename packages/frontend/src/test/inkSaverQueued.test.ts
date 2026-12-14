// 手寫存檔：只有離線佇列握著的存檔不是伺服器的版本。
// InkSaver 只在伺服器確認（synced）時移動 base；佇列之後回報被拒絕或被收下，InkSaver 依那個結果決定下一次存檔的 base，
// 伺服器沒拿到畫面上的筆畫就以伺服器的現值為 base 再送一次。這裡的假伺服器照收到的 base 合併、不改寫 base
// （另一個分頁送出、或被拒的那一列已從救回區移除時，佇列就沒有東西可以改寫），所以只靠 InkSaver 自己。
// 佇列改寫 base（writeRecovery.withoutRefusedBase）另外測在檔尾。
import { describe, expect, it, vi } from "vitest";
import { encodeInk, mergeInk, type InkDocument } from "@onden/markdown/ink";
import { InkSaver } from "../lib/ink/surfaceSaver";
import { refreshRecoveryWrites, settleAcceptedSave, withoutRefusedBase } from "../lib/data/writeRecovery";
import type { InkSaveBase, InkSaveResult } from "../lib/data";
import type { RejectedWrite } from "../lib/localDb";

const refused = vi.hoisted(() => ({ rows: [] as RejectedWrite[] }));
const dismissFails = vi.hoisted(() => ({ on: false }));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  getRejectedWrites: vi.fn(async () => refused.rows),
  dismissRejectedWrite: vi.fn(async (row: RejectedWrite) => {
    if (dismissFails.on) throw new Error("storage");
    refused.rows = refused.rows.filter((kept) => kept.id !== row.id);
  }),
}));

const NODE = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
const stroke = (id: string) => ({ id, points: [[0, 0, 0.5], [10, 10, 0.5]] as Array<[number, number, number]>, color: "#000", size: 2, toolId: "pen" });
const doc = (...ids: string[]) => ({ version: 1, strokes: ids.map(stroke), erased: {}, page: { width: 1000 } }) as InkDocument;
const ids = (text: string) => (JSON.parse(text) as InkDocument).strokes.map((s) => s.id).sort();
const text = (value: InkSaveBase | null | undefined) => value === null || value === undefined ? "" : typeof value === "string" ? value : encodeInk(value);
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

type Later = (end: { status: "synced"; stored: string; sent: string } | { status: "rejected" }) => void;

/** The server and the offline queue: the first `offline` saves are queued, and sent (in order) by `drain`. */
class World {
  stored: string;
  bases: string[] = [];
  queue: Array<{ value: string; base: string; later: Later }> = [];
  offline = 0;
  constructor(initial: InkDocument) { this.stored = encodeInk(initial); }
  private put(value: string, base: string): string {
    this.bases.push(base);
    this.stored = this.stored === base || this.stored === value ? value : mergeInk(base, this.stored, value).value;
    return this.stored;
  }
  send = (_node: string, value: InkSaveBase, base: InkSaveBase | null | undefined): Promise<InkSaveResult> => {
    if (this.offline > 0) {
      this.offline--;
      let later!: Later;
      const answer = new Promise<Parameters<Later>[0]>((resolve) => { later = resolve; });
      this.queue.push({ value: text(value), base: text(base), later });
      return Promise.resolve({ status: "queued", later: answer });
    }
    const sent = text(value);
    return Promise.resolve({ status: "synced", stored: this.put(sent, text(base)), sent });
  };
  /** The queue sends its rows in order: "refuse" or "ok" for each. */
  async drain(...steps: Array<"refuse" | "ok">): Promise<void> {
    for (const step of steps) {
      const row = this.queue.shift()!;
      if (step === "refuse") row.later({ status: "rejected" });
      else row.later({ status: "synced", stored: this.put(row.value, row.base), sent: row.value });
      await settle();
    }
  }
}

describe("InkSaver：只有佇列握著的存檔", () => {
  it("排隊中不移動 base；佇列送出被收下後，下一次存檔以伺服器回答的內容為 base", async () => {
    const world = new World(doc("a"));
    const saver = new InkSaver(undefined, world.send);
    saver.rebase(NODE, doc("a"));
    world.offline = 1;
    saver.save(NODE, doc("a", "b"));
    await settle();
    expect(world.queue).toHaveLength(1);
    await world.drain("ok");
    saver.save(NODE, doc("a", "b", "c"));
    await settle();
    expect(world.bases.at(-1)).toBe(encodeInk(doc("a", "b")));
    expect(ids(world.stored)).toEqual(["a", "b", "c"]);
  });

  it("排隊的存檔之後被拒絕、排在後面的被收下（伺服器照舊 base 合併掉了 b）：InkSaver 以伺服器現值為 base 再送一次，b 回到伺服器", async () => {
    const world = new World(doc("a"));
    const saver = new InkSaver(undefined, world.send);
    saver.rebase(NODE, doc("a"));
    world.offline = 2;
    saver.save(NODE, doc("a", "b"));
    await settle();
    saver.save(NODE, doc("a", "b", "c"));
    await settle();
    // 第二筆是從第一筆做出來的（佇列依序送出）。
    expect(world.queue.map((row) => ids(row.base))).toEqual([["a"], ["a", "b"]]);
    await world.drain("refuse", "ok");
    await settle();
    // 伺服器先存成 a、c（第二筆的 base 是從沒被收下的那一份），InkSaver 以那個現值為 base 補送畫面上的內容。
    expect(world.bases.map(ids)).toEqual([["a", "b"], ["a", "c"]]);
    expect(ids(world.stored)).toEqual(["a", "b", "c"]);
  });

  it("排隊的存檔之後被拒絕、後面沒有別的：下一次存檔以伺服器確認的版本為 base，被拒的那一筆一起送上去", async () => {
    const world = new World(doc("a"));
    const saver = new InkSaver(undefined, world.send);
    saver.rebase(NODE, doc("a"));
    world.offline = 1;
    saver.save(NODE, doc("a", "b"));
    await settle();
    await world.drain("refuse");
    saver.save(NODE, doc("a", "b", "c"));
    await settle();
    expect(world.bases.at(-1)).toBe(encodeInk(doc("a")));
    expect(ids(world.stored)).toEqual(["a", "b", "c"]);
  });

  it("排隊中又畫又擦（被拒絕的是畫、被收下的是擦）：擦掉的不回來", async () => {
    const world = new World(doc("a"));
    const saver = new InkSaver(undefined, world.send);
    saver.rebase(NODE, doc("a"));
    world.offline = 2;
    saver.save(NODE, doc("a", "b"));
    await settle();
    saver.save(NODE, doc("a"));
    await settle();
    await world.drain("refuse", "ok");
    await settle();
    expect(ids(world.stored)).toEqual(["a"]);
  });

  it("排隊的存檔由另一個分頁送出（這裡收不到結果）：之後一次存檔被伺服器收下，就不再等它，下一次以伺服器的內容為 base", async () => {
    const world = new World(doc("a"));
    const saver = new InkSaver(undefined, world.send);
    saver.rebase(NODE, doc("a"));
    world.offline = 1;
    saver.save(NODE, doc("a", "b"));
    await settle();
    world.queue.shift(); // sent elsewhere (its answer never comes here); another device added x meanwhile
    world.stored = encodeInk(doc("a", "b", "x"));
    saver.save(NODE, doc("a", "b", "c"));
    await settle();
    const answered = world.stored;
    expect(ids(answered)).toEqual(["a", "b", "c", "x"]);
    saver.save(NODE, doc("a", "b", "c", "d"));
    await settle();
    expect(world.bases.at(-1)).toBe(answered);
    expect(ids(world.stored)).toEqual(["a", "b", "c", "d", "x"]);
  });

  it("重新載入（rebase）之後才回來的佇列結果不影響 base", async () => {
    const world = new World(doc("a"));
    const saver = new InkSaver(undefined, world.send);
    saver.rebase(NODE, doc("a"));
    world.offline = 1;
    saver.save(NODE, doc("a", "b"));
    await settle();
    saver.rebase(NODE, encodeInk(doc("a", "x")));
    await world.drain("refuse");
    saver.save(NODE, doc("a", "x", "c"));
    await settle();
    expect(world.bases.at(-1)).toBe(encodeInk(doc("a", "x")));
  });
});

describe("佇列送出時：base 是被拒絕的那一份，改用它自己的 base（writeRecovery.withoutRefusedBase）", () => {
  const path = (attr: string) => `/api/nodes/${NODE}/attributes/${attr}`;
  const put = (attr: string, value: InkDocument, base: InkDocument) => ({
    method: "PUT", path: path(attr), body: JSON.stringify({ value: encodeInk(value), value_type: "text", is_inheritable: false, base_value: encodeInk(base) }),
  });
  const baseOf = (request: { body: string | null }) => ids((JSON.parse(request.body!) as { base_value: string }).base_value);
  let nextId = 1;
  const refuse = (request: ReturnType<typeof put>): RejectedWrite => ({ ...request, id: nextId, idem_key: `k${nextId++}`, attempts: 0, rejection: "forbidden" } as RejectedWrite);

  it("畫 b 被拒、之後的 c 以 b 為 base 也被拒：再下一筆送出時 base 沿著被拒的鏈換回 a", async () => {
    refused.rows = [refuse(put("ink_data", doc("a", "b"), doc("a"))), refuse(put("ink_data", doc("a", "b", "c"), doc("a", "b")))];
    await refreshRecoveryWrites();
    expect(baseOf(withoutRefusedBase(put("ink_data", doc("a", "b", "c", "d"), doc("a", "b", "c"))))).toEqual(["a"]);
  });

  it("別的屬性被拒絕、或 base 不是被拒的那一份：原樣送出", async () => {
    refused.rows = [refuse(put("board_ink", doc("a", "b"), doc("a")))];
    await refreshRecoveryWrites();
    const other = put("ink_data", doc("a", "b", "c"), doc("a", "b"));
    expect(withoutRefusedBase(other)).toBe(other);
    const unrelated = put("board_ink", doc("a", "x"), doc("a"));
    expect(withoutRefusedBase(unrelated)).toBe(unrelated);
  });
});

// 被拒過的值，伺服器之後又真的收下了同一個值：以它為 base 的擦除不能被換回更早的 base（不然擦掉的筆畫回來）。
// 真的 InkSaver ＋ 真的 withoutRefusedBase／settleAcceptedSave（佇列送出與收下時各呼叫一次）＋ 照 base 合併的假伺服器。
describe("被拒的值之後被收下：擦掉的不回來", () => {
  class Wire {
    stored = encodeInk(doc("a"));
    script: Array<"ok" | "refuse"> = [];
    private id = 100;
    constructor(private readonly attr: string) {}
    /** The last save's whole round (the queue awaits it before the next save leaves). */
    last: Promise<unknown> = Promise.resolve();
    send = (node: string, value: InkSaveBase, base: InkSaveBase | null | undefined): Promise<InkSaveResult> => {
      const round = this.round(node, value, base);
      this.last = round;
      return round;
    };
    private round = async (_node: string, value: InkSaveBase, base: InkSaveBase | null | undefined): Promise<InkSaveResult> => {
      const request = { method: "PUT", path: `/api/nodes/${NODE}/attributes/${this.attr}`, body: JSON.stringify({ value: text(value), value_type: "text", is_inheritable: false, base_value: text(base) }) };
      const sent = JSON.parse(withoutRefusedBase(request).body) as { value: string; base_value: string };
      if (this.script.shift() === "refuse") {
        refused.rows = [...refused.rows, { ...request, id: this.id, idem_key: `r${this.id++}`, attempts: 0, rejection: "forbidden" } as RejectedWrite];
        await refreshRecoveryWrites();
        return { status: "rejected" };
      }
      this.stored = this.stored === sent.base_value || this.stored === sent.value ? sent.value : mergeInk(sent.base_value, this.stored, sent.value).value;
      await settleAcceptedSave(request, { value: this.stored });
      return { status: "synced", stored: this.stored, sent: sent.value };
    };
  }

  async function eraseAfterRefusedThenAccepted(attr: string): Promise<Wire> {
    refused.rows = [];
    await refreshRecoveryWrites();
    const wire = new Wire(attr);
    const saver = new InkSaver(undefined, wire.send);
    saver.rebase(NODE, doc("a"));
    // a+b 被拒（暫時的 403）；畫 c，a+b+c 被收下；復原 c，伺服器存著 a+b；擦掉 b，存 a（base＝a+b）。
    wire.script = ["refuse", "ok", "ok", "ok"];
    for (const drawing of [doc("a", "b"), doc("a", "b", "c"), doc("a", "b"), doc("a")]) {
      saver.save(NODE, drawing);
      await wire.last;
      await settle();
    }
    return wire;
  }

  it("a+b 被拒、a+b+c 收下、復原 c、擦掉 b：伺服器只剩 a，被拒的 a+b 已在伺服器上所以離開救回區", async () => {
    dismissFails.on = false;
    const wire = await eraseAfterRefusedThenAccepted("note_ink");
    expect(ids(wire.stored)).toEqual(["a"]);
    expect(refused.rows).toHaveLength(0);
  });

  it("救回區刪不掉那一份時（本機儲存失敗）：伺服器回答過的值仍不被換掉，伺服器只剩 a", async () => {
    dismissFails.on = true;
    try {
      const wire = await eraseAfterRefusedThenAccepted("board_ink");
      expect(ids(wire.stored)).toEqual(["a"]);
      expect(refused.rows).toHaveLength(1);
    } finally { dismissFails.on = false; }
  });
});
