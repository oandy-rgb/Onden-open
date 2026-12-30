import { useEffect, useRef, useState } from "react";
import { ChevronRight, Pause, Trash2 } from "lucide-react";

import { useT } from "../../lib/i18n";
import type { Space } from "../../lib/spaces";
import { Button, Pressable } from "../../components/ui";
import { toggleMention, useMentionRunner } from "./HelperMention";
import type { AiRoleInfo } from "./aiRoleInfo";
import type { Standing } from "./PermissionControl";
import { StandingCell, useAllowAiRead, useStandingWriter } from "./standing";
import { AnswererLine } from "./Answerer";
import { deleteAi } from "./actions";
import { situationOf, type AiPageData } from "./model";
import { StepButton, useSituationText, type StepTargets } from "./Situation";
import "./strings";

/** One AI's page: the sentence and the step its row shows, what it may do in each space, and the rest (its name, its
 *  connection, pause, remove). The space rows are the shared standing writer (standing.tsx): the same one
 *  「空間與成員」 uses to show the spaces from the other side. */
export default function AiEditor({ role, data, spaces, aiOn, online, targets, spacesAsked, onName, onRemoved }: {
  role: AiRoleInfo; data: AiPageData;
  /** Shared spaces. */
  spaces: readonly Space[]; aiOn: boolean; online: boolean;
  targets: StepTargets;
  /** Counts the times a step asked for the spaces: each one brings them into view. */
  spacesAsked: number;
  onName: () => void; onRemoved: () => void;
}) {
  const t = useT();
  const text = useSituationText();
  const situation = situationOf(role, data);
  const [busy, setBusy] = useState(false);
  const { runner, reload: reloadRunner } = useMentionRunner(role.actor_id);
  const standing = useStandingWriter({
    previousOf: (_personId, space) => standingRef.current(space.id),
    reload: targets.onChanged,
  });
  const allowAiRead = useAllowAiRead(targets.onChanged);
  const ai = { id: role.actor_id, name: role.name, ai: true };
  const standingIn = (spaceId: string): Standing => role.direct_space_ids?.includes(spaceId) ? "direct" : role.spaces[spaceId] ?? "none";
  const standingRef = useRef(standingIn);
  standingRef.current = standingIn;
  const spacesRef = useRef<HTMLElement>(null);
  useEffect(() => { if (spacesAsked > 0) spacesRef.current?.scrollIntoView?.({ block: "nearest" }); }, [spacesAsked]);
  // The runner follows what the status button or a re-read says: a resumed AI can be paused again.
  useEffect(() => { void reloadRunner(); }, [role.enabled, reloadRunner]);

  async function pause() {
    if (!runner) return;
    setBusy(true);
    await toggleMention(ai, runner);
    setBusy(false);
    await reloadRunner();
    await targets.onChanged();
  }
  async function remove() {
    setBusy(true);
    const gone = await deleteAi(ai);
    setBusy(false);
    if (gone) { onRemoved(); await targets.onChanged(); }
  }

  return (
    <div className="ai-editor" data-person-type="agent" data-ai-state={situation.kind}>
      <h3 className="ai-page-title">{role.name}</h3>
      <div className="ai-situation">
        <p className="ai-card-line" role="status">{text(situation)}</p>
        <StepButton situation={situation} role={role} data={data} aiOn={aiOn} online={online} targets={targets} />
      </div>
      <AnswererLine role={role} />

      <section ref={spacesRef} className="ai-block" aria-label={t("Spaces of {name}", { name: role.name })}>
        <h5>{t("What it may do")}</h5>
        {spaces.length === 0 ? <p className="member-hint">{t("There are no shared spaces yet.")}</p> : (
          <ul className="standing-cells">
            {spaces.map((space) => (
              <StandingCell key={space.id} person={ai} space={space} value={standingIn(space.id)}
                busy={!online || standing.busyCell === `${role.actor_id}:${space.id}`}
                onChange={(next) => void standing.change(ai, space, next)} onAllowAiRead={() => void allowAiRead(space)} />
            ))}
          </ul>
        )}
        {role.review_rule_locked && <p className="member-hint">{t("It runs through the API, which can only suggest. Its changes always wait for you.")}</p>}
      </section>

      <section className="ai-block" aria-label={t("Other")}>
        <h5>{t("Other")}</h5>
        <Pressable className="ai-link" onClick={onName}><span>{t("Name")}</span><ChevronRight size={16} aria-hidden="true" /></Pressable>
        <Pressable className="ai-link" onClick={() => targets.onConnection(false)}><span>{t("Connection")}</span><ChevronRight size={16} aria-hidden="true" /></Pressable>
        <div className="ai-flow-actions">
          {/* A paused AI is resumed by the button beside its status, so here there is only the way to pause. */}
          {runner?.enabled && situation.kind !== "paused" && (
            <Button variant="secondary" className="ai-touch" disabled={!online || busy} onClick={() => void pause()}><Pause size={16} aria-hidden="true" /> {t("Pause")}</Button>
          )}
          <Button variant="ghost" className="ai-touch settings-text-danger" disabled={!online || busy} onClick={() => void remove()}><Trash2 size={16} aria-hidden="true" /> {t("Remove this AI")}</Button>
        </div>
      </section>
    </div>
  );
}
