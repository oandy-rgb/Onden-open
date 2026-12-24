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

/** Where one item of a library file stands: not here, a sticker already, or in 「最近刪除的貼紙」. */
export type StickerImportState = "new" | "live" | "deleted";
/** GET /api/stickers/import?library=: the keys of that library's items this person has, live and in 「最近刪除的貼紙」. */
export type StickerImportedKeys = { live: string[]; deleted: string[] };
/** POST /api/stickers/import: what one import did. `already` and `in_deleted` were left as they were; `event_id` names it in History (null: nothing was written). */
export type StickerImportResult = { added: number; already: number; in_deleted: number; put_back: number; event_id: string | null };
