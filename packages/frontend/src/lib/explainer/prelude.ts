// The words a program can use (slider, rect, say …), written in JavaScript that runs INSIDE the interpreter, before the
// program. They only collect a description; the host (frame.ts) rebuilds and bounds every field of it, so nothing here is
// a security check. The limits below only stop a runaway program early with a clear reason.

import { LIMITS, cutName, type Inputs } from "./frame";

export const DREW_TOO_MUCH = "OndenTooMuch";

const PRELUDE = `(function (inputs, limits, tooMuch, cut) {
  const items = [], controls = [], labels = new Set(), stringify = JSON.stringify;
  let drawing = null, shapes = 0, seed = 1;
  const full = () => { const e = new Error("too much"); e.name = tooMuch; throw e; };
  const add = (item) => { if (items.length >= limits.items) full(); items.push(item); return item; };
  const named = (value) => cut(String(value), limits.nameChars);
  const set = (label) => Object.prototype.hasOwnProperty.call(inputs, label) ? inputs[label] : undefined;
  const control = (label, spec) => {
    if (labels.has(label)) throw new Error("two controls with one name");
    if (controls.length >= limits.controls) full();
    labels.add(label);
    controls.push(Object.assign({ label }, spec));
    return spec.value;
  };
  const draw = (shape) => {
    if (!drawing) canvas(400, 240);
    if (++shapes > limits.shapes) full();
    drawing.shapes.push(shape);
  };
  function canvas(width, height) { drawing = add({ kind: "canvas", width: +width, height: +height, shapes: [] }); }
  Object.assign(globalThis, {
    canvas,
    slider(label, min, max, initial = min, step = 1) {
      label = named(label);
      const chosen = set(label), value = Math.min(+max, Math.max(+min, typeof chosen === "number" ? chosen : +initial));
      return control(label, { kind: "slider", min: +min, max: +max, step: +step, value });
    },
    button(label) { label = named(label); return control(label, { kind: "button", value: Number(set(label)) || 0 }); },
    choice(label, options) {
      label = named(label);
      // The names are cut for the screen only, so the person's pick is a position: the program gets its own string back.
      const all = Array.from(options, String), chosen = set(label), at = all[chosen] === undefined ? 0 : chosen;
      control(label, { kind: "choice", options: all.map(named), value: at });
      return all[at] || "";
    },
    play(label, frames) {
      label = named(label);
      const count = Math.max(1, Math.min(limits.frames, Math.round(+frames) || 1));
      return control(label, { kind: "play", frames: count, value: Math.min(count - 1, Number(set(label)) || 0) });
    },
    rect(x, y, w, h, style) { draw({ kind: "rect", x, y, w, h, style }); },
    circle(x, y, r, style) { draw({ kind: "circle", x, y, r, style }); },
    line(x1, y1, x2, y2, style) { draw({ kind: "line", x1, y1, x2, y2, style }); },
    path(points, style) { draw({ kind: "path", points, style }); },
    label(x, y, text, style) { draw({ kind: "label", x, y, text: String(text), style }); },
    say(text) { add({ kind: "say", text: String(text).slice(0, limits.textChars) }); },
    table(rows) { add({ kind: "table", rows: Array.from(rows, (row) => Array.from(row, String)) }); },
  });
  // The same numbers on every run, so moving a slider does not reshuffle a random picture.
  Math.random = () => {
    let t = (seed = (seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return () => stringify({ items, controls });
})`;

/** The script that sets the words up; it evaluates to a function returning the collected description as JSON. */
// The inputs are parsed, not written as an object literal: there `"__proto__": 7` would set the prototype, not a name.
export const preludeFor = (inputs: Inputs): string =>
  `${PRELUDE}(JSON.parse(${JSON.stringify(JSON.stringify(inputs))}), ${JSON.stringify(LIMITS)}, ${JSON.stringify(DREW_TOO_MUCH)}, ${cutName})`;
