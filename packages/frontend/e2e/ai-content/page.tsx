// The page e2e/ai-content/safety.mjs loads: every place that draws words an AI wrote and nobody has accepted yet,
// each drawn by the app's own component.
import { createRoot } from "react-dom/client";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { AiAnswer } from "../../src/components/markdownSurfaces";
import { AiSuggestionBar } from "../../src/components/AiSuggestionBar";
import TextCompareView from "../../src/components/compare/TextCompareView";
import { setSuggestionPlaces, suggestionPlacesExtension } from "../../src/lib/editorSuggestions";
import type { Place } from "../../src/lib/aiSuggestions";

declare global { interface Window { show(surface: string, text: string): void } }

const place = (kind: Place["kind"], text: string): Place => ({
  itemId: kind, suggestionId: "s", kind, from: 0, to: kind === "replace" ? 3 : 0, at: kind === "replace" ? 3 : 0,
  newText: text, spacingOnly: false, agentName: "AI", older: false, canAct: true, busy: false,
});

let root = createRoot(document.body.appendChild(document.createElement("div")));
const SURFACES: Record<string, (text: string) => void> = {
  answer: (text) => root.render(<AiAnswer nodes={[]}>{text}</AiAnswer>),
  compare: (text) => root.render(<TextCompareView before="old" after={text} beforeLabel="a" afterLabel="b" />),
  // A replacement and a comment, in the note's editor.
  editor: (text) => {
    const host = document.body.appendChild(document.createElement("div"));
    const view = new EditorView({ parent: host, state: EditorState.create({ doc: "old\n", extensions: [suggestionPlacesExtension({ onDecide() {} })] }) });
    view.dispatch({ effects: setSuggestionPlaces.of([place("replace", text), place("comment", text)]) });
  },
  // The bar above the note, with the rows it cannot show in place (a comment on no paragraph, the title).
  bar: (text) => root.render(<AiSuggestionBar
    layout={{ places: [place("replace", text)], off: [{ itemId: "c", suggestionId: "s", kind: "comment", text, agentName: "AI", older: false, state: "pending" }], total: 2, actionable: 2, skills: [] } as never}
    markdown="old" canDecide online busy={false} onDecideAll={() => {}} onDecideRow={() => {}} decide={async () => {}} onStep={() => {}} />),
};
window.show = (surface, text) => SURFACES[surface]!(text);
