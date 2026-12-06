import { useEffect, useState } from "react";

/** How long typing must pause before what is read from the note's text (beside the editor) is read again. */
export const SETTLE_MS = 400;

/** `text` as of the last pause in typing: what panes beside the editor derive things from (the outline, the `@ai`
 *  cards), so a key costs the editor's own work and not a re-read of the whole note by each of them (issue #2391: a
 *  600k-character note). One place for that wait, instead of a debounce in each reader. Another note's text (`key`
 *  changed) is passed through at once, so a pane never shows the previous note's. The editor itself and saving read
 *  the live text, never this. */
export function useSettledText(text: string, key: string | null, ms = SETTLE_MS): string {
  const [settled, setSettled] = useState({ text, key });
  useEffect(() => {
    if (settled.text === text && settled.key === key) return;
    if (settled.key !== key) { setSettled({ text, key }); return; }
    const timer = setTimeout(() => setSettled({ text, key }), ms);
    return () => clearTimeout(timer);
  }, [text, key, ms, settled]);
  return settled.key === key ? settled.text : text;
}
