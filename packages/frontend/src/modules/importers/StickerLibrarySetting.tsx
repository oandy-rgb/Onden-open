// 「匯入貼紙庫」 in Your Data › Import: choose or drop a `.excalidrawlib` file; the preview and the import are StickerLibraryDialog.
import { useRef, useState } from "react";
import { useT } from "../../lib/i18n";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { useStickerFileDrop } from "../../hooks/useStickerFileDrop";
import { Button, FileInput } from "../../components/ui";
import { DataRow } from "../../settings/DataRow";
import "./StickerLibraryDialog.css";

const StickerLibraryDialog = lazyWithReload(() => import("./StickerLibraryDialog"), { floats: true });

export default function StickerLibrarySetting() {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const drop = useStickerFileDrop(setFile);
  return (
    <div {...drop.handlers} data-sticker-library-drop data-over={drop.over || undefined}>
      <DataRow
        opens
        title={t("Import a sticker library")}
        hint={t("Excalidraw library files (.excalidrawlib). Choose one or drop it here.")}
        action={<Button variant="secondary" onClick={() => input.current?.click()}>{t("Choose file…")}</Button>}
      />
      <FileInput ref={input} hidden accept=".excalidrawlib" aria-label={t("Sticker library file")}
        onChange={(e) => { const chosen = e.target.files?.[0]; e.target.value = ""; if (chosen) setFile(chosen); }} />
      {file && <StickerLibraryDialog file={file} onClose={() => setFile(null)} onChanged={() => undefined} />}
    </div>
  );
}
