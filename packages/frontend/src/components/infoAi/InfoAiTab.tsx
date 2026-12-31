import type { ContentNode } from "../../lib/api";
import { NoteAiConversation } from "./NoteAiConversation";
import { useNoteAi } from "./useNoteAi";

// The conversation in the info panel's 「AI」 tab (loaded when the tab is opened, never at boot): beside the note, or
// in a phone's info sheet. A phone's header button also opens it as its own bottom panel (PhoneAiPanel).
// Same conversation component in both.

export default function InfoAiTab({ node, onSelectNode }: {
  node: ContentNode;
  /** Open a note from a source link. */
  onSelectNode: (id: string) => void;
}) {
  const ai = useNoteAi(node);
  return <NoteAiConversation node={node} ai={ai} onSelectNode={onSelectNode} />;
}
