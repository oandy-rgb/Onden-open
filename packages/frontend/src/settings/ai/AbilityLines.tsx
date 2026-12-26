import { useT } from "../../lib/i18n";
import { agoLabel, dayLabel, timeLabel } from "../../lib/timeLabels";
import type { Abilities } from "./model";
import "./strings";

/** Where the owner can ask this AI now, one line for each place: its own app, and inside Onden. The same two lines on
 *  its card and in its editor; the reason something is off is said by whoever shows them. */
export default function AbilityLines({ name, abilities: { tools, answering } }: { name: string; abilities: Abilities }) {
  const t = useT();
  const when = (iso: string) => `${dayLabel(iso)} ${timeLabel(iso)}`;
  const toolsText = !tools ? null
    : tools.paused ? t("paused")
    : tools.hasCode ? (tools.usedAt ? t("yes, last connected {when}", { when: when(tools.usedAt) }) : t("yes, not used yet"))
    : tools.usedAt ? t("not yet, it needs a new connection code. Last used {when}", { when: when(tools.usedAt) })
    : t("not yet, it needs a connection code");
  const answeringText = answering.state === "yes" ? (answering.keyName ? t("yes, with the key “{name}”", { name: answering.keyName }) : t("yes"))
    : answering.state === "paused" ? t("paused")
    : answering.state === "off" ? t("not yet")
    : answering.seenAt ? t("not yet, its answering program is not connected (last connected {when})", { when: agoLabel(answering.seenAt) })
    : t("not yet, no answering program has connected");
  return (
    <>
      {toolsText !== null && <p className="ai-card-line" data-ability="tools">{t("Asking in {name}’s own app: {state}", { name, state: toolsText })}</p>}
      <p className="ai-card-line" data-ability="answering">{t("Asking inside Onden: {state}", { state: answeringText })}</p>
    </>
  );
}
