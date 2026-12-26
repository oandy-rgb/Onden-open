// What a sticker looks like on screen (a placed one on a page, a thumbnail in the panel): its pictures as `<img>` under its lines, which are one SVG
// drawn by the shared renderer (@onden/markdown placedSticker). Two layers because an SVG shown as an image loads no other file.

import { ImageOff } from "lucide-react";
import { useMemo, useState, type CSSProperties } from "react";
import { mediaSrc } from "@onden/markdown";
import { stickerArtSvg, type StickerArt } from "@onden/markdown/ink";
import { getApiBase } from "../../lib/api";
import { themedStrokeColor } from "../../lib/ink";
import { Img } from "../ui";
import "./StickerArtView.css";

const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;

export default function StickerArtView({ art, dark = false }: { art: StickerArt; dark?: boolean }) {
  const lines = useMemo(() => {
    const drawn = art.ink.strokes.length + art.ink.shapes.length + art.texts.length > 0 || art.svg;
    return drawn ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(stickerArtSvg({ ...art, images: [] }, { color: (c) => themedStrokeColor(c, dark) }))}` : null;
  }, [art, dark]);
  return (
    // The art's own proportions, as large as fit: the same "meet" the SVG uses.
    <span className="sticker-art" style={{ "--sa-ratio": art.box.w / art.box.h } as CSSProperties}>
      <span className="sticker-art-box">
        {art.images.map((picture, i) => <Picture key={i} picture={picture} box={art.box} />)}
        {lines && <Img className="sticker-art-lines" src={lines} alt="" draggable={false} loading="eager" />}
      </span>
    </span>
  );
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
