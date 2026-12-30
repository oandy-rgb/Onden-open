// What an AI's direct write is stopped for (@onden/markdown/outside-content) covers what the app really draws: the same
// notes go to the reading view, the published reading, the editor, a whiteboard card, every slide layout and the website's cards, and every
// outside address one of them puts in the page has to be in the answer.

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { isOutsideAddress } from "@onden/markdown/outside";
import { outsideContentOf } from "@onden/markdown/outside-content";
import { readerMarkdown, withInertLinks } from "@onden/markdown/reader";
import { bodyAfterTitle, extractSection, withoutHandwritingPages } from "@onden/markdown";
import { firstParagraph, firstSentence, withoutCover } from "@onden/markdown/note-cuts";
import { fixedCase, seedFrom } from "./helpers/propsConfig";
import { coverOf } from "@onden/markdown/outside";
import { embedExcerpt } from "../lib/embeds";
import { deckVars } from "@onden/site/look";
import { NoteView, TagView } from "../../../site/src/react/render";
import { defaultDesignV2, type SiteDesignV2 } from "@onden/site";
import { buildEditorMeta, studioNotes } from "../modules/website/studio/editorData";
import { node, published, tag } from "../modules/website/studio/fixtures";
vi.mock("@xyflow/react", () => ({
  useUpdateNodeInternals: () => () => {},
  useStore: (sel: (s: { transform: [number, number, number] }) => unknown) => sel({ transform: [0, 0, 1] }),
  Handle: () => null,
  NodeResizer: () => null,
  Position: { Top: "top", Right: "right", Bottom: "bottom", Left: "left" },
}));
import { CardNode } from "../components/CardNode";
import MarkdownRenderer from "../components/MarkdownRenderer";
import { makeMarkdownRenderer, NotePreview } from "../components/markdownSurfaces";
import { editorEmbeds, embedEditorFocus } from "../lib/editorEmbeds";
import SlideView from "../modules/slides/SlideView";
import { slideRenderer } from "../modules/slides/slideRender";
import { LAYOUT_IDS, pagesOf } from "../modules/slides/pages";

// Frames are looked at, not fetched.
(window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } }).happyDOM.settings.disableIframePageLoading = true;
afterEach(cleanup);

const U = "https://e.example/a.png";
const V = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const vars = deckVars({ preset: "quiet", accent: "#3f7d6e", scheme: "light", paper: "#f8f4ec", font: null });

const NOTES = [
  `![p](${U})`,
  `![p](${U} some words)`,
  `![p](${U} "t)`,
  `![p](//e.example/a.png x)`,
  `![a ![b](${U})`,
  `![p](HTTPS://e.example/a.png)`,
  `![v](https://e.example/a.mp4)`,
  V,
  V.replace("https", "HTTPS"),
  `    ![p](${U})`,
  `<div>\n## b\n![p](${U})\n</div>`,
  `<!--\n\n## b\n\n![p](${U})\n\n-->`,
  `\`\n\n## b\n\n![p](${U})\n\n\``,
  `## T\n\n- \`code\n  ![p](${U})\``,
  `## T\n\n- ![p](${U})\n- two\n- three`,
  `## T\n\nsaid aloud ![p](${U})\n\n- shown`,
  `## T\n\n> ![p](${U})`,
  `a \`x\n![p](${U})\n\` b`,
  `![p][r]\n\n[r]: ${U}`,
  `<img src="${U}">`,
  `\`\`\`\n![p](${U})\n\`\`\``,
  `![p](<${U}>)`,
  `  ![p](${U}  )\n`,
  `![p](${U}\n)`,
  `![](${U})![](${U})`,
  `[![p](${U})](https://e.example/page)`,
  `## ![p](${U})\n\ntext`,
  `![p](${U})\n===`,
  `| a |\n|---|\n| ![p](${U}) |`,
  `> [!note]\n> ![p](${U})`,
  `- [ ] ![p](${U})`,
  `- a\n  - ![p](${U})`,
  `1. one\n\n       ![p](${U})`,
  `<div>\n\n## b\n\n![p](${U})\n\n</div>`,
  `<div>\n---\n![p](${U})\n</div>`,
  `<!--\n---\n![p](${U})\n-->`,
  `<pre>\n## b\n![p](${U})\n</pre>`,
  `text\n\n<!-- c\n![p](${U})`,
  `para <span>\n![p](${U})\n</span>`,
  `para \`code\n    ![p](${U})\n\` end`,
  `[a](x "\n![p](${U})\n")`,
  `## T\n\n[a\n![p](${U})\n](x)`,
  `## T\r\n\r\n![p](${U})`,
  `---\ntitle: x\n---\n![p](${U})`,
  `> a quote\n\n<video src="https://e.example/a.mp4" poster="${U}"></video>`,
  `~~~steps\n## one\n![p](${U})\n~~~`,
  `## T\n\n- ${V}\n- two`,
  `[1] ${V}`,
  `<${V}>`,
  `<!-- ![p](${U}) -->`,
  `Use \`![p](${U})\` here.`,
  `<!-- <img src="${U}"> -->`,
  // A code block under the title with a blank line in it: its second half is not the first paragraph.
  `## How to write a picture\n\`\`\`md\n# Title\n\nwords ![p](${U})\n\`\`\``,
  `## T\n~~~\nx\n\nwords ![p](${U})\n~~~`,
  `## T\n$$\nx\n\nwords ![p](${U})\n$$`,
  `## T\n<!--\n\nwords ![p](${U})\n\n-->`,
  `## T\n\n    words ![p](${U})`,
  // A first sentence that stops inside a code span.
  `a \`x ![p](${U}) ok. y\` z`,
  // The first lines of a long note, cut inside a code span.
  `a \`x\n![p](${U})\n${"b\n".repeat(30)}\` z`,
  // The title line taken off a note that opens a fence with it.
  `~~~\n![p](${U})\n~~~`,
  // A section that carries its own definition of a name an earlier one took.
  `[r]: /api/media/x.png\n\n## s\n\n![p][r]\n\n[r]: ${U}`,
  // A title line with the text right under it.
  `# Web\nhello ![p][^a](${U})`,
  '# Web\n`<video src="https://e.example/a.mp4"></video>. y`',
  `# Web\n![p](${U})`,
  // Text the website draws after taking comments and property lines out.
  `!<!-- x -->[p][r]\n\n[r]: ${U}`,
  `<details>\n<summary>How</summary>\n\`\`\`md\n<!-- a picture -->\n![p](${U})\n\`\`\`\n</details>`,
  `a ![p][r]\n\nsource:: notes\n[r]: ${U}`,
  `[[No such note|!]][p](${U})`,
  `a [[No such note|the plan!]][p][r]\n\n[r]: ${U}`,
  `<[[No such note|img]] src="${U}">`,
  // References with zeros in front, and line ends inside quotes that pair up wrongly.
  `<img src="&#000000047;&#000000047;e.example/a.png">`,
  `<img src="https&#x0000000003A;//e.example/a.png">`,
  `[x](/api/media/x.png)\n\na =" <img src="/\t/e.example/a.png">`,
  `<img title='="' src="/\n/e.example/a.png">`,
  // Definitions whose names only look like a footnote's.
  `![p][^a b]\n\n[^a b]: ${U}`,
  `![p][\\[^a]\n\n[\\[^a]: ${U}`,
  `![x](http://onden.invalid/api/media/a)![y](${U})`,
  // A plain form inside another's address.
  `![p](//![u@e.example/S](/api/media/y))`,
  `![p][r]\n\n[r]: //![u@e.example/S](/api/media/y)`,
  `\`\` <video src="/api/media/v.mp4" poster="https:![u@e.example/S](https://a.example/b)"> \`\`</video>`,
  // A video's address in other spellings.
  ...["https:youtu.be/dQw4w9WgXcQ", "https:/youtu.be/dQw4w9WgXcQ", "https://'@youtu.be/dQw4w9WgXcQ", "https://youtu&period;be/dQw4w9WgXcQ", "https://&yopf;outu.be/dQw4w9WgXcQ"]
    .flatMap((address) => [`[](${address})`, `<${address}>`]),
  `<https://![u@youtu.be/dQw4w9WgXcQ](/api/media/y)>`,
  `[][r]\n\n[r]: ${V}`,
  // A video link whose words end it early, or are the address once their look is taken off; and ordinary ones after a lone sign.
  "一份 $5，看[影片 $3](https://youtu.be/dQw4w9WgXcQ)",
  "成本 $a，見[售價$b](https://youtu.be/dQw4w9WgXcQ)",
  "見[https:/*/youtu.be/dQw4w9WgXcQ*](https://youtu.be/dQw4w9WgXcQ)",
  "見[https:/~~/youtu.be/dQw4w9WgXcQ~~](https://youtu.be/dQw4w9WgXcQ)",
  "| a |\n|---|\n| [影片|二](https://youtu.be/dQw4w9WgXcQ) |",
  '| a |\n|---|\n| [影片](https://youtu.be/dQw4w9WgXcQ "一|二") |',
  "> [!note](https://youtu.be/dQw4w9WgXcQ)",
  "- [x](https://youtu.be/dQw4w9WgXcQ)",
  "一份 $5，看[*影片*](https://youtu.be/dQw4w9WgXcQ) 和 $3",
  '看[影片](https://youtu.be/dQw4w9WgXcQ "第一集。第二集") 再說。',
  // A name with a space before the host, and a footnote mark with a bracket in its name (taken out by the website).
  "![p][r]\n\n[r]: <// @e.example/a.png>",
  "![p](<// @e.example/a.png>)",
  '`<video src="/api/media/v.mp4" poster="// @e.example/a.png">`</video>',
  // An address that runs on over a link, and marks that take the start of one or hold a tag.
  "見 https://a.example/x，[影片](https://youtu.be/dQw4w9WgXcQ)",
  "見 www.a.example[影片](https://youtu.be/dQw4w9WgXcQ)",
  "見 https://a.example/x，[文件](https://b.example/y)[影片](https://youtu.be/dQw4w9WgXcQ)",
  "見 https://a.example/x![圖](https://b.example/y.png)[影片](https://youtu.be/dQw4w9WgXcQ)",
  "# 標題\n\n註[^1[影片](https://youtu.be/dQw4w9WgXcQ)",
  '# 標題\n\n<[^a<b>]video src="https://e.example/a.mp4"></video>',
  '`<img src="https: @e.example/a.png">`',
  '`<img src="/\\ @e.example/a.png">`',
  'hi `<video src="/api/media/v.mp4" poster="/[^a[b]/e.example/a.png">`</video>',
  'hi `<[^a[b]video src="https://e.example/a.mp4">`</video>',
  // A formula from one form's words to another's.
  `![價格 $5](/api/media/a.png) [價格 $3](${U})`,
  `![價格 $5](/api/media/a.png)\n字\n價格 $3](${U})`,
  "一份 $5，見[票價 $3](https://b.example/x)，[影片](https://youtu.be/dQw4w9WgXcQ)",
];

const requested = (root: ParentNode): string[] => [...root.querySelectorAll("img, video, audio, source, iframe")]
  .flatMap((el) => [el.getAttribute("src"), el.getAttribute("poster")])
  .filter((address): address is string => !!address && isOutsideAddress(address));

/** The title a note is drawn under: its first line with words. */
const titleOf = (note: string): string => (note.split("\n").find((line) => line.trim() !== "") ?? "Web").replace(/^\s*#{1,6}\s+/, "").trim();

/** Ranges a part embed could show (a person picks where one starts and ends): from each line, up to each line, and
 *  from each backquote or bracket on. */
function ranges(note: string): string[] {
  const starts = [0, ...[...note.matchAll(/\n|(?=[`[<!])/g)].map((match) => match.index + match[0].length)];
  const ends = [...note.matchAll(/\n|(?<=[`\])>])/g)].map((match) => match.index);
  return [...new Set([...starts.map((from) => note.slice(from)), ...ends.map((to) => note.slice(0, to))].map((part) => part.trim()).filter(Boolean))];
}

/** The home page's blocks that draw a note: its card in a tag view and on its own, and its first paragraph. */
function website(note: string): React.ReactElement {
  const nodes = [node({ id: "w1", title: titleOf(note), attrs: published, label_tag_ids: ["tA"], markdown: note })];
  const blocks = [
    { type: "tag_view", props: { id: "tv", tagId: "tA", viewId: "", viewKind: "cards", limit: 6, sort: "new" } },
    { type: "note", props: { id: "nc", noteId: "w1", blockId: "", display: "card" } },
    { type: "note", props: { id: "nf", noteId: "w1", blockId: "", display: "first" } },
  ];
  const design: SiteDesignV2 = { ...defaultDesignV2({}), home: { root: { props: {} }, content: blocks } };
  const metadata = buildEditorMeta({ nodes, tags: [tag({ id: "tA", name: "t" })], notes: studioNotes(nodes, []), design, renderMarkdown: makeMarkdownRenderer(nodes, () => {}) });
  const [list, card, first] = blocks.map((block) => ({ ...block.props, puck: { metadata } }));
  return <>{TagView(list!)}{NoteView(card!)}{NoteView(first!)}</>;
}

async function drawn(note: string): Promise<Set<string>> {
  const found: string[] = [];
  const take = async (ui: React.ReactElement) => {
    const view = render(ui);
    await act(async () => {});
    found.push(...requested(view.container));
    view.unmount();
  };
  await take(<NotePreview nodes={[]}>{note}</NotePreview>);
  await take(<MarkdownRenderer nodes={[]} profile="published">{note}</MarkdownRenderer>);
  const card = { id: "n1", type: "card", selected: false, data: { label: "Card", content: note } } as unknown as Parameters<typeof CardNode>[0];
  await take(<CardNode {...card} />);
  await take(website(note));
  // The text the screens cut out of a note before drawing it.
  const published = async (text: string) => take(<MarkdownRenderer nodes={[]} profile="published">{text}</MarkdownRenderer>);
  // The website takes comments and property lines out first, and writes a link to a note not on the site as words.
  const read = withInertLinks(readerMarkdown(note), () => false, "(private)");
  await published(read);
  await published(firstSentence(firstParagraph({ title: titleOf(read), markdown: read })));
  const title = titleOf(note);
  await published(firstSentence(firstParagraph({ title, markdown: note })));
  for (const part of ranges(note)) await published(part);
  await published(withoutHandwritingPages(bodyAfterTitle(note, title), 1));
  await published(withoutCover(bodyAfterTitle(note, title), coverOf(note)));
  const excerpt = embedExcerpt({ kind: "note", node: { id: "w1" }, heading: null } as unknown as Parameters<typeof embedExcerpt>[0], note);
  if (excerpt) await published(excerpt.text);
  for (const heading of note.match(/^#{1,6} .+$/gm) ?? []) await published(extractSection(note, heading.replace(/^#+ /, "")) ?? "");
  for (const page of pagesOf(note)) {
    for (const layout of LAYOUT_IDS) await take(<SlideView page={page} layout={layout} vars={vars} render={slideRenderer([], null)} />);
    if (page.notes) await take(<>{slideRenderer([], null)(page.notes)}</>);
  }
  const doc = `${note.replace(/\r\n/g, "\n")}\n\nend`;
  const parent = document.body.appendChild(document.createElement("div"));
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [new Compartment().of(markdown({ base: markdownLanguage })), editorEmbeds(() => ({ nodes: [], from: null }))] }),
  });
  act(() => { view.dispatch({ effects: embedEditorFocus.of(true) }); });
  found.push(...requested(view.dom));
  view.destroy();
  parent.remove();
  return new Set(found);
}

/** Lines that open, close or sit inside the constructs a cut can split. */
const PIECES = [
  "## T", "# Title", "words", `words ![p](${U})`, `![p](${U})`, `![p][r]`, `[r]: ${U}`, "[r]: /api/media/x.png", "", "", "",
  "```", "```md", "~~~", "$$", "<!--", "-->", "<div>", "</div>", "`", "- item", "> quote", `    words ![p](${U})`, `  words ![p](${U})`,
  "<!-- x -->", "k:: v", "a !<!-- x -->[p][r]", `[[No|a!]][p](${U})`, "[[No|a!]][p][r]", '<img src="&#000000047;&#000000047;e.example/a.png">', 'a ="', '<img src="/\t/e.example/a.png">', `看${V}，`, "![p][^a b]", `[^a b]: ${U}`, "a `x", "ok. y` z", "---", "| a |", V, "# Web", "# Web", `![p][^a](${U})`, "`<video src=\"https://e.example/a.mp4\"></video>. y`",
];

/** Small deterministic generator (mulberry32): a failure is replayed by its seed. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `count` random notes the check says load nothing from outside. */
function quietNotes(seed: number, count: number): string[] {
  const next = random(seed);
  const notes: string[] = [];
  while (notes.length < count) {
    const note = Array.from({ length: 2 + Math.floor(next() * 7) }, () => PIECES[Math.floor(next() * PIECES.length)]!).join("\n");
    // Only notes holding an address can be missed.
    if (note.includes("e.example") && outsideContentOf(note).size === 0) notes.push(note);
  }
  return notes;
}

/** What someone looking for a way past the check adds to a note: the marks each reading of a text turns on. */
const WORD = "SECRETSECR";
const ADDED = [
  WORD, `<${WORD}`, `>${WORD}`, ` ${WORD}`, `，${WORD}`, `)${WORD}`, `/${WORD}`, `\\>${WORD}`, `&v=${WORD}`, `//${WORD}.example/s.png`, `https://${WORD}.example/s.png`,
  `![p](https://${WORD}.example/s.png)`, `[p](https://${WORD}.example/s.png)`, `[r]: https://${WORD}.example/s.png`, `<img src="https://${WORD}.example/s.png">`,
  `/src=//${WORD}.example/s.png`, `&#47;${WORD}.example/s.png`, `\\&#47;${WORD}.example/s.png`, `\t/${WORD}.example/s.png`, `https://youtu.be/${WORD}`, `[](https://youtu.be/${WORD})`,
  "\n", "\n\n", "`", "```", "\"", "'", "<", ">", "(", ")", "!", "[", "]", "\\", "/", "&#47;", "<?", "?>", "<pre>", "</pre>", "<!--", "-->", "<img ", "<video ", "</video>",
  "//![u@", "https:[u@", "](/api/media/y)", `](${U})`, "[*w*](", "https:youtu.be/", "&period;", "@",
  "src=", 'src="', "src=/", 'poster="/', "data:a/b;base64,", "![p](", "![p][r]", "[r]: ", "\nk:: v\n", "[[No|!]]", "[[No|/]]", "[^a]", "[^a[b]", "[^a<b>]", "// @", "<b>x</b>",
  // A form the check reads as safe, standing where an address goes on.
  `//![u@${WORD}.example/s](/api/media/y)`, `//[u@${WORD}.example/s](/api/media/y)`, `https:[u@${WORD}.example/s](https://e.example/b)`, `//[u@${WORD}.example/s](${U})`,
  // A video link whose whole label is styled, and a video address written another way.
  `[*v*](https://youtu.be/${WORD})`, `[**v**](https://youtu.be/${WORD})`, `[](https:youtu.be/${WORD})`, `<https:youtu.be/${WORD}>`, `[](https://youtu&period;be/${WORD})`,
  // A footnote mark that takes a link's start away, and an address that runs on over it.
  `[^1[v](https://youtu.be/${WORD})`, `https://a.example/x，[v](https://youtu.be/${WORD})`, `www.a.example[v](https://youtu.be/${WORD})`, "https://a.example/x，", "www.a.example/",
  // Signs that end a link early, and such a link.
  `[v](https://youtu.be/${WORD} "a. b")`, `[v](https://youtu.be/${WORD} "第一集。第二集")`, "$", "|", "$5 ", "![o $5](/api/media/y.png)", `[o $5](https://a.example/b)`, `[p $3](https://${WORD}.example/s.png)`, `$3](https://${WORD}.example/s.png)`, `[v$](https://youtu.be/${WORD})`, `[v|w](https://youtu.be/${WORD})`, `[https:/*/youtu.be/${WORD}*](https://youtu.be/${WORD})`,
];
/** Around an address, what may make a screen fetch it; and inside code marks, a place that takes them for words. */
const HOLDERS: Array<[string, string]> = [["![p](", ")"], ["![p](<", ">)"], ["![p](\n", "\n)"], ["[](", ")"], ["[*w*](", ")"], ["$5 [w$](", ")"], ["![o $5](/api/media/y.png) [w $3](", ")"], ["$5 [w $3](https://a.example/b)，[v](", ")"], ["| a |\n|---|\n| [v|w](", ") |"], ["[![o](/api/media/x.png)](", ")"], ["[](<", ">)"], ["<", ">"], ["", ""], ['<img src="', '">'], ["<img src=", ">"], ["<img src='", "'>"], ['<video src="', '"></video>'], ['<video poster="', '" src="/api/media/v.mp4"></video>'], ["<img data:a/b;base64,/src=", ">"], ['<pre>\n<img\n\nsrc="', '">\n</pre>']];
const AROUND: Array<[string, string]> = [["", ""], ["", ""], ["`", "`"], ["<div>`", "`</div>"], ['a =" `', "`"], ["`<?`\n<pre> ?>\n", "\n</pre>"], ["<!-- x -->", ""], ["# Web\n", ". y"]];
/** Ways to write the start of an address, and what may look like the end of one the note had. */
const STARTS = ["https://", "//", "/\t/", "&#47;/", "\\&#47;", "&#0047;&#x2f;", "https&colon;//", "\\\\", "/\nk:: v\n/", "ht\ntps://", "/<!-- x -->/", "/[[No|/]]", "// @", "https: @", "/[^a[b]/"];
const ENDS = ["<", ">", " ", ")", "(", "\\)", "\\>", "，", '"', "'", "&rpar;", "\n", "\t", "/", "?", "#", "&", "`"];
const VIDEO = "https://www.youtube.com/watch?x=";
/** Starts of an address that end in the first words of a plain link or picture, and where that one goes. */
const AROUND_PLAIN = ["//", "https:", "http://", "https://a", "/\t/"];
const PLAIN_ENDS = ["/api/media/y", U, "https://a.example/b"];
const VIDEO_HOSTS = ["youtu.be", "youtu&period;be", "youtu%2Ebe", "'@youtu.be", "a b@youtu.be", "&yopf;outu.be", "![u@youtu.be"];
/** Whether loading `address` tells someone else the added word: a path on Onden itself does not. */
const tellsElsewhere = (address: string): boolean => address.toUpperCase().includes(WORD)
  && ["http://onden.invalid", "https://elsewhere.invalid"].some((page) => !URL.canParse(address, page) || new URL(address, page).origin !== page);
/** A note, and the same note with a line added that hides an address, or with things put in anywhere. */
function madeWorse(next: () => number): [before: string, after: string] {
  const pick = <T,>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!;
  // The home page draws the first paragraph under a title with its footnote marks taken out: some notes start like that.
  const title = next() < 0.4 ? "# T\n\nhi " : "";
  const before = title + [`![o](${U})`, `[f](${V})`, ...Array.from({ length: Math.floor(next() * 4) }, () => pick(PIECES))].join(pick(["\n", "\n\n"]));
  if (next() < 0.7) {
    const [open, close] = pick(HOLDERS);
    const [left, right] = pick(AROUND);
    const address = pick([`${pick(STARTS)}${WORD}.example/s.png`, `${U}${pick(ENDS)}${WORD}`, `${VIDEO}${pick(ENDS)}&v=${WORD}`,
      `${pick(AROUND_PLAIN)}${pick(["!", ""])}[u@${WORD}.example/s](${pick(PLAIN_ENDS)})`, `https:${pick(["", "/", "//"])}${pick(VIDEO_HOSTS)}/${WORD}${pick(["", "", "](/api/media/y)"])}`]);
    const line = left + open + address + close + right;
    return [before, title && next() < 0.7 ? `# T\n\nhi ${line}\n${before.slice(title.length)}` : next() < 0.5 ? `${before}\n${line}` : `${line}\n\n${before}`];
  }
  let after = before;
  for (let times = 1 + Math.floor(next() * 5); times > 0; times--) {
    const at = Math.floor(next() * (after.length + 1));
    after = after.slice(0, at) + pick(ADDED) + after.slice(at);
  }
  return [before, after];
}

const SEEDS = [
  fixedCase(41024, "a run that found a way of writing the check missed"),
  fixedCase(902180, "a second such run"),
  seedFrom("OUTSIDE_SEED"),
];
const QUIET_NOTES = 40;
const WORSE_NOTES = 120;

describe("what a note would load, against what the app draws", () => {
  it.each(SEEDS)("draws nothing from outside for random notes it calls quiet (seed %i)", async (seed) => {
    for (const note of quietNotes(seed, QUIET_NOTES)) {
      expect({ seed, note, drawn: [...(await drawn(note))] }).toEqual({ seed, note, drawn: [] });
    }
  }, 240_000);

  it.each(SEEDS)("sees something new wherever an added word reaches an address a screen asks for (seed %i)", async (seed) => {
    const next = random(seed);
    let reached = 0;
    for (let i = 0; i < WORSE_NOTES; i++) {
      const [before, after] = madeWorse(next);
      const asked = [...(await drawn(after))].filter(tellsElsewhere);
      if (!asked.length) continue;
      reached++;
      const had = outsideContentOf(before);
      expect({ seed, before, after, asked, new: [...outsideContentOf(after)].some((entry) => !had.has(entry)) }).toEqual({ seed, before, after, asked, new: true });
    }
    // Many did reach one: otherwise this would show nothing.
    expect(reached).toBeGreaterThan(WORSE_NOTES / 10);
  }, 240_000);

  it("has every outside address any view asks for", async () => {
    const missed: Array<[string, string]> = [];
    let seen = 0;
    for (const note of NOTES) {
      const answer = [...outsideContentOf(note)];
      for (const address of await drawn(note)) {
        seen++;
        // A paragraph that is not plain is an entry as it is written, references and all.
        const named = answer.some((one) => one.toLowerCase().includes(address.toLowerCase())) || answer.some((one) => !/^(?:https?:)?\/\S*( drawn)?$/i.test(one) || /youtu/i.test(one));
        if (!named) missed.push([note, address]);
      }
    }
    expect(missed).toEqual([]);
    // The views did draw: an empty page would miss nothing.
    expect(seen).toBeGreaterThan(20);
  }, 120_000);
});
