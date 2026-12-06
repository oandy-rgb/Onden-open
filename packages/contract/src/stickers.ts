// A person's stickers (backend services/stickers.ts, /api/stickers).
// Pure types: the app imports them with `import type`, so nothing here may run.

/** A sticker as /api/stickers answers it. `content` is @onden/markdown/ink StickerContent (pictures named by the hash of their stored bytes);
 *  `deleted_at` is set while it is in 「最近刪除的貼紙」. */
export type Sticker = {
  id: string;
  name: string;
  set_name: string;
  content: {
    v: number;
    box: { w: number; h: number };
    ink: { strokes: unknown[]; shapes: unknown[] };
    texts: unknown[];
    images: Array<{ x: number; y: number; w: number; h: number; hash: string; type: string; alt: string }>;
  };
  source: string;
  author: string;
  licence: string;
  favourite: boolean;
  deleted_at: string | null;
  created_at: string;
};
