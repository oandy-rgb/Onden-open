import { useT } from "../../lib/i18n";
import { agoLabel, dayLabel, timeLabel } from "../../lib/timeLabels";
import type { Abilities } from "./model";
import "./strings";

/** What this AI can do now, as two plain lines: its own program using the notes, and answering inside Onden. The same
 *  two lines on its card and in its editor; the reason something is off is said by whoever shows them. */
export default function AbilityLines({ abilities: { tools, answering } }: { abilities: Abilities }) {
  const t = useT();
  const when = (iso: string) => `${dayLabel(iso)} ${timeLabel(iso)}`;
  const toolsText = !tools ? null
    : tools.hasCode ? (tools.usedAt ? t("yes, last {when}", { when: when(tools.usedAt) }) : t("yes, not used yet"))
    : tools.usedAt ? t("not yet, it needs a new connection code. Last used {when}", { when: when(tools.usedAt) })
    : t("not yet, it needs a connection code");
  const answeringText = answering.state === "yes" ? (answering.keyName ? t("yes, with the key “{name}”", { name: answering.keyName }) : t("yes"))
    : answering.state === "paused" ? t("paused")
    : answering.state === "off" ? t("not yet")
    : answering.seenAt ? t("not yet, it needs a computer running the answering program (one was last there {when})", { when: agoLabel(answering.seenAt) })
    : t("not yet, it needs a computer running the answering program");
  return (
    <>
      {toolsText !== null && <p className="ai-card-line" data-ability="tools">{t("Using your notes from its own program: {state}", { state: toolsText })}</p>}
      <p className="ai-card-line" data-ability="answering">{t("Answering you inside Onden: {state}", { state: answeringText })}</p>
    </>
  );
}
