// A ```explainer block: a small program that runs only after the person presses Run, inside a closed interpreter
// (lib/explainer). Callers hand it the source and get the drawn block: running, stopping, errors, the controls and the
// source are all in here. It has no other way to start: no prop, no effect and no saved state runs a program.
// Design: docs/architecture/proposals/explainer-block-2026-12-24.md.

import { useEffect, useRef, useState } from "react";
import { LIMITS, createProgram, type Control, type Failure, type Frame, type Inputs, type Program } from "../../lib/explainer";
import { activeElement } from "../../lib/documentAccess";
import { useT } from "../../lib/i18n";
import { Button, RangeInput, Select } from "../ui";
import { ItemView } from "./Drawing";
import "./ExplainerBlock.css";

const FRAME_MS = 100;

type State = { status: "off" } | { status: "loading" } | { status: "ready"; frame: Frame } | { status: "failed"; failure: Failure };

export default function ExplainerBlock({ source }: { source: string }) {
  // An edited program is a new program: stopped until Run is pressed again.
  return <Block key={source} source={source} />;
}

function Block({ source }: { source: string }) {
  const t = useT();
  const [state, setState] = useState<State>({ status: "off" });
  const [inputs, setInputs] = useState<Inputs>({});
  const [playing, setPlaying] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const program = useRef<Program | null>(null);
  const tooLong = source.length > LIMITS.sourceChars;
  const figure = useRef<HTMLElement>(null);
  // Run, Run again and Restart are one button, so the keyboard stays on it; Stop and a failure send the focus there.
  const main = useRef<HTMLButtonElement>(null);

  useEffect(() => () => program.current?.stop(), []);

  const stop = () => {
    program.current?.stop();
    program.current = null;
    setPlaying(null);
    setState({ status: "off" });
  };
  const run = () => {
    stop();
    setInputs({});
    setState({ status: "loading" });
    program.current = createProgram(source, (result) => {
      if (result.ok) return setState({ status: "ready", frame: result.frame });
      setPlaying(null);
      if (figure.current?.contains(activeElement())) main.current?.focus();
      setState({ status: "failed", failure: result });
    });
    program.current.update({});
  };
  const set = (label: string, value: number | string) => {
    const next = { ...inputs, [label]: value };
    setInputs(next);
    program.current?.update(next);
  };

  // Playing asks for the next frame once the current one is drawn. It is over at the last frame: nothing to reset.
  const next = state.status === "ready" ? state.frame.controls.find((c) => c.kind === "play" && c.label === playing && c.value < c.frames - 1) : undefined;
  useEffect(() => {
    if (!next || next.kind !== "play") return;
    const timer = setTimeout(() => set(next.label, next.value + 1), FRAME_MS);
    return () => clearTimeout(timer);
    // `set` changes with every input; a new frame is what starts the next wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next]);

  const problem = state.status === "failed" ? failureText(t, state.failure) : tooLong ? t("This program is too long to run.") : null;

  return (
    <figure className="explainer" ref={figure}>
      <div className="explainer-bar">
        <figcaption>{t("Interactive explainer")}</figcaption>
        {!tooLong && (
          <Button ref={main} size="sm" variant={state.status === "off" ? "primary" : state.status === "failed" ? "secondary" : "ghost"} onClick={run}>
            {state.status === "off" ? t("Run") : state.status === "failed" ? t("Run again") : t("Restart")}
          </Button>
        )}
        {(state.status === "ready" || state.status === "loading") && <Button size="sm" variant="ghost" onClick={() => { main.current?.focus(); stop(); }}>{t("Stop")}</Button>}
        {state.status === "ready" && (
          <Button size="sm" variant="ghost" aria-expanded={showSource} onClick={() => setShowSource((shown) => !shown)}>
            {showSource ? t("Hide code") : t("Show code")}
          </Button>
        )}
      </div>
      {state.status === "loading" && <p className="explainer-status" role="status">{t("Starting…")}</p>}
      {problem && <p className="explainer-problem" role="alert">{problem}</p>}
      {state.status === "ready" && (
        <div className="explainer-output">
          {state.frame.controls.length > 0 && (
            <div className="explainer-controls">
              {state.frame.controls.map((control) => (
                <ControlView key={control.label} control={control} set={set} playing={next?.label === control.label}
                  onPlay={() => {
                    if (next?.label === control.label) return setPlaying(null);
                    if (control.kind === "play" && control.value >= control.frames - 1) set(control.label, 0);
                    setPlaying(control.label);
                  }} />
              ))}
            </div>
          )}
          {state.frame.items.map((item, i) => <ItemView key={i} item={item} />)}
        </div>
      )}
      {(state.status !== "ready" || showSource) && <pre className="explainer-source"><code>{source}</code></pre>}
    </figure>
  );
}

function ControlView({ control, set, playing, onPlay }: {
  control: Control;
  set: (label: string, value: number | string) => void;
  playing: boolean;
  onPlay: () => void;
}) {
  const t = useT();
  switch (control.kind) {
    case "slider": return (
      <label className="explainer-control">
        <span>{control.label} <output>{control.value}</output></span>
        <RangeInput min={control.min} max={control.max} step={control.step} value={control.value} aria-label={control.label}
          onChange={(event) => set(control.label, Number(event.target.value))} />
      </label>
    );
    case "choice": return (
      <label className="explainer-control">
        <span>{control.label}</span>
        <Select value={control.value} aria-label={control.label} onChange={(event) => set(control.label, Number(event.target.value))}>
          {control.options.map((option, i) => <option key={i} value={i}>{option}</option>)}
        </Select>
      </label>
    );
    case "button": return <Button size="sm" onClick={() => set(control.label, control.value + 1)}>{control.label}</Button>;
    case "play": return (
      <div className="explainer-play">
        <Button size="sm" onClick={onPlay}>{playing ? t("Pause") : control.label}</Button>
        <span>{t("Step {n} of {m}", { n: control.value + 1, m: control.frames })}</span>
      </div>
    );
  }
}

function failureText(t: ReturnType<typeof useT>, failure: Failure): string {
  switch (failure.reason) {
    case "time": return t("The program ran too long, so it was stopped.");
    case "memory": return t("The program used too much memory, so it was stopped.");
    case "too_much": return t("The program tried to draw too much.");
    case "unavailable": return t("The program could not be started on this device.");
    case "error": return failure.line ? t("The program has a mistake on line {n}.", { n: failure.line }) : t("The program has a mistake.");
  }
}
