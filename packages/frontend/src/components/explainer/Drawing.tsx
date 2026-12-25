// A program's frame drawn by Onden. The program only names shapes and colors (lib/explainer/frame.ts); every element
// here is built by the app, and React writes the program's words as text.

import type { CSSProperties } from "react";
import type { Align, Color, Item, Shape, Style } from "../../lib/explainer";

const PAINT: Record<Color, string> = {
  ink: "var(--ac-ink)", muted: "var(--ac-muted)", accent: "var(--ac-accent)", red: "var(--ac-danger)",
  green: "var(--ac-success)", yellow: "var(--ac-warning)", blue: "var(--ac-info)", none: "none",
};
const ANCHOR: Record<Align, Align> = { start: "start", middle: "middle", end: "end" };

const paint = (style: Style, fill: Color, stroke: Color) => ({
  fill: PAINT[style.fill ?? fill], stroke: PAINT[style.stroke ?? stroke], strokeWidth: style.width ?? 2,
});

function ShapeView({ shape }: { shape: Shape }) {
  const { style } = shape;
  switch (shape.kind) {
    case "rect": return <rect x={shape.x} y={shape.y} width={shape.w} height={shape.h} {...paint(style, "none", "ink")} />;
    case "circle": return <circle cx={shape.x} cy={shape.y} r={shape.r} {...paint(style, "none", "ink")} />;
    case "line": return <line x1={shape.x1} y1={shape.y1} x2={shape.x2} y2={shape.y2} {...paint(style, "none", "ink")} />;
    case "path": return <polyline points={shape.points.join(" ")} {...paint(style, "none", "ink")} />;
    case "label": return (
      <text x={shape.x} y={shape.y} fontSize={style.size ?? 14} textAnchor={ANCHOR[style.align ?? "start"]} {...paint(style, "ink", "none")}>
        {shape.text}
      </text>
    );
  }
}

export function ItemView({ item }: { item: Item }) {
  switch (item.kind) {
    case "say": return <p className="explainer-say">{item.text}</p>;
    case "table": return (
      <div className="explainer-table">
        <table>
          <tbody>
            {item.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c}>{cell}</td>)}</tr>)}
          </tbody>
        </table>
      </div>
    );
    case "canvas": return (
      <svg className="explainer-canvas" role="img" viewBox={`0 0 ${item.width} ${item.height}`} style={{ "--explainer-width": `${item.width}px` } as CSSProperties}
        aria-label={item.shapes.flatMap((s) => s.kind === "label" ? [s.text] : []).join(" ")}>
        {item.shapes.map((shape, i) => <ShapeView key={i} shape={shape} />)}
      </svg>
    );
  }
}
