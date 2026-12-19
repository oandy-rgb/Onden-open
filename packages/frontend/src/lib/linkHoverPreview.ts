import { PEN_HOVER_IDLE_MS } from "./ink";

// 連到其他筆記的懸浮預覽：什麼時候開、什麼時候收。只放規則，不碰 DOM；
// 編輯器（lib/editorLinkHover）和閱讀畫面（components/LinkHoverPreview）共用同一份。
//
//   mouse   停在連結上 HOVER_OPEN_MS 開；離開連結和預覽窗 HOVER_CLOSE_MS 後收；移進窗內不收
//   pen     懸空（buttons === 0）停在連結上同樣時間開；離開、筆碰螢幕、
//           或懸停事件停了 PEN_HOVER_IDLE_MS 就收
//   touch   永遠不開，也不碰任何狀態（手指長按之後量過再決定）
//
// 預覽窗裡的連結可以再預覽一層（深度 1 → 2），第三層不開。

/** 停在連結上多久才開。 */
const HOVER_OPEN_MS = 500;
/** 離開連結和預覽窗多久才收：夠滑鼠從連結移到窗上。 */
const HOVER_CLOSE_MS = 250;
/** 預覽窗最多疊幾層。 */
const MAX_PREVIEW_DEPTH = 2;

type HoverPointer = "mouse" | "pen";
/** 事件裡規則要看的兩個欄位（PointerEvent 滿足它）。 */
type HoverEvent = { pointerType: string; buttons: number };

/** 這個指標能不能叫出預覽：滑鼠與沒按鍵的筆。手指、按著鍵的筆（側鍵）、按著鍵的滑鼠（拖選）都不能。 */
function hoverKindOf(e: HoverEvent): HoverPointer | null {
  if (e.buttons !== 0) return null;
  if (e.pointerType === "mouse" || e.pointerType === "pen") return e.pointerType;
  return null;
}

/** 預覽窗要顯示的東西：`key` 相同就是同一個連結。 */
type HoverLink<T> = { key: string; target: T };

type HoverControllerOptions<T> = {
  /** 這一層預覽窗的深度（從 1 起算）；超過 MAX_PREVIEW_DEPTH 的連結不開。 */
  depth: number;
  show(link: HoverLink<T>, pointer: HoverPointer): void;
  hide(): void;
};

export type HoverController<T> = {
  /** 指標在一個連結上（每次移動都可以呼叫：同一個連結不會重算等待時間）。 */
  overLink(e: HoverEvent, link: HoverLink<T>): void;
  /** 指標離開連結（或移到沒有連結的地方）。 */
  leaveLink(e: Pick<HoverEvent, "pointerType">): void;
  /** 指標在預覽窗內移動或進入。 */
  overCard(e: Pick<HoverEvent, "pointerType">): void;
  leaveCard(e: Pick<HoverEvent, "pointerType">): void;
  /** 筆或滑鼠按下（筆碰到螢幕、點了連結）：立刻收起。手指按下不管。 */
  press(e: Pick<HoverEvent, "pointerType">): void;
  /** 不管是誰引起的，立刻收起（Esc、返回、打字、捲動、點了預覽裡的連結）。 */
  dismiss(): void;
  /** 關掉並清掉所有計時。 */
  dispose(): void;
};

export function createHoverController<T>(opts: HoverControllerOptions<T>): HoverController<T> {
  let shown: HoverLink<T> | null = null;
  let pending: { link: HoverLink<T>; pointer: HoverPointer } | null = null;
  let pointer: HoverPointer | null = null;
  let openTimer: ReturnType<typeof setTimeout> | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const clear = (t: ReturnType<typeof setTimeout> | null) => { if (t !== null) clearTimeout(t); return null; };
  const cancelOpen = () => { openTimer = clear(openTimer); pending = null; };
  /** 收掉正在顯示的；等著要開的另一個連結不受影響。 */
  const closeShown = () => {
    closeTimer = clear(closeTimer);
    idleTimer = clear(idleTimer);
    if (!shown) return;
    shown = null;
    pointer = null;
    opts.hide();
  };
  const hide = () => { cancelOpen(); closeShown(); };
  const armClose = () => {
    closeTimer = clear(closeTimer);
    closeTimer = setTimeout(closeShown, HOVER_CLOSE_MS);
  };
  /** 筆：事件一直來才算還在範圍內；停了就收。 */
  const armIdle = () => {
    if (pointer !== "pen" || !shown) return;
    idleTimer = clear(idleTimer);
    idleTimer = setTimeout(closeShown, PEN_HOVER_IDLE_MS);
  };
  const ignored = (e: Pick<HoverEvent, "pointerType">) => e.pointerType !== "mouse" && e.pointerType !== "pen";

  return {
    overLink(e, link) {
      const kind = hoverKindOf(e);
      if (!kind) {
        // 手指不碰任何狀態；按著鍵的筆與滑鼠（側鍵、拖選）不開，也取消還沒開的。
        if (!ignored(e)) { cancelOpen(); }
        return;
      }
      if (opts.depth > MAX_PREVIEW_DEPTH) return;
      // 回到正在顯示的連結：不收。移到另一個連結：舊的照常收，新的等夠久才開。
      if (shown?.key === link.key) { closeTimer = clear(closeTimer); armIdle(); return; }
      if (pending?.link.key === link.key && pending.pointer === kind) return;
      cancelOpen();
      pending = { link, pointer: kind };
      openTimer = setTimeout(() => {
        const open = pending;
        openTimer = null;
        pending = null;
        if (!open) return;
        shown = open.link;
        pointer = open.pointer;
        opts.show(open.link, open.pointer);
        armIdle();
      }, HOVER_OPEN_MS);
    },
    leaveLink(e) {
      if (ignored(e)) return;
      cancelOpen();
      if (shown) armClose();
    },
    overCard(e) {
      if (ignored(e)) return;
      closeTimer = clear(closeTimer);
      armIdle();
    },
    leaveCard(e) {
      if (ignored(e) || !shown) return;
      armClose();
    },
    press(e) {
      if (ignored(e)) return;
      hide();
    },
    dismiss: hide,
    dispose: hide,
  };
}
