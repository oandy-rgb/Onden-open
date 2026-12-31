// 把每一種控制項各按一次：從幾個起點出發，按出新的控制項就排進清單，每一種從看得到它的最短步驟走過去按。
// 這裡不認得任何 app：怎麼走過去、看到什麼、怎麼按，都由 driver 給。
//
// driver.replay(path) → 從乾淨的狀態走完這些步驟；有一步做不了回 false，路上出毛病丟錯。
// driver.list()       → 現在的控制項 [{ key, open, offscreen, why }]。
// driver.press(key)   → "pressed" | "blocked" | "gone" | { bad }（按下去了，bad 是按出的毛病）；
//                       丟錯表示還沒按到就出錯。只有按下去了的算按過。
// driver.failed()     → 剛丟過錯，下一次 replay 要從頭開。

/** 穩定的分台雜湊（FNV-1a）。 */
export function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** 這一台的比例分母。 */
export const counted = (kinds) => kinds.filter((k) => !k.excluded && !k.theirs);

/** 開一個要很久：用著這一個的時候，下一個先在背景開好。 */
export function standby(open) {
  let spare = null;
  return {
    async take() {
      const opening = spare ?? open();
      // 開失敗的不留著，下一次重開。
      spare = null;
      const got = await opening;
      spare = open();
      spare.catch(() => {});
      return got;
    },
    async drain() {
      const last = await spare?.catch(() => null);
      spare = null;
      return last;
    },
  };
}

const MAX_DEPTH = 8;
const TRIES = 3;

/**
 * @param starts   起點，每個是一串步驟。
 * @param stepFor  鍵 → 按它的那一步（放進 path，重播用）。
 * @param excluded 鍵與控制項 → 不按的原因，或 null。
 * @param history  鍵 → 上一次按到是第幾次跑；沒按過的沒有。沒按過、最久沒按的先。
 * @param shard    [第幾台（從 1 起）, 共幾台]：起點上看得到的那些分給各台，從它們走進去的歸同一台。
 * @returns { kinds, reds, visited }：kinds 是 鍵 → { pressed, why, screen }。
 */
export async function explore(driver, { starts, stepFor, excluded = () => null, history = new Map(), shard = [1, 1], deadline = Infinity }) {
  const kinds = new Map();
  const queue = [];
  const reds = [];
  const visited = [...starts];
  let order = 0;

  const note = async (path, root) => {
    for (const control of await driver.list()) {
      let kind = kinds.get(control.key);
      const skip = excluded(control);
      if (!kind) {
        const theirs = root && hash(control.key) % shard[1] !== shard[0] - 1;
        kind = { key: control.key, control, screen: control.screen, pressed: 0, excluded: skip, theirs, why: null, paths: [], tries: 0, queued: false, order: order++ };
        kinds.set(control.key, kind);
      }
      // 同一種裡只要有一顆可以按（名稱裡的資料剛好撞到不按的字），這一種就要按。
      if (!skip) kind.excluded = null;
      if (control.open && !skip) kind.control = control;
      if (kind.pressed || kind.theirs || skip) continue;
      // 停用的按不了；被蓋住、在畫面外的照樣排，捲過去常常就按得到。
      if (control.why === "停用") { if (!kind.queued && !kind.tries) kind.why = control.why; continue; }
      if (path.length < MAX_DEPTH + 1 && kind.paths.length < TRIES) kind.paths.push(path);
      if (!kind.queued && kind.tries < TRIES && kind.paths.length > kind.tries) { kind.queued = true; kind.why = null; queue.push(kind); }
    }
  };
  const red = async (error, path) => {
    reds.push({ error, path });
    await driver.failed();
  };
  const next = () => {
    let best = 0;
    for (let i = 1; i < queue.length; i++) {
      const [a, b] = [queue[i], queue[best]];
      const [x, y] = [history.get(a.key) ?? 0, history.get(b.key) ?? 0];
      if (x < y || (x === y && a.order < b.order)) best = i;
    }
    return queue.splice(best, 1)[0];
  };

  // 先把起點看完：分台靠「起點上看得到的」，各台要看到同一批。
  for (const path of starts) {
    try { if (await driver.replay(path)) await note(path, true); } catch (error) { await red(error, path); }
  }
  while (queue.length && Date.now() < deadline) {
    const kind = next();
    const prefix = kind.paths[kind.tries++];
    const path = [...prefix, stepFor(kind.key)];
    kind.queued = false;
    let outcome;
    try {
      outcome = (await driver.replay(prefix)) ? await driver.press(kind.key) : "gone";
    } catch (error) {
      outcome = "unreached";
      await red(error, prefix);
    }
    if (outcome === "pressed" || outcome.bad) {
      // 按出毛病的也算按過：同一顆不再按。
      kind.pressed++;
      if (outcome.bad) { await red(outcome.bad, path); continue; }
      visited.push(path);
      try { await note(path, false); } catch (error) { await red(error, path); }
      continue;
    }
    kind.why = outcome === "unreached" ? "走過去的路上出錯" : outcome === "blocked" ? "按不下去（被蓋住或一碰就不見）" : !kind.control.open ? "被蓋住或在畫面外（捲到中間也一樣）" : "只在某種狀態出現（照原路走回去看不到）";
    // 還有別條看得到它的路就再排一次。
    if (kind.paths.length > kind.tries) { kind.queued = true; queue.push(kind); }
  }
  for (const kind of queue) kind.why = "時間到，還沒輪到";
  for (const kind of kinds.values()) if (kind.excluded || kind.theirs) kind.why = kind.excluded ? `不按：${kind.excluded}` : "別台按";
  return { kinds, reds, visited };
}
