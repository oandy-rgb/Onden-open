import { useT } from "../../lib/i18n";
import { useAiRoleInfo, useRuntimeText } from "./aiRoleInfo";

/** The AI a block is about: its id and name are all it uses. */
type AiRoleRef = { id: string; name: string };

/** Two facts about an AI role the owner decides by: which ways of running work now (and why not), and what it used
 *  this month. What its edits do is set per space (AiEditor). */
export default function AiRoleStatus({ person, editable, refreshKey }: {
  person: AiRoleRef; editable: boolean; refreshKey: number;
}) {
  const t = useT();
  const { role } = useAiRoleInfo(person.id, refreshKey);
  const text = useRuntimeText();
  if (!editable || !role) return null;
  const { input_tokens, output_tokens, cost_estimate_micro_usd } = role.usage_this_month;
  const n = (value: number) => value.toLocaleString();
  return (
    <>
      <section className="ai-role-block" aria-label={t("Ways {name} can run", { name: person.name })}>
        <h5>{t("Ways to run")}</h5>
        <ul className="ai-role-list">
          {role.runtimes.map((r) => (
            <li key={r.kind}>
              <strong>{text.label(r.kind)}</strong>{r.kind === role.default_runtime && <> · {t("Used by default")}</>}
              <div className={r.available ? "member-hint" : "member-warning"}>{text.status(r)}</div>
            </li>
          ))}
        </ul>
      </section>
      <section className="ai-role-block" aria-label={t("Use this month by {name}", { name: person.name })}>
        <h5>{t("This month")}</h5>
        <p className="member-hint">
          {input_tokens === 0 && output_tokens === 0 ? t("No use this month yet.")
            : t("Input {input}, output {output} (the model's unit of text).", { input: n(input_tokens), output: n(output_tokens) })}
          {cost_estimate_micro_usd !== null && <> {t("About ${amount}. This is an estimate.", { amount: (cost_estimate_micro_usd / 1_000_000).toFixed(2) })}</>}
        </p>
      </section>
    </>
  );
}
