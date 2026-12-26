import { ArrowDown, ArrowUp, GripVertical, Lock, MinusCircle, MoreHorizontal, Plus, PlusCircle, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useShellNavigation } from "../hooks/useShellNavigation";
import { moveDestination, splitAroundCapture } from "../lib/navLayout";
import { useT } from "../lib/i18n";
import { classNames } from "../lib/utils";
import { isImeComposing } from "../lib/keys";
import { Button, Modal, Pressable } from "./ui";
import { groupDestinations, type NavDestination } from "../hooks/shellNavigation";
import "./NavLayoutEditor.css";
import { elementAtPoint } from "../lib/documentAccess";
import { capturePointer } from "../lib/pointerDrag";

// Editing a bar: BarLists (the lists, also the editor toolbars'), NavEditor and NavBarPreview (Settings › 導覽列, the only editing
// screen for the navigation; the phone's 更多 › 編輯 opens it) and the full-bar swap question the
// phone's pin menus also ask. The long press that opens a pin menu is hooks/useLongPress.

/** Drag a row by its handle; rows carry `data-reorder-index` (their place in
 *  the drawn list). Drops call `onDrop(id, index)`: before the row at
 *  `index`, as lib/navLayout placeDestination counts. */
export function useDragReorder(onDrop: (id: string, index: number) => void, onTap: (id: string) => void) {
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null);
  // A press that never left its row is a tap (click follows pointerup), not a drop.
  const moved = useRef(false);
  const overFrom = (event: PointerEvent): number | null => {
    const row = elementAtPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-reorder-index]");
    if (!row) return null;
    const box = row.getBoundingClientRect();
    return Number(row.dataset.reorderIndex) + (event.clientY > box.top + box.height / 2 ? 1 : 0);
  };
  const handle = (id: string, index: number) => ({
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      event.preventDefault();
      capturePointer(event.currentTarget, event.pointerId);
      moved.current = false;
      setDrag({ id, over: index });
    },
    onPointerMove: (event: PointerEvent) => {
      if (drag?.id !== id) return;
      const over = overFrom(event);
      if (over !== null && over !== drag.over) { moved.current = true; setDrag({ id, over }); }
    },
    onPointerUp: () => { if (drag?.id === id) { setDrag(null); if (moved.current) onDrop(id, drag.over); } },
    onPointerCancel: () => setDrag(null),
    onClick: () => { if (!moved.current) onTap(id); moved.current = false; },
  });
  return { drag, handle };
}

/** One row of a bar's lists. */
type BarRow = {
  id: string; name: string; Icon: LucideIcon;
  /** A word beside the name (「在更多裡」). */
  note?: string;
  /** Always in its place: drawn with a lock, no controls. */
  fixed?: boolean;
  /** Where a drop on this row counts from (`onDrop`); none: not a drop target. */
  dropRow?: number;
};

/** A bar's lists, in one card: 「在列上」 (in order), 「在「更多」裡」 and, where the
 *  bar has one, a list of what sits past it (`beyond`), moved between with ⊖ / ⊕; 「恢復預設」 closes it. Reordering: drag the handle, or tap /
 *  focus the handle to show 上移 / 下移 on that row (arrow keys on the handle work
 *  too). The navigation bar and both editor toolbars are edited with this; what a
 *  change means is the caller's (lib/navLayout, lib/toolbarLayout). */
export function BarLists({ title, label, shown, endDropRow, beyond, more, canMove, onMove, onDrop, onRemove, onAdd, removeLabel, addLabel, isDefault, onReset, testId }: {
  /** The heading over the card, where a page holds more than one. */
  title?: string;
  /** The accessible name of the bar's list. */
  label: string;
  shown: readonly BarRow[];
  /** The drop row past the last entry; none: the list ends with a fixed row. */
  endDropRow?: number;
  /** Entries in order past what `shown` holds (the phone's editor: what only the
   *  computer's bar holds). ⊕ brings one onto the bar, ⊖ takes it off both. */
  beyond?: { title: string; rows: readonly BarRow[]; endDropRow: number; onRemove: (id: string) => void; removeLabel: (name: string) => string };
  more: readonly BarRow[];
  canMove: (id: string, delta: -1 | 1) => boolean;
  onMove: (id: string, delta: -1 | 1) => void;
  onDrop: (id: string, row: number) => void;
  onRemove: (id: string) => void;
  onAdd: (id: string) => void;
  removeLabel: (name: string) => string;
  addLabel: (name: string) => string;
  isDefault: boolean;
  onReset: () => void;
  testId: string;
}) {
  const t = useT();
  const [selected, setSelected] = useState<string | null>(null);
  const { drag, handle } = useDragReorder(onDrop, (id) => setSelected((current) => current === id ? null : id));
  // A row that moved keeps the focus that was on it (its button is drawn anew, or disabled at the end of the list)
  // and the status line says where it landed, read after the change is drawn: a full phone bar asks
  // which entry to give up instead (NavSwapDialog), and that question takes the focus.
  const section = useRef<HTMLElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  // `before` is what was drawn when the change was asked for: a render that still shows it (an effect of an earlier render
  // that had not run yet, anything else redrawing the editor) leaves the request waiting.
  const drawn = [shown, beyond?.rows ?? [], more].map((rows) => rows.map((entry) => entry.id).join()).join("|");
  const follow = useRef<{ id: string; control: string; before: string; added?: { from: string } } | null>(null);
  useEffect(() => {
    const wanted = follow.current;
    if (!wanted || wanted.before === drawn) return;
    const row = section.current?.querySelector<HTMLElement>(`li[data-destination="${CSS.escape(wanted.id)}"]`);
    const list = row?.parentElement?.dataset.list;
    // ⊕ not carried out yet: a full bar asks first (NavSwapDialog, which holds the focus). Follow the row when it moves.
    if (wanted.added && list === wanted.added.from) return;
    follow.current = null;
    const control = row?.querySelector<HTMLButtonElement>(wanted.control);
    (control && !control.disabled ? control : row?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
    const place = movable.findIndex((entry) => entry.id === wanted.id);
    const name = [...shown, ...(beyond?.rows ?? []), ...more].find((entry) => entry.id === wanted.id)?.name ?? "";
    // Past the bar, a reorder or 「only the computer's bar」 has a place to say; ⊖ to there just left the bar.
    const past = list === "beyond" && wanted.control !== "[data-control='add']";
    if (status.current) {
      status.current.textContent = place >= 0 ? t("“{name}” is now {place} of {count} on the bar", { name, place: place + 1, count: movable.length })
        : past ? t("“{name}” is now {place} of {count} in “{list}”", { name, place: beyond!.rows.findIndex((entry) => entry.id === wanted.id) + 1, count: beyond!.rows.length, list: beyond!.title })
        : t("“{name}” is in More", { name });
    }
  });
  const move = (id: string, delta: -1 | 1, control: string) => {
    follow.current = { id, control, before: drawn };
    onMove(id, delta);
  };
  const keys = (id: string) => (event: KeyboardEvent) => {
    if (isImeComposing(event)) return;
    const delta = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!delta) return;
    event.preventDefault();
    if (canMove(id, delta)) move(id, delta, ".nav-reorder-handle");
  };
  // After ⊖ the focus goes to the ⊕ that takes it back.
  const remove = (id: string, act: (id: string) => void) => {
    follow.current = { id, control: "[data-control='add']", before: drawn };
    act(id);
  };
  const add = (id: string, from: "beyond" | "more") => {
    follow.current = { id, control: ".nav-reorder-handle", before: drawn, added: { from } };
    onAdd(id);
    setSelected(id);
  };
  const addButton = (id: string, name: string, from: "beyond" | "more") => (
    <Button variant="icon" size="sm" data-control="add" aria-label={addLabel(name)} onClick={() => add(id, from)}><PlusCircle size={16} /></Button>
  );
  const movable = shown.filter((row) => !row.fixed);
  const target = (row: number | undefined, id?: string) => !!drag && row !== undefined && drag.over === row && drag.id !== id;
  /** A row with a place: its handle, 上移 / 下移 once tapped, and ⊖ (with ⊕ before it past the bar). */
  const placed = ({ id, name, Icon, note, dropRow }: BarRow, list: "bar" | "beyond") => (
    <li key={id} data-destination={id} data-reorder-index={dropRow}
      className={classNames("nav-reorder-row", drag?.id === id && "is-dragging", target(dropRow, id) && "is-drop-target")}>
      <Pressable type="button" className="nav-reorder-handle" aria-label={t("Reorder “{name}”", { name })} aria-expanded={selected === id}
        title={t("Drag, or use the arrow keys")} {...handle(id, dropRow ?? 0)} onKeyDown={keys(id)}>
        <GripVertical size={16} aria-hidden="true" />
      </Pressable>
      <Icon size={20} aria-hidden="true" className="nav-reorder-icon" />
      <span className="nav-reorder-label phone-list-text">{name}</span>
      {note && <span className="nav-reorder-note">{note}</span>}
      <span className="nav-reorder-actions">
        {selected === id && <>
          <Button variant="icon" size="sm" aria-label={t("Move “{name}” up", { name })}
            disabled={(list === "bar" && movable[0]?.id === id) || !canMove(id, -1)} onClick={() => move(id, -1, "button[data-step='up']")} data-step="up"><ArrowUp size={16} /></Button>
          <Button variant="icon" size="sm" aria-label={t("Move “{name}” down", { name })}
            disabled={(list === "bar" && movable.at(-1)?.id === id) || !canMove(id, 1)} onClick={() => move(id, 1, "button[data-step='down']")} data-step="down"><ArrowDown size={16} /></Button>
        </>}
        {list === "beyond" && addButton(id, name, "beyond")}
        <Button variant="icon" size="sm" aria-label={(list === "beyond" ? beyond!.removeLabel : removeLabel)(name)}
          onClick={() => remove(id, list === "beyond" ? beyond!.onRemove : onRemove)}><MinusCircle size={16} /></Button>
      </span>
    </li>
  );
  return (
    <section ref={section} className="settings-section bar-lists" data-testid={testId}>
      {title && <h4 className="settings-section-title phone-small-label">{title}</h4>}
      <div className="settings-card">
        <div>
          <h5 className="bar-lists-title phone-small-label">{t("On the bar")}</h5>
          <ul className="nav-reorder-list" data-list="bar" aria-label={label}>
            {shown.map((row) => row.fixed ? (
              <li key={row.id} data-destination={row.id} data-reorder-index={row.dropRow}
                className={classNames("nav-reorder-row nav-reorder-row--fixed", target(row.dropRow) && "is-drop-target")}>
                <span className="nav-reorder-handle" aria-hidden="true"><Lock size={16} /></span>
                <row.Icon size={20} aria-hidden="true" className="nav-reorder-icon" />
                <span className="nav-reorder-label phone-list-text">{row.name}</span>
              </li>
            ) : placed(row, "bar"))}
            {drag && endDropRow !== undefined && <li className={classNames("nav-reorder-end", target(endDropRow) && "is-drop-target")} data-reorder-index={endDropRow} aria-hidden="true" />}
          </ul>
        </div>
        {beyond && beyond.rows.length > 0 && <div>
          <h5 className="bar-lists-title phone-small-label">{beyond.title}</h5>
          <ul className="nav-reorder-list" data-list="beyond" aria-label={beyond.title}>
            {beyond.rows.map((row) => placed(row, "beyond"))}
            {drag && <li className={classNames("nav-reorder-end", target(beyond.endDropRow) && "is-drop-target")} data-reorder-index={beyond.endDropRow} aria-hidden="true" />}
          </ul>
        </div>}
        {more.length > 0 && <div>
          <h5 className="bar-lists-title phone-small-label">{t("In More")}</h5>
          <ul className="nav-reorder-list" data-list="more" aria-label={t("In More")}>
            {more.map(({ id, name, Icon }) => (
              <li key={id} className="nav-reorder-row" data-destination={id}>
                <span className="nav-reorder-handle" aria-hidden="true" />
                <Icon size={20} aria-hidden="true" className="nav-reorder-icon" />
                <span className="nav-reorder-label phone-list-text">{name}</span>
                <span className="nav-reorder-actions">{addButton(id, name, "more")}</span>
              </li>
            ))}
          </ul>
        </div>}
        <div className="nav-editor-actions phone-control-text">
          <Button disabled={isDefault} onClick={onReset}>{t("Reset")}</Button>
        </div>
        <p ref={status} role="status" className="u-sr-only" />
      </div>
    </section>
  );
}

/** The shell the editor describes: the phone's bottom bar or the desktop's top
 *  bar (hooks/useIsMobile decides, as the app does). On the desktop, `folded`
 *  are the entries its bar folds into 「更多 ▾」 at the preview's width
 *  (AppNavigation `onFoldedChange`), so the list says what the preview shows. */
export type NavEditorShell = { shell: "phone" } | { shell: "desktop"; folded: readonly string[] };

/** The one nav editor (Settings › 導覽列), BarLists over lib/navLayout. On the
 *  phone the bar is the first `layout.phone` entries (at most PHONE_PIN_LIMIT).
 *  The entries only the computer's bar holds are in 「更多」 there and have their
 *  own list, so they can still be reordered and removed; ⊕ on a full bar asks
 *  which one to give up, or to pin to the computer's bar alone. On the desktop every pinned
 *  entry is in the bar, those folded into 「更多 ▾」 marked 「在更多裡」, and 更多
 *  closes the bar where it has something to hold. */
export function NavEditor(shellState: NavEditorShell = { shell: "phone" }) {
  const t = useT();
  const nav = useShellNavigation();
  const { layout, pinned } = nav;
  const [swapping, setSwapping] = useState<NavDestination | null>(null);
  const phone = shellState.shell === "phone";
  const surface = phone ? "phone" : "desktop";
  const folded = new Set(shellState.shell === "desktop" ? shellState.folded : []);
  const inBar = phone ? pinned.slice(0, layout.phone) : pinned;
  // In the order 更多 lists them.
  const rest = groupDestinations(nav.unpinned).flatMap((group) => group.destinations);
  const row = ({ id, label, Icon }: NavDestination): BarRow => ({ id, name: t(label), Icon });
  // The desktop does not draw the phone's cut: a drop up to its place joins the phone's bar, any later one stays after it.
  const shown: BarRow[] = [
    { ...row(nav.notes), fixed: true },
    ...inBar.map((destination, index) => ({ ...row(destination), dropRow: index, note: folded.has(destination.id) ? t("In More menu") : undefined })),
  ];
  // 更多 closes the bar: always on the phone; on the desktop only while it holds something, as AppNavigation draws it.
  if (phone || folded.size > 0 || nav.unpinned.length > 0) {
    shown.push({ id: "more", name: t("More"), Icon: MoreHorizontal, fixed: true, dropRow: phone ? layout.phone : undefined });
  }
  // A move within the phone's bar stays in it; past the cut it is a move of the whole list.
  const moveSurface = (id: string) => phone && inBar.some((d) => d.id === id) ? "phone" : "desktop";
  const add = (id: string) => {
    if ("full" in nav.pin(id, surface)) setSwapping(nav.candidates.find((d) => d.id === id) ?? null);
  };
  return (
    <div className="nav-editor" data-testid="nav-settings">
      <BarLists testId="bar-nav" label={t("Navigation bar")} shown={shown} endDropRow={phone ? undefined : pinned.length}
        // Drop rows count the phone's cut as a row (lib/navLayout placeDestination), which 更多 stands for.
        beyond={phone ? {
          title: t("Also on the computer’s bar"),
          rows: pinned.slice(inBar.length).map((destination, index) => ({ ...row(destination), dropRow: layout.phone + 1 + index })),
          endDropRow: pinned.length + 1,
          onRemove: (id) => nav.unpin(id, "desktop"),
          removeLabel: (name) => t("Remove “{name}” from the computer’s bar", { name }),
        } : undefined}
        more={rest.map(row)}
        canMove={(id, delta) => moveDestination(layout, id, delta, moveSurface(id)) !== layout}
        onMove={(id, delta) => nav.move(id, delta, moveSurface(id))}
        onDrop={(id, at) => nav.place(id, phone || at <= layout.phone ? at : at + 1)}
        onRemove={(id) => nav.unpin(id, surface)}
        onAdd={add}
        removeLabel={(name) => t("Remove “{name}” from the navigation bar", { name })}
        addLabel={(name) => t("Pin “{name}” to the navigation bar", { name })}
        isDefault={nav.isDefault} onReset={nav.reset} />
      {swapping && <NavSwapDialog incoming={swapping} bar={nav.phoneBar}
        onSwap={(out) => { nav.swap(swapping.id, out); setSwapping(null); }} onCancel={() => setSwapping(null)}
        onComputerOnly={pinned.some((d) => d.id === swapping.id) ? undefined : () => { nav.pin(swapping.id, "desktop"); setSwapping(null); }} />}
    </div>
  );
}

/** The navigation bar as the phone draws it (MobileNav): 筆記 and the pinned
 *  entries the bar has room for, the central ＋ capture where the bar puts it
 *  (lib/navLayout splitAroundCapture), then 更多. ＋ and 更多 are the bar's own:
 *  not buttons, not editable. Only what the phone's bar holds is drawn: the
 *  entries past its share are not the phone's. Settings › 導覽列 puts it above
 *  the lists so a change is seen where it lands. */
export function NavBarPreview() {
  const t = useT();
  const { notes, phoneBar } = useShellNavigation();
  const { left, right } = splitAroundCapture([notes, ...phoneBar]);
  const slot = ({ id, label, Icon }: NavDestination) => (
    <li key={id} className="nav-bar-preview-slot" data-destination={id}>
      <Icon size={20} aria-hidden="true" /><span>{t(label)}</span>
    </li>
  );
  return (
    <ul className="nav-bar-preview" aria-hidden="true">
      {left.map((destination) => slot(destination))}
      <li className="nav-bar-preview-slot nav-bar-preview-capture" data-destination="capture"><span className="nav-bar-preview-plus"><Plus size={16} /></span></li>
      {right.map((destination) => slot(destination))}
      <li className="nav-bar-preview-slot" data-destination="more"><MoreHorizontal size={20} /><span>{t("More")}</span></li>
    </ul>
  );
}

/** 「導覽列已滿，要換掉哪一個？」: the bar's entries to give up for `incoming`. */
export function NavSwapDialog({ incoming, bar, onSwap, onCancel, onComputerOnly }: {
  incoming: NavDestination;
  bar: readonly NavDestination[];
  onSwap: (out: string) => void;
  onCancel: () => void;
  /** Leave the phone's bar as it is and pin to the computer's bar (the editor offers it; the pin menus do not). */
  onComputerOnly?: () => void;
}) {
  const t = useT();
  return (
    <Modal label={t("The navigation bar is full. Which one should it replace?")} className="nav-swap-layer" onClose={onCancel}>
      <div className="nav-swap-card ui-surface--modal" data-incoming={incoming.id}>
        <h2 className="nav-swap-title">{t("The navigation bar is full. Which one should it replace?")}</h2>
        <p className="nav-swap-hint">{t("“{name}” takes its place; the one you pick moves to More.", { name: t(incoming.label) })}</p>
        <ul className="nav-swap-options">
          {bar.map(({ id, label, Icon }) => (
            <li key={id}>
              <Pressable type="button" className="nav-swap-option" data-destination={id} onClick={() => onSwap(id)}>
                <Icon size={20} aria-hidden="true" /><span>{t(label)}</span>
              </Pressable>
            </li>
          ))}
        </ul>
        <div className="nav-swap-actions">
          {onComputerOnly && <Button onClick={onComputerOnly}>{t("Only on the computer’s bar")}</Button>}
          <Button onClick={onCancel}>{t("Cancel")}</Button>
        </div>
      </div>
    </Modal>
  );
}
