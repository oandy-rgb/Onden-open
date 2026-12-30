// The consent page: an AI program wants to connect, and the owner says which AI it is, what it may do, where and for how
// long (backend services/aiSignInConsent.ts decides and checks all of it). Its own page in place of the workspace, one
// column on every screen. Nothing is chosen for the owner that widens access: read only, and no space. Choosing read and
// write for an AI already in a space says on that space's row that it will be able to change it.
//
// What the program says about itself is shown as that: a name anyone can claim. A website the answer goes to, and the
// host that published the program's description (the only thing the server checked), are always shown: they are what
// lets the owner spot an impostor.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Bot, CalendarDays, ChevronRight, Lock, Pencil, TriangleAlert } from "lucide-react";
import type { ConnectDetails } from "@onden/contract";
import { AI_NAME_MAX } from "@onden/markdown/contract";
import { ApiError } from "../lib/api";
import { aiSignIn, writeErrors } from "../lib/data";
import { tn, useT } from "../lib/i18n";
import { nameToldApart } from "../lib/sameName";
import { forgetConnectRequest } from "../lib/connectLink";
import { leaveFor } from "../lib/pageUrl";
import { Button, FieldError, Img, Select, Switch, TextField } from "./ui";
import "./ConnectScreen.css";

const NEW_AI = "new";
const DEFAULT_DAYS = 30;

type State =
  | { kind: "code" }
  | { kind: "loading"; id: string }
  | { kind: "asking"; details: ConnectDetails }
  | { kind: "over"; message: string };

export default function ConnectScreen({ requestId, onDone }: { requestId: string; onDone: () => void }) {
  const t = useT();
  const [state, setState] = useState<State>(() => (requestId === "code" ? { kind: "code" } : { kind: "loading", id: requestId }));
  const leave = () => { forgetConnectRequest(); onDone(); };
  const over = (message: string) => setState({ kind: "over", message });
  const explain = (error: unknown) => {
    if (error instanceof ApiError && error.status === 403) return t("Only the owner of this workspace can allow a program to connect.");
    if (error instanceof ApiError && error.status === 404) return t("This request is over: it ran out or was already answered. Start again in the program.");
    return writeErrors.requestMessage(error, t("Something went wrong"));
  };

  const loading = state.kind === "loading" ? state.id : null;
  useEffect(() => {
    if (!loading) return;
    let live = true;
    aiSignIn.read({ id: loading }).then(
      (details) => { if (live) setState({ kind: "asking", details }); },
      (error: unknown) => { if (live) over(explain(error)); },
    );
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `explain` only words the failure
  }, [loading]);

  return (
    <main className="login-gate connect-page">
      <div className="connect-column">
        {state.kind === "code" && <CodeEntry onFound={(details) => setState({ kind: "asking", details })} onLeave={leave} explain={explain} />}
        {state.kind === "loading" && <div className="connect-body"><Marks /><p className="connect-sub" role="status">{t("Loading…")}</p></div>}
        {state.kind === "asking" && <Consent details={state.details} explain={explain} onOver={over} />}
        {state.kind === "over" && (
          <>
            <div className="connect-body">
              <Marks />
              <h1 className="connect-title" aria-live="polite">{state.message}</h1>
            </div>
            <div className="connect-actions connect-actions--one">
              <Button variant="primary" onClick={leave}>{t("Open Onden")}</Button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}

/** Who is being connected to whom: an AI, and this app. The heading below says it in words. */
function Marks() {
  return (
    <div className="connect-marks" aria-hidden="true">
      <span className="connect-mark"><Bot size={24} /></span>
      <span className="connect-dots"><i /><i /><i /></span>
      <Img className="connect-mark" src="/favicon.svg" alt="" loading="eager" />
    </div>
  );
}

function CodeEntry({ onFound, onLeave, explain }: { onFound: (details: ConnectDetails) => void; onLeave: () => void; explain: (error: unknown) => string }) {
  const t = useT();
  const headingId = useId();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    try { onFound(await aiSignIn.read({ user_code: code })); } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? t("No program is waiting with that code.") : explain(e));
    }
  };
  return (
    <form className="connect-form" aria-labelledby={headingId} onSubmit={(e) => void submit(e)}>
      <div className="connect-body">
        <Marks />
        <div className="connect-heading">
          <h1 className="connect-title" id={headingId}>{t("Type the code the program shows")}</h1>
          <p className="connect-sub">{t("Only type a code from a program you have just started yourself.")}</p>
        </div>
        <TextField className="connect-code" aria-labelledby={headingId} value={code} autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={11}
          onChange={(e) => setCode(e.target.value)} />
        {error && <FieldError>{error}</FieldError>}
      </div>
      <div className="connect-actions">
        <Button onClick={onLeave}>{t("Cancel")}</Button>
        <Button variant="primary" type="submit" aria-disabled={code.replace(/[^a-z]/gi, "").length !== 8}>{t("Continue")}</Button>
      </div>
    </form>
  );
}

/** A choice as one settings row: name on the left, the current value on the right; the whole row opens the list. */
function PickRow({ icon, title, value, shown, hint, onChange, children }: {
  icon: ReactNode; title: string; value: string | number; shown: string; hint?: string; onChange: (value: string) => void; children: ReactNode;
}) {
  const hintId = useId();
  return (
    <div className="connect-row">
      <span className="connect-row-icon" aria-hidden="true">{icon}</span>
      <span className="connect-row-text" aria-hidden="true">
        <span>{title}</span>
      </span>
      <span className="connect-row-value" aria-hidden="true">{shown}</span>
      <ChevronRight size={20} className="connect-row-chevron" aria-hidden="true" />
      <Select className="connect-row-pick" aria-label={title} aria-describedby={hint ? hintId : undefined} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </Select>
      {hint && <p className="connect-row-hint" id={hintId}>{hint}</p>}
    </div>
  );
}

function Consent({ details, explain, onOver }: { details: ConnectDetails; explain: (error: unknown) => string; onOver: (message: string) => void }) {
  const t = useT();
  const titleId = useId();
  const spacesId = useId();
  const [ai, setAi] = useState(NEW_AI);
  const [newName, setNewName] = useState(details.client_name);
  const [access, setAccess] = useState<"read" | "write">("read");
  const [spaces, setSpaces] = useState<readonly string[]>([]);
  const [days, setDays] = useState(DEFAULT_DAYS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Allow pressed once with nothing to read: say so, and the next press goes through.
  const [warned, setWarned] = useState(false);
  const warning = useRef<HTMLParagraphElement>(null);
  const existing = details.agents.find((a) => a.id === ai);
  const readsSomething = details.spaces.some((s) => s.ai_reading_on && (spaces.includes(s.id) || existing?.space_ids.includes(s.id)));
  const website = details.returns_to && !details.returns_to.this_computer ? details.returns_to.host : null;
  // Spaces the chosen AI only reads that "read and write" would let it change: each says so, and is named in the answer.
  const upgrades = access === "write" && existing
    ? details.spaces.filter((s) => s.ai_reading_on && existing.view_only_space_ids.includes(s.id)).map((s) => s.id)
    : [];
  const duration = (d: number) => tn("1 day", "{n} days", d);

  useEffect(() => { if (warned) warning.current?.scrollIntoView?.({ block: "nearest" }); }, [warned]);

  const answer = async (allow: boolean) => {
    if (busy) return;
    if (allow && !readsSomething && !warned) { setWarned(true); return; }
    setBusy(true);
    setError("");
    try {
      const { redirect_to } = await aiSignIn.answer(details.id, allow
        ? {
          allow: true, ai: existing ? { actor_id: existing.id } : { new_name: newName }, access, days,
          space_ids: spaces.filter((id) => !existing?.space_ids.includes(id)), upgrade_space_ids: upgrades,
        }
        : { allow: false });
      forgetConnectRequest();
      if (redirect_to) leaveFor(redirect_to);
      else onOver(allow ? t("Connected. You can go back to the program.") : t("Refused. The program was not connected."));
    } catch (e) {
      // The request ran out under the page: there is nothing left to answer.
      if (e instanceof ApiError && e.status === 404) return onOver(explain(e));
      setError(explain(e));
      setBusy(false);
    }
  };

  return (
    <>
      <div className="connect-body">
        <Marks />
        <div className="connect-heading">
          <h1 className="connect-title" id={titleId}>{t("{name} wants to connect to Onden", { name: details.client_name })}</h1>
          {website
            ? <p className="connect-website"><TriangleAlert size={20} aria-hidden="true" /><span>{t("The answer goes to {site}.", { site: website })}</span></p>
            : <p className="connect-sub">{t("Allow only if you have just opened it.")}</p>}
          {!website && <p className="connect-sub">{details.returns_to ? t("The answer goes to a program on this device.") : t("The answer goes to the program that showed the code.")}</p>}
          <p className="connect-sub">{t("The program chose this name itself.")}</p>
          {details.client_site && <p className="connect-sub">{t("Its description is published by {site}.", { site: details.client_site })}</p>}
        </div>

        <div className="connect-card" role="group" aria-labelledby={titleId}>
          <PickRow icon={<Bot size={20} />} title={t("Identity")} value={ai} shown={existing ? nameToldApart(existing, details.agents, existing.created_at) : t("A new AI")} onChange={setAi}>
            <option value={NEW_AI}>{t("A new AI")}</option>
            {details.agents.map((a) => <option key={a.id} value={a.id}>{nameToldApart(a, details.agents, a.created_at)}</option>)}
          </PickRow>
          {!existing && (
            <label className="connect-row">
              <span className="connect-row-icon" aria-hidden="true"><Pencil size={20} /></span>
              <span className="connect-row-text">{t("Name")}</span>
              <TextField className="connect-row-name" value={newName} maxLength={AI_NAME_MAX} onChange={(e) => setNewName(e.target.value)} />
            </label>
          )}
          <PickRow icon={<Lock size={20} />} title={t("Permission")} value={access} shown={access === "write" ? t("Read and write") : t("Read only")}
            hint={access === "write"
              ? (existing?.writes_directly ? t("This AI changes notes directly in some spaces (you can undo).") : t("Its changes wait for you to accept them."))
              : details.asked_access === "write" ? t("The program asked to read and write.") : undefined}
            onChange={(value) => setAccess(value === "write" ? "write" : "read")}>
            <option value="read">{t("Read only")}</option>
            <option value="write">{t("Read and write")}</option>
          </PickRow>
          <PickRow icon={<CalendarDays size={20} />} title={t("Duration")} value={days} shown={duration(days)} onChange={(value) => setDays(Number(value))}>
            {details.durations.map((d) => <option key={d} value={d}>{duration(d)}</option>)}
          </PickRow>
        </div>

        <section className="connect-spaces" aria-labelledby={spacesId}>
          <h2 className="connect-section" id={spacesId}>{access === "write" ? t("Spaces it can read and change") : t("Spaces it can read")}</h2>
          {details.spaces.length > 0 && (
            <div className="connect-card">
              {details.spaces.map((space) => {
                const already = existing?.space_ids.includes(space.id) ?? false;
                return space.ai_reading_on ? (
                  <label key={space.id} className="connect-row">
                    <span className="connect-row-text">{space.name}</span>
                    <Switch on={already || spaces.includes(space.id)} disabled={already} label={space.name}
                      onChange={(on) => setSpaces(on ? [...spaces, space.id] : spaces.filter((id) => id !== space.id))} />
                    {upgrades.includes(space.id) && (
                      <span className="connect-row-hint connect-row-hint--plain">
                        {t("It only reads here now. Allowing lets it change notes, through its other read and write connections too. That stays after this connection ends; change it back in Settings › AI.")}
                      </span>
                    )}
                  </label>
                ) : (
                  <div key={space.id} className="connect-row connect-row--closed">
                    <span className="connect-row-text">{space.name}</span>
                    <span className="connect-row-value">{t("Not open to AI")}</span>
                  </div>
                );
              })}
            </div>
          )}
          {warned && !readsSomething && <p className="connect-warning" role="alert" ref={warning}>{t("No space chosen: it reads no notes.")}</p>}
        </section>
        {error && <FieldError>{error}</FieldError>}
      </div>

      <div className="connect-actions">
        <Button aria-disabled={busy} onClick={() => void answer(false)}>{t("Refuse")}</Button>
        <Button variant="primary" aria-disabled={busy} onClick={() => void answer(true)}>{t("Allow")}</Button>
      </div>
    </>
  );
}
