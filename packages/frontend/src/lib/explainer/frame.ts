// What a program hands back: a list of things for Onden to draw. This file is the whole of what a program can put on the
// screen. The program runs next to these types inside the interpreter (prelude.ts) and can overwrite anything there, so
// parseFrame trusts nothing: every field is rebuilt here, with its bounds, or the frame is refused.

export const LIMITS = {
  /** Longest program that runs. */
  sourceChars: 20_000,
  /** Longest output a run may hand back, before it is even parsed. */
  outputChars: 400_000,
  shapes: 2000, pathPoints: 2000, items: 200, controls: 12, options: 50,
  /** A control's name and a choice's options: they are written on the app's own buttons and lists. */
  nameChars: 40,
  textChars: 2000, tableRows: 200, tableColumns: 12, frames: 1000, side: 2000,
} as const;

export const COLORS = ["ink", "muted", "accent", "red", "green", "yellow", "blue", "none"] as const;
export type Color = (typeof COLORS)[number];
export type Align = "start" | "middle" | "end";
export type Style = { fill?: Color; stroke?: Color; width?: number; size?: number; align?: Align };

export type Shape =
  | { kind: "rect"; x: number; y: number; w: number; h: number; style: Style }
  | { kind: "circle"; x: number; y: number; r: number; style: Style }
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; style: Style }
  | { kind: "path"; points: [number, number][]; style: Style }
  | { kind: "label"; x: number; y: number; text: string; style: Style };

export type Item =
  | { kind: "canvas"; width: number; height: number; shapes: Shape[] }
  | { kind: "say"; text: string }
  | { kind: "table"; rows: string[][] };

export type Control =
  | { kind: "slider"; label: string; min: number; max: number; step: number; value: number }
  | { kind: "button"; label: string; value: number }
  | { kind: "choice"; label: string; options: string[]; value: number }
  | { kind: "play"; label: string; frames: number; value: number };

export type Frame = { items: Item[]; controls: Control[] };
/** What the person has set, by control label. */
export type Inputs = Record<string, number | string>;

/** The one way a name is cut, never through an emoji. prelude.ts runs this same function inside the interpreter, so it
 *  uses nothing but its arguments. */
export const cutName = (value: string, max: number): string => value.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");

class Refused extends Error {}
const refuse = (): never => { throw new Refused(); };

type Raw = Record<string, unknown>;
const object = (value: unknown): Raw => (value && typeof value === "object" && !Array.isArray(value) ? value as Raw : refuse());
const list = (value: unknown, max: number): unknown[] => (Array.isArray(value) && value.length <= max ? value : refuse());
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? Math.max(-1e6, Math.min(1e6, value)) : refuse());
const within = (value: unknown, min: number, max: number): number => Math.max(min, Math.min(max, num(value)));
const text = (value: unknown): string => (typeof value === "string" ? value.slice(0, LIMITS.textChars) : refuse());
const name = (value: unknown): string => cutName(text(value), LIMITS.nameChars);
const color = (value: unknown): Color | undefined => (COLORS as readonly unknown[]).includes(value) ? value as Color : undefined;

function style(value: unknown): Style {
  const raw = object(value ?? {});
  return {
    fill: color(raw.fill),
    stroke: color(raw.stroke),
    width: raw.width === undefined ? undefined : within(raw.width, 0, 50),
    size: raw.size === undefined ? undefined : within(raw.size, 8, 72),
    align: raw.align === "middle" || raw.align === "end" || raw.align === "start" ? raw.align : undefined,
  };
}

function shape(value: unknown): Shape {
  const raw = object(value);
  const drawn = style(raw.style);
  switch (raw.kind) {
    case "rect": return { kind: "rect", x: num(raw.x), y: num(raw.y), w: within(raw.w, 0, 1e6), h: within(raw.h, 0, 1e6), style: drawn };
    case "circle": return { kind: "circle", x: num(raw.x), y: num(raw.y), r: within(raw.r, 0, 1e6), style: drawn };
    case "line": return { kind: "line", x1: num(raw.x1), y1: num(raw.y1), x2: num(raw.x2), y2: num(raw.y2), style: drawn };
    case "path": return { kind: "path", points: list(raw.points, LIMITS.pathPoints).map((p) => { const [x, y] = list(p, 2); return [num(x), num(y)]; }), style: drawn };
    case "label": return { kind: "label", x: num(raw.x), y: num(raw.y), text: text(raw.text), style: drawn };
    default: return refuse();
  }
}

/** One frame holds at most LIMITS.shapes shapes and LIMITS.pathPoints path points, across all its drawings. */
function items(value: unknown): Item[] {
  let shapes = 0;
  let points = 0;
  return list(value, LIMITS.items).map((entry) => {
    const raw = object(entry);
    if (raw.kind === "say") return { kind: "say", text: text(raw.text) };
    if (raw.kind === "table") return { kind: "table", rows: list(raw.rows, LIMITS.tableRows).map((row) => list(row, LIMITS.tableColumns).map(text)) };
    if (raw.kind !== "canvas") return refuse();
    const drawn = list(raw.shapes, LIMITS.shapes - shapes).map(shape);
    shapes += drawn.length;
    for (const s of drawn) if (s.kind === "path") points += s.points.length;
    if (points > LIMITS.pathPoints) refuse();
    return { kind: "canvas", width: within(raw.width, 1, LIMITS.side), height: within(raw.height, 1, LIMITS.side), shapes: drawn };
  });
}

function control(value: unknown): Control {
  const raw = object(value);
  const label = name(raw.label);
  switch (raw.kind) {
    case "slider": {
      const min = num(raw.min);
      const max = Math.max(min, num(raw.max));
      return { kind: "slider", label, min, max, step: within(raw.step, 1e-6, 1e6), value: within(raw.value, min, max) };
    }
    case "button": return { kind: "button", label, value: Math.round(within(raw.value, 0, 1e6)) };
    case "choice": {
      const options = list(raw.options, LIMITS.options).map(name);
      return { kind: "choice", label, options, value: Math.round(within(raw.value, 0, Math.max(0, options.length - 1))) };
    }
    case "play": {
      const frames = Math.round(within(raw.frames, 1, LIMITS.frames));
      return { kind: "play", label, frames, value: Math.round(within(raw.value, 0, frames - 1)) };
    }
    default: return refuse();
  }
}

/** The frame in a run's output, or null when it is not one (the program tampered with the output, or drew too much). */
export function parseFrame(json: string): Frame | null {
  if (json.length > LIMITS.outputChars) return null;
  try {
    const raw = object(JSON.parse(json));
    const controls = list(raw.controls, LIMITS.controls).map(control);
    // What the person sets is kept by name, so two controls cannot share one.
    if (new Set(controls.map((c) => c.label)).size !== controls.length) return null;
    return { items: items(raw.items), controls };
  } catch (error) {
    if (error instanceof Refused || error instanceof SyntaxError) return null;
    throw error;
  }
}
