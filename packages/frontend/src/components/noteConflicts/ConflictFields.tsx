// The attributes two versions differ in, one line each: the name, the value the note shows and the other ones. For the compare screen and the Settings list.
import { attributeValues, isUuid } from "@onden/markdown";
import type { NoteConflictView } from "@onden/contract";
import { useT } from "../../lib/i18n";

export default function ConflictFields({ fields = [], className }: { fields?: NoteConflictView["fields"]; className?: string }) {
  const tr = useT();
  // a value as a person reads it: a list's items, nothing for no value, never an id
  const value = (raw: string) => attributeValues(raw).map((v) => (isUuid(v) ? tr("another note") : v)).join(tr(", ")) || tr("(no value)");
  return (
    <>
      {fields.map((field) => (
        <p key={field.name} className={className}>
          {tr("{name}: kept as “{shown}”, other “{other}”", { name: field.name, shown: value(field.shown), other: field.others.map(value).join(tr(", ")) })}
        </p>
      ))}
    </>
  );
}
