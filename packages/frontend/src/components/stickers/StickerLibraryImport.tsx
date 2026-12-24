// The sticker panel's way into importing a library file: the header button, the drop on the panel and the preview dialog (the importers module's,
// reached through modules/index). After an import the panel reads the list again and shows the set that was imported.
import { Suspense, useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import { takeStickerSetToShow } from "../../lib/stickerPanelRequest";
import { useStickerFileDrop } from "../../hooks/useStickerFileDrop";
import { StickerLibraryDialog } from "../../modules";
import { Button, FileInput } from "../ui";

export function useStickerLibraryImport(showSet: (setName: string) => void, reload: () => Promise<void>) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [imported, setImported] = useState<{ message: string; undo: (() => void) | null } | null>(null);
  const choose = (chosen: File) => { setImported(null); setFile(chosen); };
  const drop = useStickerFileDrop(choose);
  const changed = () => {
    void reload().then(() => { const set = takeStickerSetToShow(); if (set !== null) showSet(set); });
  };
  const button = (
    <>
      <Button ref={opener} variant="ghost" onClick={() => input.current?.click()} data-sticker-import>{t("Import…")}</Button>
      <FileInput ref={input} hidden accept=".excalidrawlib" aria-label={t("Sticker library file")}
        onChange={(e) => { const chosen = e.target.files?.[0]; e.target.value = ""; if (chosen) choose(chosen); }} />
    </>
  );
  // What the last import did, with its undo (History's one step), until it is used or the panel closes.
  const notice = imported && (
    <div className="sticker-notice" role="status" data-sticker-imported>
      <span>{imported.message}</span>
      {imported.undo && <Button size="sm" onClick={() => { imported.undo?.(); setImported(null); }}>{t("Undo")}</Button>}
    </div>
  );
  const tell = (message: string, undo: (() => void) | null) => setImported({ message, undo });
  // The dialog cannot give focus back itself: the panel was hidden behind it and is remounted as it closes. Once it is back, focus its button.
  const close = () => { setFile(null); setTimeout(() => opener.current?.focus(), 50); };
  return { button, drop, file, close, changed, tell, notice, busy: file !== null };
}

export default function StickerLibraryImport({ file, close, changed, tell }: ReturnType<typeof useStickerLibraryImport>) {
  return file && <Suspense fallback={null}><StickerLibraryDialog file={file} onClose={close} onChanged={changed} onImported={tell} /></Suspense>;
}
