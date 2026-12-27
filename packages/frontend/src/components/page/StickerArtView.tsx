// What a sticker looks like on screen (a placed one on a page, a thumbnail in the panel): its pictures as `<img>` under its lines, which are one SVG
// drawn by the shared renderer (@onden/markdown placedSticker). Two layers because an SVG shown as an image loads no other file. A sticker with a
// white edge (`edge`: its size on the page) has a third under both, and keeps its own colours on a dark page too: it is a piece of white paper.

import { ImageOff } from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { mediaSrc } from "@onden/markdown";
import { stickerArtSvg, stickerEdgePicture, type PictureCoverOf, type StickerArt } from "@onden/markdown/ink";
import { getApiBase } from "../../lib/api";
import { themedStrokeColor } from "../../lib/ink";
import { useStickerCovers } from "../../lib/stickerCover";
import { Img } from "../ui";
import "./StickerArtView.css";

const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;

export default function StickerArtView({ art, dark = false, edge }: { art: StickerArt; dark?: boolean; edge?: { w: number; h: number } }) {
  const lines = useMemo(() => {
    const drawn = art.ink.strokes.length + art.ink.shapes.length + art.texts.length > 0 || art.svg;
    return drawn ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(stickerArtSvg({ ...art, images: [] }, { color: (c) => themedStrokeColor(c, dark) }))}` : null;
  }, [art, dark]);
  const cover = useStickerCovers(art, edge !== undefined);
  const w = edge?.w, h = edge?.h;
  const white = useWhiteEdge(art, w, h, cover);
  return (
    // The art's own proportions, as large as fit: the same "meet" the SVG uses.
    <span className="sticker-art" style={{ "--sa-ratio": art.box.w / art.box.h } as CSSProperties}>
      <span className="sticker-art-box">
        {white && (
          <Img className="sticker-art-edge" src={white.src} alt="" draggable={false} loading="eager"
            style={{ "--sa-left": `${white.left * 100}%`, "--sa-top": `${white.top * 100}%`, "--sa-width": `${white.width * 100}%`, "--sa-height": `${white.height * 100}%` } as CSSProperties} />
        )}
        {art.images.map((picture, i) => <Picture key={i} picture={picture} box={art.box} />)}
        {lines && <Img className="sticker-art-lines" src={lines} alt="" draggable={false} loading="eager" />}
      </span>
    </span>
  );
}

/** Edges waiting to be worked out, a few per task: a page full of stickers shows at once and stays responsive, their edges following. */
const waiting: Array<() => void> = [];
function later(task: () => void): void {
  if (waiting.push(task) === 1) setTimeout(next);
}
function next(): void {
  const until = performance.now() + 40;
  do waiting.shift()?.(); while (waiting.length > 0 && performance.now() < until);
  if (waiting.length > 0) setTimeout(next);
}

/** The white edge of a sticker of `w` × `h` on the page; null without one. While it is worked out again (a resize) the last one stays, stretched. */
function useWhiteEdge(art: StickerArt, w: number | undefined, h: number | undefined, cover: PictureCoverOf) {
  const [drawn, setDrawn] = useState<ReturnType<typeof stickerEdgePicture> & { src?: string } | null>(null);
  useEffect(() => {
    if (w === undefined || h === undefined) return;
    let live = true;
    later(() => {
      if (!live) return;
      const edge = stickerEdgePicture(art, { w, h }, cover);
      setDrawn(edge && { ...edge, src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(edge.svg)}` });
    });
    return () => { live = false; };
  }, [art, w, h, cover]);
  return w === undefined ? null : drawn;
}

function Picture({ picture, box }: { picture: StickerArt["images"][number]; box: StickerArt["box"] }) {
  const [failed, setFailed] = useState(false);
  const src = mediaSrc(picture.src, { apiBase: getApiBase() });
  return (
    <span className={failed || !src ? "sticker-art-picture sticker-art-missing" : "sticker-art-picture"}
      style={{ "--sa-left": percent(picture.x, box.w), "--sa-top": percent(picture.y, box.h), "--sa-width": percent(picture.w, box.w), "--sa-height": percent(picture.h, box.h) } as CSSProperties}>
      {failed || !src ? <ImageOff size={16} aria-hidden="true" /> : <Img src={src} alt={picture.alt} draggable={false} onError={() => setFailed(true)} />}
    </span>
  );
}
