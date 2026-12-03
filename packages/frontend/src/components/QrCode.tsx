// A QR code of a short text (the link a phone opens to add this computer: lib/data/peerPairing.ts). The encoding is the `uqr` package; this only draws its
// modules as one SVG path, dark on light whatever the app's theme is, with the quiet zone a phone camera needs around it.
//
//   <QrCode text={state.qr} label={tr("QR code to scan with your phone")} />

import { useMemo } from "react";
import { encode } from "uqr";
import "./QrCode.css";

export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const { data } = encode(text, { ecc: "M", border: 4 });
    const cells: string[] = [];
    data.forEach((row, y) => row.forEach((dark, x) => { if (dark) cells.push(`M${x} ${y}h1v1h-1z`); }));
    return { size: data.length, path: cells.join("") };
  }, [text]);
  return (
    <svg className="qr-code" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect className="qr-code-light" width={size} height={size} />
      <path className="qr-code-dark" d={path} />
    </svg>
  );
}
