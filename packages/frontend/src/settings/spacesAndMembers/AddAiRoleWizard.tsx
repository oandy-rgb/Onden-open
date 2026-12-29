import { useId, useRef, useState } from "react";

import type { AiConnectionInput } from "@onden/contract";

import { addToast } from "../../lib/appStore";
import { writeErrors } from "../../lib/data";
import { t as translate, useT } from "../../lib/i18n";
import { refreshSpaces, spaceLabel } from "../../lib/spaces";
import { spaceApi } from "../../lib/spaceApi";
import { randomUUID } from "../../lib/uuid";
import { Button, Radio, TextField } from "../../components/ui";
import { apiConnection, ApiSettingsFields, apiSettingsReady, createAiWithConnection, EMPTY_API_SETTINGS, FreshKey, useApiKeys, useStandingLabel, type ApiSettings, type Standing } from "../ai";
import type { RosterSpace } from "./roster";
import { SpaceStandingList } from "./SpaceStandingList";

// 「新增 AI 角色」, one question at a time: name → how it runs → that way's
// settings → which spaces → done. There are two ways to run an AI (RUN_MODES): the
// API (Onden calls it with your key; it can only suggest) and MCP (your own AI client
// connects, by hand or kept on a machine). A way is a title, one plain sentence, its
// settings and what to do after the role exists.

type Setup = { handle: string; keyName: string; keyAccess: "read" | "write"; api: ApiSettings };
type RunModeId = "api" | "mcp";
/** A role the server has made. `keyName`/`token`: its connection code, shown once; `placed`: it is in every chosen space. */
type Made = { actorId: string; name: string; keyName: string; token: string | null; placed: boolean };

type RunMode = {
  id: RunModeId;
  title: string;
  /** One plain sentence: what it is and what it means for you. */
  about: string;
  ready: (setup: Setup) => boolean;
  /** What the role runs on, made together with it. */
  connection: (setup: Setup) => AiConnectionInput;
};

/** The connection code's name when the owner typed none. */
const keyNameOf = (setup: Setup) => setup.keyName.trim() || (setup.keyAccess === "read" ? translate("Read-only key") : translate("Read and write key"));

const RUN_MODES: RunMode[] = [
  {
    id: "api",
    title: "API",
    about: "Onden calls the AI with your own API key; it can only suggest changes, and you accept each one.",
    ready: (s) => apiSettingsReady(s.api),
    connection: (s) => apiConnection(s.api.credentialId, s.api),
  },
  {
    id: "mcp",
    title: "MCP",
    about: "Your own AI client connects with a key, opened by hand or kept on a machine that picks up waiting requests.",
    ready: () => true,
    connection: (s) => ({ kind: "mcp", key_name: keyNameOf(s), key_access: s.keyAccess }),
  },
];

const STEPS = ["Name", "How it runs", "Its settings", "Spaces", "Done"] as const;

export default function AddAiRoleWizard({ spaces, online, defaultSpaceId, onCreated, onCancel }: {
  spaces: RosterSpace[];
  online: boolean;
  /** A space to start the role in, when the wizard was opened from that space. */
  defaultSpaceId?: string;
  onCreated: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const standingLabel = useStandingLabel();
  const ids = { name: useId(), handle: useId(), keyName: useId(), handleHint: useId(), access: useId(), mode: useId() };
  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const { offered: apiOffered, keys: apiKeys } = useApiKeys();
  const [modeId, setModeId] = useState<RunModeId>("mcp");
  const [setup, setSetup] = useState<Setup>({ handle: "", keyName: "", keyAccess: "read", api: EMPTY_API_SETTINGS });
  const [standing, setStanding] = useState<Record<string, Standing>>(defaultSpaceId ? { [defaultSpaceId]: "view" } : {});
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Made | null>(null);
  // One per wizard: asking again after a lost reply cannot make a second role.
  const attempt = useRef(randomUUID());
  const mode = RUN_MODES.find((m) => m.id === modeId)!;
  const chosen = Object.entries(standing).filter(([, s]) => s !== "none") as Array<[string, "view" | "edit"]>;
  const canNext = step === 0 ? !!name.trim() : step === 2 ? mode.ready(setup) : step === 3 ? chosen.length > 0 : true;

  /** Put the made role in the chosen spaces; safe to run again. */
  async function place(role: Made) {
    setBusy(true);
    let placed = true;
    try {
      for (const [spaceId, permission] of chosen) await spaceApi.setMember(spaceId, role.actorId, permission);
      await refreshSpaces();
    } catch (error) { writeErrors.report(error, addToast); placed = false; }
    setBusy(false);
    onCreated();
    if (placed && !role.token) onCancel(); else setMade({ ...role, placed });
  }

  async function create() {
    if (busy) return;
    setBusy(true);
    const roleName = name.trim();
    const result = await createAiWithConnection({ name: roleName, handle: setup.handle.trim() || undefined, connection: mode.connection(setup) }, attempt.current);
    if (!result) { setBusy(false); return; } // refused or unanswered, and said so: everything typed stays
    if (!result.actorId) {
      addToast(t("{name} was already added, but the reply was lost. Choose its spaces on its card, and make a new connection code there if it needs one.", { name: roleName }), "error");
      onCreated();
      onCancel();
      return;
    }
    await place({ actorId: result.actorId, name: roleName, keyName: setup.keyName.trim() || roleName, token: result.token, placed: false });
  }

  if (made) {
    return (
      <section className="member-add" aria-label={t("New AI role")}>
        <h4>{made.placed ? t("{name} is ready", { name: made.name }) : t("{name} was added, but it isn't in every space yet.", { name: made.name })}</h4>
        {!made.placed && <Button variant="secondary" disabled={!online || busy} onClick={() => void place(made)}>{t("Try again")}</Button>}
        {made.token
          ? <FreshKey name={made.keyName} plaintext={made.token} onDone={onCancel} doneVariant="primary" />
          : <Button variant="ghost" disabled={busy} onClick={onCancel}>{t("Close")}</Button>}
      </section>
    );
  }

  return (
    <form className="member-add" aria-label={t("New AI role")} onSubmit={(e) => { e.preventDefault(); if (step === STEPS.length - 1) void create(); else if (canNext) setStep(step + 1); }}>
      <p className="wizard-steps" aria-live="polite">{t("Step {n} of {total}: {title}", { n: step + 1, total: STEPS.length, title: t(STEPS[step]!) })}</p>

      {step === 0 && (
        <>
          <label htmlFor={ids.name}>{t("What should this AI role be called?")}</label>
          <TextField id={ids.name} value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} placeholder="@ai" />
        </>
      )}

      {step === 1 && (
        <fieldset className="wizard-modes">
          <legend>{t("How should it run?")}</legend>
          {RUN_MODES.map((m) => {
            const missing = m.id === "api" ? (!apiOffered ? t("This server can't keep API keys yet.") : apiKeys.length === 0 ? t("Add an API key in “API keys” first.") : null) : null;
            return (
              <label key={m.id} className={m.id === modeId ? "wizard-mode is-selected" : "wizard-mode"}>
                <Radio name={ids.mode} checked={m.id === modeId} disabled={missing !== null} onChange={() => setModeId(m.id)} />
                <span><strong>{t(m.title)}</strong><small>{t(m.about)}</small>{missing && <small>{missing}</small>}</span>
              </label>
            );
          })}
        </fieldset>
      )}

      {step === 2 && (
        <>
          <label htmlFor={ids.handle}>{t("Its own @name (for when you have several AIs)")}</label>
          <TextField id={ids.handle} value={setup.handle} maxLength={32} placeholder="ai" aria-describedby={ids.handleHint} onChange={(e) => setSetup({ ...setup, handle: e.target.value })} />
          <p id={ids.handleHint} className="member-hint">{t("Leave it empty and a free one is picked for you.")}</p>
        </>
      )}
      {step === 2 && modeId === "api" && (
        <ApiSettingsFields value={setup.api} onChange={(api) => setSetup({ ...setup, api })} keys={apiKeys} />
      )}
      {step === 2 && modeId === "mcp" && (
        <>
          <label htmlFor={ids.keyName}>{t("Key name (optional)")}</label>
          <TextField id={ids.keyName} value={setup.keyName} maxLength={80} onChange={(e) => setSetup({ ...setup, keyName: e.target.value })} />
          <div className="member-key-access" role="radiogroup" aria-label={t("What the key may do")}>
            <label><Radio name={ids.access} checked={setup.keyAccess === "read"} onChange={() => setSetup({ ...setup, keyAccess: "read" })} /> {t("Read-only: can look things up, changes nothing")}</label>
            <label><Radio name={ids.access} checked={setup.keyAccess === "write"} onChange={() => setSetup({ ...setup, keyAccess: "write" })} /> {t("Read and write: can add and change notes where {name} can edit", { name: name.trim() })}</label>
          </div>
        </>
      )}

      {step === 3 && (
        <SpaceStandingList legend={t("Spaces it can enter (choose at least one)")} name={name.trim()} spaces={spaces} standing={standing} busy={busy} onChange={setStanding} />
      )}

      {step === 4 && (
        <div className="wizard-review">
          <p><strong>{name.trim()}</strong> · {t(mode.title)}</p>
          <ul>{chosen.map(([id, permission]) => <li key={id}>{spaceLabel(spaces.find((s) => s.id === id)!)} · {standingLabel(permission)}</li>)}</ul>
          {modeId === "mcp" && <p className="member-hint">{t("The key is shown once on the next screen.")}</p>}
        </div>
      )}

      <div className="member-add-actions">
        <Button variant="ghost" disabled={busy} onClick={onCancel}>{t("Cancel")}</Button>
        {step > 0 && <Button variant="secondary" disabled={busy} onClick={() => setStep(step - 1)}>{t("Back")}</Button>}
        <Button type="submit" variant="primary" disabled={!online || busy || !canNext}>
          {step === STEPS.length - 1 ? t("Add AI role") : t("Next")}
        </Button>
      </div>
    </form>
  );
}
