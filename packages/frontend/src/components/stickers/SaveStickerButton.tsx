// The 「存成貼紙」 button beside 「複製」 on a selection frame (the bar under a handwriting page's frame, under a board's ink selection). `take` gives what the frame holds
// as the copy would; the dialog (and its data code) loads on the first press.
import { Suspense, useState } from "react";
import { useT } from "../../lib/i18n";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { stickerContentOf, type InkClip, type PageClipLayers } from "../../lib/ink";
import type { StickerDraft } from "../../lib/data";
import { Pressable } from "../ui";

const SaveStickerDialog = lazyWithReload(() => import("./SaveStickerDialog"));

type Props = {
  /** What the frame holds now (null: nothing, the caller has said so). */
  take: () => { ink: InkClip | null; layers?: PageClipLayers | null } | null;
  disabled?: boolean;
  /** The look of the bar it sits in (its buttons are words). */
  className: string;
};

export default function SaveStickerButton({ take, disabled, className }: Props) {
  const t = useT();
  const [content, setContent] = useState<StickerDraft["content"] | null>(null);
  const label = t("Save as sticker");
  const open = () => {
    const clip = take();
    const sticker = clip && stickerContentOf(clip);
    if (sticker) setContent(sticker as StickerDraft["content"]);
  };
  return (
    <>
      <Pressable type="button" className={className} data-save-sticker disabled={disabled} onClick={open}>{label}</Pressable>
      {content && (
        <Suspense fallback={null}>
          <SaveStickerDialog content={content} onClose={() => setContent(null)} />
        </Suspense>
      )}
    </>
  );
}
