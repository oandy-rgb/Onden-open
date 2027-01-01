// Skills module (frontend) — notes as skills for your own AI
// (docs/architecture/harness.md):
//   • noteSwitch — 「當成技能」: on, a row of the note's info panel; off, in its ⋯
//     menu and ⌘K. A skill is a feature, not
//     a tag: the switch adds and removes the module's inside tag (moduleTag
//     "skill"), which no list shows (lib/nodeTags isNoteSwitchTag);
//   • aiPageTab — the AI page's 「技能」 tab: the skill list with each one's
//     「給 AI 用」 switch, new skill and SKILL.md import (Settings only links to it);
//   • the catalogue (GET /api/skills) and SKILL.md import.
// Onden runs no model: a skill is used by an AI through MCP prompts, by an
// @ai mention in a note (`@ai /[[skill]]`), or — when 「給 AI 用」 is on — picked
// by the AI itself from the list its prompt carries (loadSkill). The backend
// module of the same id owns the tag. The applies_to header buttons are
// 「交給 AI：技能」 (modules/skills/SkillHandoffAction.tsx): a button writes
// that mention and sends it.
import { Suspense } from "react";
import { Sparkles } from "lucide-react";
import type { FrontendModule, NoteHeaderActionProps } from "../types";
import { requestOpenFeature } from "../../lib/featureRequest";
import { openModuleDialog } from "../../lib/moduleDialog";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { skillsTagFunction } from "./tagFunction";
import { isNote } from "@onden/markdown/contract";

// Dialogs, fields and the page load when shown (lib/moduleDialog shows dialogs inside a Suspense).
const SkillHandoffAction = lazyWithReload(() => import("./SkillHandoffAction"), { optional: true });
const ImportSkillDialog = lazyWithReload(() => import("./ImportSkillDialog"), { floats: true });
const NewSkillDialog = lazyWithReload(() => import("./NewSkillDialog"), { floats: true });
const SkillNoteFields = lazyWithReload(() => import("./SkillNoteFields"));
const SkillsList = lazyWithReload(() => import("./SkillsList"));

const SkillHandoffHeaderAction = (props: NoteHeaderActionProps) => <Suspense fallback={null}><SkillHandoffAction {...props} /></Suspense>;

export const skillsModule: FrontendModule = {
  id: "skills",
  library: {
    title: "Skills",
    Icon: Sparkles,
    requires: ["ai"],
    group: { id: "ai", order: 2 },
    moduleTag: { name: "skill" },
    // `{{skill}}` makes the note a skill, as the switch does.
    paragraphAction: { id: "skill_block", label: "Make this note a skill", Icon: Sparkles, writes: "skill", title: "Skill" },
  },
  tagFunction: skillsTagFunction,
  noteSwitch: {
    label: "Use as a skill",
    Fields: SkillNoteFields,
    mark: "skill",
  },
  // The list itself is the AI page's 「技能」 tab; settings only leads there, so a search for skills finds it.
  aiPageTab: { id: "skills", order: 1, label: "Skills", Component: SkillsList },
  settings: [{
    id: "modules.skills_list",
    tab: "modules",
    label: "Skills",
    keywords: ["skill.md", "匯入"],
    type: "action",
    buttons: [{ label: "Go to AI", run: (ctx) => { ctx.onClose(); requestOpenFeature("ai", { page: "skills" }); } }],
  }],
  // A SKILL.md written elsewhere is imported from the skills page or the palette.
  dialogEntry: {
    label: "Import SKILL.md…",
    Icon: Sparkles,
    keywords: ["skill", "import", "skill.md", "技能", "匯入"],
    open: ({ onOpenNode }) => openModuleDialog((close) => <ImportSkillDialog onClose={close} onOpenNode={onOpenNode} />),
  },
  noteHeaderAction: SkillHandoffHeaderAction,
  noteCommands: [
    {
      id: "b-new-skill",
      label: "New skill",
      keywords: ["skill", "create", "add", "new", "技能", "新增"],
      // Writing a note works offline (queued).
      available: (node) => isNote(node),
      run: ({ openNode }) => openModuleDialog((close) => <NewSkillDialog onClose={close} onOpenNode={openNode} />),
    },
  ],
};
