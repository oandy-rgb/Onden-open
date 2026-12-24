// A place a sticker library file can be dropped on (the sticker panel, Settings › 資料 › 匯入): handlers that take a dragged file and only a file
// (dragging text or a note is left to whoever owns it), and whether one is over it now.
import { useState, type DragEvent } from "react";

const carriesFile = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

export function useStickerFileDrop(take: (file: File) => void) {
  const [over, setOver] = useState(false);
  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent) => { if (!carriesFile(e)) return; e.preventDefault(); e.stopPropagation(); setOver(true); },
      onDragLeave: (e: DragEvent) => { if (!(e.currentTarget as Node).contains(e.relatedTarget as Node | null)) setOver(false); },
      onDrop: (e: DragEvent) => {
        if (!carriesFile(e)) return;
        e.preventDefault(); e.stopPropagation(); setOver(false);
        const file = e.dataTransfer.files[0];
        if (file) take(file);
      },
    },
  };
}
