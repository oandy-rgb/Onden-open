// 「在外部 App 開始」: the ways a note can be handed to another app. One row each in START_WAYS; a row only answers
// what to open for this note and this value (a link, or none: copy the words). The menu, Settings and the preference
// know no tool by name, so another tool is another row. Onden runs nothing, keeps no key of that app and sends no
// request: the person reads the draft there and sends it. The draft names the note only by id and address — the AI
// reads it over its own connection to Onden, under its own permissions, so a link never carries the title or the text.

import { isHttpUrl } from "@onden/markdown";
import { isAppLink, START_PROJECT_MAX, START_VALUE_MAX } from "@onden/markdown/contract";
import { t } from "./i18n";

type StartNote = { id: string; address: string };
/** `link` hands the note to the app; `web` is the same on the web for a device without it. */
export type Opening = { link: string; web?: string } | { copy: true };
type StartWay = {
  name: () => string;
  /** The box Settings shows for this way's value; null: it takes none. */
  box: { label: (space: string) => string; placeholder: () => string; note?: () => string; max: number } | null;
  /** Why the value cannot be used, in words for the person; null: it can. */
  problem: (value: string) => string | null;
  /** What pressing does; null: this value must not be opened. */
  open: (draft: string, note: StartNote, value: string) => Opening | null;
};

/** The words the other app starts with. */
export const startPrompt = (note: StartNote): string => t(
  "Read this Onden note and do what it says.\nNote id: {id}\nAddress: {address}\nWhen you are done, write the result back into the same note. If you cannot write to it directly, leave a suggestion. If there is a link to this conversation, put it in the note.\nIf you cannot read the note, stop and say so. Do not guess what it says.",
  note,
);

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,37}[A-Za-z0-9-])?$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** Whether the text (already trimmed) names a project the link can carry: empty (none), `owner/name`, or a
 *  repository's web address without a user name or password in it. */
function isProject(text: string): boolean {
  if (text === "") return true;
  if (text.length > START_PROJECT_MAX || /\s/.test(text)) return false;
  if (isHttpUrl(text)) {
    if (!URL.canParse(text)) return false;
    const url = new URL(text);
    return !url.username && !url.password && url.pathname.split("/").filter(Boolean).length >= 2;
  }
  const [owner, name, ...rest] = text.split("/");
  return rest.length === 0 && !!owner && !!name && OWNER.test(owner) && NAME.test(name) && !/^\.+$/.test(name);
}

function linkProblem(template: string): string | null {
  if (!template.includes("{prompt}")) return t("The link needs {prompt}. This has not been saved.");
  return isAppLink(template) ? null : t("This kind of link is not allowed. This has not been saved.");
}

export const START_WAYS: Record<string, StartWay> = {
  // Its public link (the app's `docs/user/prompt-links.md`).
  t3code: {
    name: () => "T3 Code",
    box: { label: (space) => t("Project for {space}", { space }), placeholder: () => t("Project (owner/name or address, optional)"), max: START_PROJECT_MAX },
    problem: (value) => (isProject(value) ? null : t("Write owner/name or a repository address. This has not been saved.")),
    open: (draft, _note, project) => {
      if (!isProject(project)) return null;
      const query = `prompt=${encodeURIComponent(draft)}${project ? `&repo=${encodeURIComponent(project)}` : ""}`;
      return { link: `t3code://new?${query}`, web: `https://app.t3.codes/new?${query}` };
    },
  },
  // The person's own link, with {prompt} and {note} in it.
  link: {
    name: () => t("Own link"),
    box: {
      label: (space) => t("Link for {space}", { space }), placeholder: () => t("Link with {prompt} in it"),
      note: () => t("{prompt} becomes the draft text and must be there. {note} becomes the note's address."), max: START_VALUE_MAX,
    },
    problem: linkProblem,
    open: (draft, note, template) => {
      if (linkProblem(template) !== null) return null;
      // One pass, so what is filled in is never filled again.
      const link = template.replace(/\{(prompt|note)\}/g, (_, name: string) => encodeURIComponent(name === "prompt" ? draft : note.address));
      return isAppLink(link) ? { link } : null;
    },
  },
  copy: { name: () => t("Copy the text only"), box: null, problem: () => null, open: () => ({ copy: true }) },
};

/** The way of this id; null for none, and for one a newer version wrote. */
export const wayOf = (id: string | null | undefined): StartWay | null => (id && Object.hasOwn(START_WAYS, id) ? START_WAYS[id]! : null);
