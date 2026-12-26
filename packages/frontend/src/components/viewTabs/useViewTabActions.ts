import { useCallback, useState } from "react";
import { CONTENT_LAYOUT, HANDWRITING_LAYOUT } from "@onden/markdown/contract";
import { canvasWriter, viewWriter, type ViewInput, type ViewOwner } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { reloadOwnerViews, type SavedView } from "../../lib/ownerViews";
import { useOnline } from "../../lib/appStore";
import { freeViewName, isUnstoredContent, reorderTabs, type ViewTab } from "../../lib/viewTabs";
import { confirmDialog } from "../ConfirmDialog";
import { whiteboardTabIn } from "../../lib/whiteboardNote";

// What the tab row changes: add a view or the whiteboard, rename, remove, move.
// Each is one write to the owner's saved views, then one re-read, so every
// screen showing the tabs sees the same list. Writers report their own
// failures once; a refused write leaves the tabs as they were.
//
// The whiteboard is stored as a view of layout "canvas" (lib/viewTabs). A
// board that only exists because cards sit on it has no record until its tab
// is renamed, moved or removed; removing the tab keeps a record that says the
// tab is hidden. Neither touches the board's layout or its cards.

export function useViewTabActions(owner: ViewOwner, tabs: readonly ViewTab[], views: readonly SavedView[]) {
  const t = useT();
  const online = useOnline();
  // Busy belongs to the page the change is for: the row is reused from page to page, and a slow answer on one must
  // not hold the next one's ＋. One entry per change still waiting.
  const [waiting, setWaiting] = useState<readonly string[]>([]);
  const busy = waiting.includes(owner.id);
  const takenNames = views.filter((view) => !view.inherited_from).map((view) => view.name);
  const whiteboard = whiteboardTabIn(views);

  /** Wait for something a change needs, as the busy state: nothing else is started meanwhile. */
  const whileBusy = useCallback(async <T,>(work: () => Promise<T>): Promise<T> => {
    setWaiting((all) => [...all, owner.id]);
    try {
      return await work();
    } finally {
      setWaiting((all) => all.toSpliced(all.indexOf(owner.id), 1));
    }
  }, [owner.id]);

  /** Run one change as the busy state, then re-read the tabs. A refusal was
   *  reported by the writer; the tabs stay as they were. */
  const run = useCallback(<T,>(change: () => Promise<T>): Promise<T | null> => whileBusy(async () => {
    try {
      return await change();
    } catch {
      return null;
    } finally {
      await reloadOwnerViews(owner);
    }
  }), [owner, whileBusy]);

  /** What to ask before this change to a note's tabs puts its handwritten pages on the public site (lib/handwritingPublic),
   *  or null. `after`: the tab records as the change leaves them. */
  const publicWarning = useCallback(async (after: ReadonlyArray<Partial<SavedView>>) => {
    if (owner.kind !== "node" || !after.some((view) => view.layout === HANDWRITING_LAYOUT)) return null;
    const { handwritingGoesPublic } = await import("../../lib/handwritingPublic");
    return handwritingGoesPublic(owner.id, { views }, { views: after });
  }, [owner, views]);

  const create = useCallback(
    (input: ViewInput) => run(() => viewWriter.create(owner, input)),
    [owner, run],
  );

  /** The whiteboard becomes a tab: its hidden record is shown again, or one is made. */
  const addWhiteboard = useCallback(async () => {
    if (whiteboard) {
      await run(async () => {
        await viewWriter.update(owner, whiteboard.id, { layout_config_patch: { hidden: null } });
        if (owner.kind === "node") await canvasWriter.setListed(owner.id, true);
      });
      return;
    }
    // No place named: the server puts a new tab last, and a board that already shows stays where it is.
    await run(() => viewWriter.create(owner, { name: freeViewName(t("Canvas"), takenNames), layout: "canvas", visible_fields: [] }));
  }, [owner, run, t, takenNames, whiteboard]);

  /** 「內容」 shows again, last among the tabs (its text was never touched). */
  const addContent = useCallback(
    async () => (await run(() => import("../../lib/contentTab").then((mod) => mod.showContentTab(owner.id)))) === true,
    [owner.id, run],
  );

  /** Store a whiteboard that so far only showed because it has cards. */
  const storeWhiteboard = (extra: Partial<ViewInput> = {}) =>
    viewWriter.create(owner, { name: freeViewName(t("Canvas"), takenNames), layout: "canvas", visible_fields: [], ...extra });

  const rename = useCallback(async (tab: ViewTab, name: string) => {
    const next = name.trim();
    if (!next || next === tab.name) return;
    // Tabs of an equal place are ordered by name, so a new name can change what opens. (A board without a record gets
    // one where it stands.)
    const warning = tab.view ? await publicWarning(views.map((view) => view === tab.view ? { ...view, name: next } : view)) : null;
    if (warning && !(await confirmDialog(warning.message, { confirmLabel: t("Rename") }))) return;
    await run(async () => {
      if (tab.view) await viewWriter.update(owner, tab.view.id, { name: next });
      else await viewWriter.create(owner, { name: freeViewName(next, takenNames), layout: "canvas", visible_fields: [] });
    });
  }, [owner, run, t, takenNames, views, publicWarning]);

  /** Remove a tab. A view goes (its notes stay); the whiteboard only stops
   *  showing as a tab (its board and cards stay). `afterConfirm` runs once the
   *  person confirmed, before the write. False when the person declined. */
  const remove = useCallback(async (tab: ViewTab, afterConfirm?: () => void): Promise<boolean> => {
    // 「內容」: the question, the hidden record and the offline check live in lib/contentTab, which loads only here.
    if (tab.kind === "content") {
      const hidden = { layout: CONTENT_LAYOUT, name: "Content", pin_order: tabs.length, ...tab.view, layout_config: { ...tab.view?.layout_config, hidden: true } };
      const warning = await publicWarning([...views.filter((view) => view !== tab.view), hidden]);
      const hid = await run(() => import("../../lib/contentTab").then((mod) => mod.hideContentTab({
        owner, record: tab.view, takenNames, pinOrder: tabs.length, online, confirm: confirmDialog, afterConfirm, warning: warning?.message,
      })));
      return hid === true;
    }
    // A view or the whiteboard that stood in front of 「手寫」 can be what kept its pages private.
    const left = views.filter((view) => view !== tab.view);
    // The whiteboard is hidden, not removed: its record stays (or is made), and says so.
    const warning = await publicWarning(tab.kind === "canvas"
      ? [...left, { ...tab.view, layout: "canvas", layout_config: { ...tab.view?.layout_config, hidden: true } }]
      : left);
    const message = tab.kind === "canvas"
      ? t("Remove the “{name}” tab? The board and its cards stay; only the tab goes.", { name: tab.name })
      : t("Delete the view “{name}”? The notes stay; only this way of showing them goes.", { name: tab.name });
    const ok = await confirmDialog([message, warning?.message].filter(Boolean).join(" "), { confirmLabel: tab.kind === "view" ? t("Delete") : t("Remove"), danger: true });
    if (!ok) return false;
    afterConfirm?.();
    await run(async () => {
      if (tab.kind === "canvas") {
        if (tab.view) await viewWriter.update(owner, tab.view.id, { layout_config_patch: { hidden: true } });
        else await storeWhiteboard({ layout_config: { hidden: true } });
        // A hidden tab takes its board off "Appears on canvases" (its cards stay).
        if (owner.kind === "node") await canvasWriter.setListed(owner.id, false);
      } else if (tab.view) {
        await viewWriter.remove(owner, tab.view.id);
      }
    });
    return true;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- storeWhiteboard only reads values already listed
  }, [owner, run, t, takenNames, tabs, views, online, publicWarning]);

  /** Drop `tab` at `index` among the tabs. 「內容」 leaving the front for the first time makes its record first (lib/contentTab:
   *  that needs the server); without it nothing moves, so the row never shows an order half written. */
  const move = useCallback(async (tab: ViewTab, index: number) => {
    const changes = reorderTabs(tabs, tab.key, index);
    if (changes.length === 0) return;
    const content = changes.find(({ tab: moved }) => isUnstoredContent(moved));
    const placed = new Map(changes.flatMap(({ tab: moved, pinOrder }) => (moved.view ? [[moved.view.id, pinOrder] as const] : [])));
    const after: Array<Partial<SavedView>> = views.map((view) => ({ ...view, pin_order: placed.get(view.id) ?? view.pin_order }));
    for (const { tab: moved, pinOrder } of changes) {
      if (!moved.view) after.push({ layout: moved.kind === "content" ? CONTENT_LAYOUT : "canvas", name: moved.kind === "content" ? "Content" : "Canvas", pin_order: pinOrder });
    }
    const warning = await publicWarning(after);
    if (warning && !(await confirmDialog(warning.message, { confirmLabel: warning.moveLabel }))) return;
    await run(async () => {
      if (content) {
        const placed = await import("../../lib/contentTab").then((mod) => mod.placeContentTab({ owner, takenNames, pinOrder: content.pinOrder, online }));
        if (!placed) return;
      }
      for (const { tab: moved, pinOrder } of changes) {
        if (moved === content?.tab) continue;
        if (moved.view) await viewWriter.update(owner, moved.view.id, { pin_order: pinOrder });
        else await storeWhiteboard({ pin_order: pinOrder });
      }
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- storeWhiteboard only reads values already listed
  }, [owner, run, tabs, views, takenNames, online, publicWarning]);

  /** 「Make a variation…」: a copy of a view's settings, last among the tabs like any new one (the server places it: a
   *  copy put in front could be what the published site shows), named as the original is (a free name; the settings
   *  rename it once they change what sets it apart). Resolves to the new view's id; null when refused. */
  const duplicate = useCallback(async (tab: ViewTab): Promise<string | null> => {
    const source = tab.view;
    if (!source || tab.kind !== "view") return null;
    return create({
      name: freeViewName(source.name, takenNames), layout: source.layout, filters: source.filters, sorts: source.sorts,
      group_by: source.group_by, visible_fields: source.visible_fields, layout_config: source.layout_config,
    });
  }, [create, takenNames]);

  return { busy, whileBusy, takenNames, create, addWhiteboard, addContent, rename, remove, move, duplicate };
}
