// AI module (frontend) — the module library's card for AI, the twin of backend
// modules/ai. AI is a feature the owner agrees to once (a new workspace has it
// off; 「同意立場」, 2026-11-01), and everything about it is behind this one switch:
// the shell asks for the "ai" shell feature (useAiEnabled), never for the module by
// id. The AI code itself (info panel tab, mentions, hand-off menus, suggestions,
// role and key settings) stays where it is and loads on use; this file is only
// the registration. Off hides every entry and keeps the data (roles, keys, history,
// suggestions); skills need it (library.requires on the backend).
import { Bot } from "lucide-react";
import type { FrontendModule } from "../types";
import NoteAiButton from "../../components/NoteAiButton";

export const aiModule: FrontendModule = {
  id: "ai",
  shellFeature: "ai",
  // The phone's way to the AI conversation: a button in the note's top bar (a wide screen has the info panel's tab).
  noteHeaderAction: NoteAiButton,
  // The places an AI proposed for the open note (the 「AI」 row of the info panel's 功能 tab).
  noteFunctionRows: () => import("./noteFunctionRows"),
  library: {
    title: "AI",
    description: "Let an AI help with your notes: ask it from a note, hand it selected text, and decide on its suggestions. Roles, keys and history are kept when you turn it off. Asks once before it starts.",
    Icon: Bot,
    group: { id: "ai", order: 1 },
    blurb: "Ask AI from a note; you decide what to keep",
    ownerNote: "Connections and roles are in Settings › AI",
    blurbOff: "Off. Roles, connections and history are kept",
    settingsTab: "ai",
  },
};
