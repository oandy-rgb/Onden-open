// 「匯入貼紙庫」: a chosen `.excalidrawlib` file as a preview — every item drawn, the set's name, what cannot be taken over and why, which to take and
// what the person knows about its licence — then one write (lib/data stickerWriter.importSet; History undoes it as one step). The file is read by
// excalidrawLibrary.ts; a file that is too large, damaged or something else gets a plain sentence and nothing is written. Loaded when a file is chosen
// (the sticker panel, Settings › 資料 › 匯入).
import { memo, useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { cutToCodePoints } from "@onden/markdown";
import { STICKER_IMPORT_LIMITS, STICKER_LIMITS, stickerNameLength } from "@onden/markdown/ink";
import type { StickerImportResult, StickerImportState } from "@onden/contract";
import { addToast } from "../../lib/appStore";
import { reads, stickerWriter } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { stickerThumbUrl } from "../../lib/ink";
import { showStickerSetNext } from "../../lib/stickerPanelRequest";
import { untitledTitle } from "../../lib/noteLabel";
import { classNames } from "../../lib/utils";
import { useAppSchemeMode } from "../../hooks/useAppSchemeMode";
import { Button, Checkbox, Img, Modal, Pressable, Select, TextField } from "../../components/ui";
import { readStickerLibrary, TOO_BIG, TOO_MUCH, type LibraryItem, type LibraryProblem, type LibraryRead } from "./excalidrawLibrary";
import "./StickerLibraryDialog.css";

type Props = {
  file: File;
  onClose: () => void;
  /** The stickers are in (or queued), or an import was put away again: whoever lists stickers reads them again. */
  onChanged: () => void;
  /** Where to say what was imported, with its undo: the sticker panel shows it inside itself (a toast would sit under the panel). Without it, a toast. */
  onImported?: (message: string, undo: (() => void) | null) => void;
};

type Read = Extract<LibraryRead, { ok: true }>;
type Loaded = { read: Read; states: Map<string, StickerImportState> };
type Failure = LibraryProblem | "file-too-large" | "unreadable-file";

type TileProps = { item: LibraryItem; on: boolean; state: StickerImportState; dark: boolean; disabled: boolean; onToggle: (key: string) => void };

/** One item of the preview. Memoised, and its picture drawn once: a library has hundreds, and typing a name must not redraw them. */
const Tile = memo(function Tile({ item, on, state, dark, disabled, onToggle }: TileProps) {
  const t = useT();
  const thumb = useMemo(() => stickerThumbUrl(item.content, dark), [item, dark]);
  const label = item.name || untitledTitle();
  return (
    <Pressable type="button" className={classNames("sticker-tile", on && "sticker-tile--picked")} aria-pressed={on} title={label}
      disabled={disabled} onClick={() => onToggle(item.key)} data-sticker-import-item>
      <span className="sticker-tile-art">{thumb && <Img src={thumb} alt="" loading="lazy" draggable={false} />}</span>
      <span className="sticker-tile-name">{label}</span>
      {state !== "new" && <span className="sticker-import-state">{state === "live" ? t("Already here") : t("Recently deleted")}</span>}
    </Pressable>
  );
});

export default function StickerLibraryDialog({ file, onClose, onChanged, onImported }: Props) {
  const t = useT();
  const dark = useAppSchemeMode() === "dark";
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [setName, setSetName] = useState("");
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [licence, setLicence] = useState<"mit" | "own" | "unknown">("unknown");
  const [author, setAuthor] = useState("");
  const [putBack, setPutBack] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void (async () => {
      if (file.size > STICKER_IMPORT_LIMITS.fileBytes) { setFailure("file-too-large"); return; }
      let read: LibraryRead;
      try { read = readStickerLibrary(await file.text(), file.name); }
      catch { if (current) setFailure("unreadable-file"); return; }
      if (!current) return;
      if (!read.ok) { setFailure(read.problem); return; }
      const keys = read.items.map((item) => item.key);
      // Which are here already needs the server; without it the preview shows them all as new and the import still adds nothing twice.
      const states = await reads.stickers.importStates(read.library, keys).catch(() => [] as StickerImportState[]);
      if (!current) return;
      setSetName(read.setName);
      setLoaded({ read, states: new Map(keys.map((key, i) => [key, states[i] ?? "new"])) });
    })();
    return () => { current = false; };
  }, [file]);

  const problemWords: Record<Failure, string> = {
    "file-too-large": t("This file is too large (over {mb} MB). Nothing was imported.", { mb: STICKER_IMPORT_LIMITS.fileBytes / (1024 * 1024) }),
    "unreadable-file": t("The file could not be read. Nothing was imported."),
    damaged: t("This file is damaged and could not be read. Nothing was imported."),
    "not-a-library": t("This is not an Excalidraw sticker library. Nothing was imported."),
    empty: t("This library has nothing in it."),
    "too-many": t("This library has more than {n} items. Nothing was imported.", { n: STICKER_IMPORT_LIMITS.items }),
  };
  /** Why something was left out or changed, for a library (the drawing import's reasons speak of a drawing). */
  const reasonWords = (reason: string): string =>
    reason === "the picture's data is not in the drawing" ? t("pictures are left out: a library file does not carry them")
      : reason === "this shape isn't converted to handwriting (kept in the original drawing)" ? t("a kind of shape that cannot become handwriting was left out")
        : reason === TOO_BIG ? t("too big to be a sticker")
          : reason === TOO_MUCH ? t("too much in one library to take at once")
          : reason === "this item is damaged" ? t("this item is damaged")
            : t(reason);

  const usable = useMemo(() => loaded?.read.items.filter((item): item is LibraryItem & { content: NonNullable<LibraryItem["content"]> } => item.content !== null) ?? [], [loaded]);
  const stateOf = (key: string) => loaded?.states.get(key) ?? "new";
  const chosen = useMemo(() => usable.filter((item) => !left.has(item.key)), [usable, left]);
  const adding = chosen.filter((item) => stateOf(item.key) === "new").length;
  const deleted = chosen.filter((item) => stateOf(item.key) === "deleted").length;
  const nothingNew = chosen.length > 0 && adding === 0 && !(putBack && deleted > 0);
  const bytes = useMemo(() => new Map(usable.map((item) => [item.key, new TextEncoder().encode(JSON.stringify(item.content)).length])), [usable]);
  const tooMuch = chosen.reduce((sum, item) => sum + (bytes.get(item.key) ?? 0), 0) > STICKER_IMPORT_LIMITS.totalBytes;
  const tooLong = stickerNameLength(setName.trim()) > STICKER_LIMITS.nameChars || stickerNameLength(author.trim()) > STICKER_LIMITS.nameChars;
  /** One line per reason, with how many items it happened to. */
  const leftOut = useMemo(() => {
    const items = new Map<string, number>();
    for (const item of loaded?.read.items ?? []) for (const reason of new Set(item.skipped.map((s) => s.reason))) items.set(reason, (items.get(reason) ?? 0) + 1);
    return [...items];
  }, [loaded]);
  const dropped = (loaded?.read.items.length ?? 0) - usable.length;

  const toggle = useCallback((key: string) => setLeft((now) => { const next = new Set(now); if (!next.delete(key)) next.add(key); return next; }), []);

  const tell = (result: StickerImportResult, name: string) => {
    const set = name || t("Unsorted");
    const count = result.added + result.put_back;
    if (count === 0) { addToast(t("These stickers were imported before, so nothing was added."), "info"); return; }
    const eventId = result.event_id;
    const message = t("{n} stickers imported into “{set}”.", { n: count, set });
    const undo = eventId ? () => { void stickerWriter.undoImport(eventId).then(onChanged, () => undefined); } : null;
    if (onImported) onImported(message, undo);
    else addToast(message, "success", undo ? { label: t("Undo"), onClick: undo } : undefined);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!loaded || busy || tooLong || tooMuch || chosen.length === 0 || nothingNew) return;
    setBusy(true);
    try {
      const written = await stickerWriter.importSet({
        setName: setName.split("\u0000").join(""), library: loaded.read.library, file: cutToCodePoints(file.name, STICKER_IMPORT_LIMITS.sourceChars), licence, author: author.split("\u0000").join(""), putBack,
        items: chosen.map((item) => ({ key: item.key, name: item.name, ...(item.created === undefined ? {} : { created: item.created }), content: item.content })),
      });
      showStickerSetNext(setName.trim());
      if (written.status !== "accepted") addToast(t("It will be imported once you are online."), "info");
      // a resend of an import already made answers without the counts
      else if (typeof written.value?.added === "number") tell(written.value, setName.trim());
      onChanged();
      onClose();
    } catch {
      setBusy(false); // the data layer has said why; the choices stay
    }
  };

  return (
    <Modal label={t("Import a sticker library")} className="confirm-dialog-backdrop" busy={busy} onClose={onClose}>
      <form className="confirm-dialog sticker-import ui-surface--modal" data-testid="sticker-import-dialog" onSubmit={(e) => void submit(e)}>
        <h3 className="confirm-dialog-title">{t("Import a sticker library")}</h3>
        {failure ? <p className="confirm-dialog-message" role="alert" data-sticker-import-problem>{problemWords[failure]}</p>
          : !loaded ? <p className="confirm-dialog-message" role="status">{t("Reading files…")}</p>
            : (
              <div className="sticker-import-body">
                <label className="confirm-dialog-message sticker-import-field">
                  <span>{t("Sticker set")}</span>
                  <TextField value={setName} placeholder={t("Unsorted")} onChange={(e) => setSetName(e.target.value)} disabled={busy} data-sticker-import-set />
                </label>
                <div className="sticker-import-pick">
                  <span className="confirm-dialog-message" aria-live="polite">{t("{n} selected", { n: chosen.length })}</span>
                  <Button size="sm" disabled={busy} onClick={() => setLeft(chosen.length === usable.length ? new Set(usable.map((item) => item.key)) : new Set())}>
                    {chosen.length === usable.length ? t("Select none") : t("Select all")}
                  </Button>
                </div>
                <div className="sticker-grid sticker-import-grid">
                  {usable.map((item) => <Tile key={item.key} item={item} on={!left.has(item.key)} state={stateOf(item.key)} dark={dark} disabled={busy} onToggle={toggle} />)}
                </div>
                {(leftOut.length > 0 || dropped > 0) && (
                  <div className="confirm-dialog-message" data-sticker-import-leftout>
                    <p className="sticker-import-heading">{t("What cannot be taken over as it is")}</p>
                    <ul>
                      {dropped > 0 && <li>{t("{n} items have nothing that can become a sticker and are not imported.", { n: dropped })}</li>}
                      {leftOut.map(([reason, n]) => <li key={reason}>{t("{n} items: {reason}", { n, reason: reasonWords(reason) })}</li>)}
                    </ul>
                  </div>
                )}
                {deleted > 0 && (
                  <label className="confirm-dialog-check confirm-dialog-message">
                    <Checkbox checked={putBack} onChange={(e) => setPutBack(e.target.checked)} disabled={busy} />
                    <span>{t("Put back the {n} in recently deleted", { n: deleted })}</span>
                  </label>
                )}
                <label className="confirm-dialog-message sticker-import-field">
                  <span>{t("Licence")}</span>
                  <Select value={licence} onChange={(e) => setLicence(e.target.value as typeof licence)} disabled={busy} data-sticker-import-licence>
                    <option value="unknown">{t("I don't know")}</option>
                    <option value="mit">{t("From the Excalidraw community libraries (MIT)")}</option>
                    <option value="own">{t("I made these")}</option>
                  </Select>
                </label>
                <label className="confirm-dialog-message sticker-import-field">
                  <span>{t("Author (leave empty if you don't know)")}</span>
                  <TextField value={author} onChange={(e) => setAuthor(e.target.value)} disabled={busy} />
                </label>
                <p className="sticker-import-note">{t("A library file does not say who made it or under what licence. This only keeps what you tell it; check before you publish someone else's drawings.")}</p>
              </div>
            )}
        {tooLong && <p className="confirm-dialog-message" role="alert">{t("A name can be at most {n} characters.", { n: STICKER_LIMITS.nameChars })}</p>}
        {tooMuch && <p className="confirm-dialog-message" role="alert">{t("That is too much at once. Choose fewer stickers.")}</p>}
        {loaded && nothingNew && <p className="confirm-dialog-message" role="status" data-sticker-import-nothing>{deleted > 0 ? t("These stickers are in recently deleted. Tick the box above to bring them back.") : t("These stickers were imported before, so there is nothing to add.")}</p>}
        <div className="confirm-dialog-actions">
          <Button variant="secondary" type="button" onClick={onClose} disabled={busy}>{failure ? t("Close") : t("Cancel")}</Button>
          {loaded && <Button variant="primary" type="submit" disabled={busy || tooLong || tooMuch || chosen.length === 0 || nothingNew}>
            {busy ? t("Saving…") : t("Import {n} stickers", { n: adding + (putBack ? deleted : 0) })}
          </Button>}
        </div>
      </form>
    </Modal>
  );
}
