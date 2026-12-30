import { describe, expect, it } from "vitest";
import { isOutsideAddress } from "./outside.js";
import { outsideContentOf, outsidePictureOf } from "./outsideContent.js";

const found = (text: string): string[] => [...outsideContentOf(`${text}\n`)];
const counts = (text: string): boolean => found(text).length > 0;

describe("what a note fetches from outside", () => {
  it("is nothing for Onden's own files, inline data, links and lists of links", () => {
    for (const text of [
      "![](/api/media/a.png) ![](data:image/png;base64,AA==) ![[some note]]",
      "[l](https://e.example/a.png) https://e.example/b <https://e.example/c>",
      "- [one](https://e.example/1)\n- https://e.example/2",
      "| a | b |\n|---|---|\n| [l](https://e.example/1) | https://e.example/2 |",
      "[r]: https://e.example/a\n\nsee [r]",
      "![own](/api/media/a.png)\n\n[l](https://e.example/a)\n\n[^1]: https://e.example/note",
      "a tag <b>x</b>\n\nthen https://e.example/b",
      "<!-- a comment -->\n\nthen https://e.example/b",
      "![](data:image/png;base64,iVBORw0//KGgo+//a/b==)",
      "half // a comment in code, and a:b",
    ]) expect([text, found(text)]).toEqual([text, []]);
  });

  it("counts every way of writing a picture, a player or a frame, wherever it is drawn", () => {
    const a = "https://e.example/a.png";
    for (const text of [
      `\`![](${a})\``,
      "```\n![p](" + a + ")\n```",
      `<iframe src="https://e.example/frame"></iframe>`,
      `![p](https&colon;//e.example/a.png)`,
      `!\\[p](https\\://e.example/a.png)`,
      `<img src="https&#58//e.example/a.png">`,
      `<img src="ht&Tab;tps://e.example/a.png">`,
      `<img src="ht\ntps://e.example/a.png">`,
      `<img src="\\\\e.example\\a.png">`,
      `<img src="////e.example/a.png">`,
      `<pre>\n<img\n\nsrc="${a}">\n</pre>`,
      `![p][r]\n\nwords\n\n[r]:\n${a}`,
      `# Web\nhello ![p][^a](${a})`,
      // HTML reads a numbered reference with any number of zeros, and an address without the tabs and line ends in it.
      `<img src="&#000000047;&#000000047;e.example/a.png">`,
      `<img src="https&#x0000000003A;//e.example/a.png">`,
      `a =" <img src="/\t/e.example/a.png">`,
      `<img title='="' src="/\n/e.example/a.png">`,
      `<img src="\u0001//e.example/a.png">`,
      `<img src="ht\ttp\ns:\t//e.example/a.png">`,
      // The first address is not Onden's: it names a host of its own, whatever that host is called.
      `![x](http://onden.invalid/api/media/a)![y](${a})`,
      `![x](//onden.invalid/api/media/a)`,
      // A definition, not a footnote: a footnote's name has no space and no escaped bracket.
      `![p][^a b]\n\n[^a b]: ${a}`,
      `![p][\\[^a]\n\n[\\[^a]: ${a}`,
      // A picture once the website has taken the comment out.
      `!<!-- x -->[p][r]\n\n[r]: ${a}`,
      '# Web\n`<video src="https://e.example/a.mp4"></video>. y`',
      // Each reads one thing in the text and another on a screen.
      `<div>\`<img data:a/b;base64,/src=//e.example/S.png>\`</div>`,
      `\`<video src="\\&#47;e.example/S.mp4">\`</video>`,
      `\`<?\`\n<pre> ?>\n\`<video\`\n\nsrc="https://e.example/S.mp4"></video>\n</pre>`,
      `<video src="/api/media/v.mp4" poster="/\nk:: v\n/e.example/S.png"></video>`,
      `![p](\n${a}\n)`,
      `<img [a](/api/media/a.png) src=${a}>`,
      // A plain form inside another's address: what is left without it is no address, what is written is one.
      `![p](//![u@s.example/S](/api/media/y))`,
      `![p][r]\n\n[r]: //![u@s.example/S](/api/media/y)`,
      `\`\` <video src="/api/media/v.mp4" poster="https:![u@s.example/S](/api/media/y)"> \`\`</video>`,
      `\`<img src="//[u@s.example/S](/api/media/y)">\``,
      `<img src="/<b>/s.example/S.png">`,
      `![p][r]\n\n[r]: //[u@s.example/S](/api/media/y)`,
      // A space may stand in the name before a host, however long, though not start the host.
      `![p][r]\n\n[r]: <// @s.example/S.png>`,
      `![p](<// @s.example/S.png>)`,
      `\`<video src="/api/media/v.mp4" poster="//${" ".repeat(2000)}@s.example/S.png">\`</video>`,
      ...["https: @", "http: @", "/\\ @", "// a b@"].map((start) => `\`<img src="${start}s.example/S.png">\``),
      // A footnote mark goes whatever its name holds, and however long that is.
      ...["[^a[b]", "[^![b]", `[^${"a".repeat(3000)}]`].flatMap((mark) => [
        `hi \`<video src="/api/media/v.mp4" poster="/${mark}/s.example/S.png">\`</video>`,
        `hi \`<${mark}video src="https://s.example/S.mp4">\`</video>`]),
      // Two marks, one inside the other's way, and a tag in one: the website takes the marks out first.
      `<[^a<b>]video src="https://e.example/S.mp4"></video>`,
      `hi ![^a<b>][p](${a})`,
      // A formula from one form's words to another's takes the first one's address away.
      `![價格 $5](/api/media/a.png) [價格 $3](${a})`,
      `![價格 $5](/api/media/a.png)\n中間的字\n價格 $3](${a})`,
      `![o](/api/media/a.png "$5") [價格 $3](${a})`,
      ...["https:[", "https:![", "http:["].map((start) => `\`\` <video src="/api/media/v.mp4" poster="${start}u@s.example/S](https://a.example/b)"> \`\`</video>`),
    ]) expect([text, counts(text)]).toEqual([text, true]);
  });

  it("counts a video site's address wherever it stands: a bare one is drawn as its player", () => {
    for (const address of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://youtu.be/dQw4w9WgXcQ", "https://vimeo.com/123456"]) {
      expect([address, counts(`words ${address} more`)]).toEqual([address, true]);
    }
    const id = "dQw4w9WgXcQ";
    for (const text of [
      // Every spelling a browser reads as the site's host.
      ...[`https:youtu.be/${id}`, `https:/youtu.be/${id}`, `https:\\\\youtu.be/${id}`, `https://'@youtu.be/${id}`, `https://a:b@youtu.be/${id}`,
        `https://youtu&period;be/${id}`, `https://youtu%2Ebe/${id}`, `https://youtu&percnt;2Ebe/${id}`, `https://&yopf;outu.be/${id}`, `https://ｙoutu.be/${id}`, `https://youtu.be:443/${id}`,
        `HTTPS:youtu.be/${id}`, `https://"@youtu.be/${id}`, `https&colon;youtu&period;be/${id}`, `https://www&period;youtube&period;com/watch?v=${id}`]
        .flatMap((address) => [`[](${address})`, `<${address}>`]),
      `[](<https://a b@youtu.be/${id}>)`,
      `<https://![u@youtu.be/${id}](/api/media/y)>`,
      `[](https://![u@youtu.be/${id}](/api/media/y))`,
      `<iframe src="https://vime&ordm.com/123456"></iframe>`,
      `[][r]\n\n[r]: https://youtu.be/${id}`,
      // A link whose words end it early, or are the address once their look is taken off.
      `一份 $5，看[影片 $3](https://youtu.be/${id})`,
      `| a |\n|---|\n| [影片|二](https://youtu.be/${id}) |`,
      `| a |\n|---|\n| [影片](https://youtu.be/${id} "一|二") |`,
      `> [!note](https://youtu.be/${id})`,
      `見[https:/*/youtu.be/${id}*](https://youtu.be/${id})`,
      `見[https:/_/youtu.be/${id}_](https://youtu.be/${id})`,
      `見[https&colon;/~~/youtu.be/${id}~~](https://youtu.be/${id})`,
      // An address before it runs on over the link's `[`, and the one inside is left on its own.
      ...["，", "。", "）", "*", ""].flatMap((sign) => ["https://a.example/x", "www.a.example"].map((before) => `見 ${before}${sign}[影片](https://youtu.be/${id})`)),
      `見 https://a.example/x，[看 這支](https://youtu.be/${id})`,
      `見 https://a.example/x，[文件](https://b.example/y)，[影片](https://youtu.be/${id})`,
      `見 https://a.example/x，![圖](/api/media/a.png)，[影片](https://youtu.be/${id})`,
      `註[^1[影片](https://youtu.be/${id})`,
      // A full stop in the title: the home page's first sentence ends there, and the address is left bare.
      ...["第一集。第二集", "完整版！必看", "Part 1. The talk", "(a) *b*"].map((title) => `看[影片](https://youtu.be/${id} "${title}")`),
      // A link before it that a formula cuts open: its address runs on.
      `一份 $5，見[票價 $3](https://b.example/x)，[影片](https://youtu.be/${id})`,
    ]) expect([text, counts(text)]).toEqual([text, true]);
    // Ordinary words stay a link, whatever their look, and so does any link beside no picture and no video.
    expect(found("一份 $5，見[票價 $3](https://b.example/x)、[a/b: C++](https://b.example/y)")).toEqual([]);
    for (const words of ["影片", "*這支影片*", "**第 3 集**（上）", "Part 2, the talk", "~~舊的~~"]) {
      const text = `一份 $5，看[${words}](https://youtu.be/${id}) 再說`;
      expect([text, counts(text)]).toEqual([text, false]);
    }
    for (const text of [`見 https://a.example/x ，[影片](https://youtu.be/${id})`, `[文件](https://a.example/x)，[影片](https://youtu.be/${id})`, `註[^1]，[影片](https://youtu.be/${id})`]) {
      expect([text, counts(text)]).toEqual([text, false]);
    }
  });

  it("keeps two addresses apart that differ only past what may look like an end", () => {
    for (const [one, two] of [
      [`[o](https://e.example/a.png)`, `[p](https://e.example/a.png<x)`],
      [`![o](https://e.example/a.png)`, `![o](https://e.example/a.png)\n![p](https://e.example/a.png<x)`],
      [`![o](https://e.example/a.png)`, `![o](https://e.example/a.png)\n![p](https://e.example/a.png>x)`],
      [`![o](https://e.example/a.png)`, `![o](https://e.example/a.png)\na =" \`<img src="https://e.example/a.png x">\``],
      [`![o](https://e.example/a.png) ![o](https://e.example/a.png/)`, `![o](https://e.example/a.png) ![p](<https://e.example/a.png\\>x>)`],
      [`[a](https://www.youtube.com/watch?x=，&v=dQw4w9WgXcQ)`, `[](https://www.youtube.com/watch?x=，&v=aaaaaaaaaaa)`],
      [`https://www.youtube.com/watch?x=，&v=dQw4w9WgXcQ`, `https://www.youtube.com/watch?x=，&v=aaaaaaaaaaa`],
      // An address that only stood there, and the same line after a tag's start.
      [`https://e.example/S.png\n`, `<pre>\n<img src="\n\nhttps://e.example/S.png\n\n">\n</pre>`],
      [`see [this](https://e.example/S.png)`, `see !\\[this](https://e.example/S.png)`],
      [`![p](https://e.example/a.png\\)x)`, `![p](https://e.example/a.png\\)y)`],
      [`![p](https://e.example/a.png&rpar;x)`, `![p](https://e.example/a.png&rpar;y)`],
      [`![p](https://e.example/a.png(x)y)`, `![p](https://e.example/a.png(x)z)`],
      [`<img src=https://e.example/a.png)x>`, `<img src=https://e.example/a.png)y>`],
      [`![p](<https://e.example/a.png)x>)`, `![p](<https://e.example/a.png)y>)`],
      [`<img src="https://e.example/a.png x">`, `<img src="https://e.example/a.png y">`],
    ] as const) expect([two, found(two).every((entry) => found(one).includes(entry))]).toEqual([two, false]);
  });

  it("counts what publishing puts together: comments out, links to notes not on the site as their words", () => {
    for (const text of [
      "[[No such note|!]][p](https://e.example/a.png)",
      "a [[No such note|the plan!]][p][r]\n\n[r]: https://e.example/a.png",
      '<[[No such note|img]] src="https://e.example/a.png">',
      "![p](h[[No such note|ttps]]:/[[No such note|/]]e.example/a.png)",
      "![p](http<!-- x -->s:/<!-- y -->/e.example/a.png)",
    ]) expect([text, counts(text)]).toEqual([text, true]);
    expect(found("[[A note|its words]] and [l](https://e.example/a)")).toEqual([]);
  });

  it("tells a picture from the link it was, and nothing apart that only moved or changed around it", () => {
    const own = "![own](/api/media/a.png)";
    const a = "https://e.example/a.png";
    const film = "https://youtu.be/dQw4w9WgXcQ";
    const brings = (before: string, after: string): boolean => {
      const had = outsideContentOf(before);
      return [...outsideContentOf(after)].some((one) => !had.has(one));
    };
    for (const [before, after] of [
      [`${own} and [more](${a})`, `${own} and ![more](${a})`],
      [`${own} and [more](<${a}>)`, `${own} and ![more](<${a}>)`],
      [`${own} and [a [b]](${a})`, `${own} and ![a [b]](${a})`],
      [`${own} and [more](${a})`, `${own} and <img src="${a}">`],
      [`${own} [p][r]\n\n[r]: ${a}`, `${own} ![p][r]\n\n[r]: ${a}`],
      [`see [this](${film}) for more`, `see ${film} for more`],
      [`看 ${film}，再寫`, `看 ${film} ，再寫`],
      [`${own}\n\n![p](${a})`, `${own}\n\n![p](${a})\n\n![p](//![u@s.example/S](${a}))`],
      [own, `${own}\n\n![p](//[u@s.example/S](/api/media/y))`],
      [`![p](${a})`, `![p](${a})\n\n![p](//[u@s.example/S](${a}))`],
      [`![p](${a})`, `![p](${a})\n\n\`<img src="//[u@s.example/S](${a})">\``],
      [`see [words][r]\n\n[r]: ${film}`, `see [][r]\n\n[r]: ${film}`],
    ] as const) expect([before, after, brings(before, after)]).toEqual([before, after, true]);
    for (const [before, after] of [
      [`${own} and [more](${a})`, `${own} and, as said, [more](${a})`],
      [`![one](${a}) ![two](https://e.example/b.png)`, `![two](https://e.example/b.png)`],
      [`![one](${a})\n\n![two](https://e.example/b.png)`, `![two](https://e.example/b.png)\n\n![one](${a})\n\nmore`],
      [`${own} ![more](${a})`, `${own} [more](${a})`],
      [`${film}\n`, `see ${film} for more`],
      [`see ${film} for more`, `see [this](${film}) for more`],
      // Chinese runs on from an address with no space: a word changed there changes no address.
      [`![圖](${a})這是舊的說明。`, `![圖](${a})這是新的說明。`],
      [`影片在[這裡](${film})，看完再寫。`, `影片在[這裡](${film})，看完再做。`],
      [`看 ${film}，看完再寫。`, `看 ${film}，看完再做。`],
      [`${own}\n見[文件](${a})，先讀第一章。`, `${own}\n見[文件](${a})，先讀第二章。`],
      [`${own}\n看 ${a}`, `${own}\n${a}`],
      [`${own} [*the film*](${film}) one`, `${own} [*the film*](${film}) two`],
      [`${own} [note](/n/a-b) [film](${film}) one`, `${own} [note](/n/a-b) [film](${film}) two`],
      [`![own](/api/media/a.png "words") <kbd>K</kbd> <${a}><br>[l](${a} "words") one`, `![own](/api/media/a.png "words") <kbd>K</kbd> <${a}><br>[l](${a} "words") two`],
      [`R&eacute;sum&eacute;, see ${a} one`, `R&eacute;sum&eacute;, see ${a} two`],
      [`words\n\n<img src="${a}">\n`, `<img src="${a}">\n\nwords, changed`],
    ] as const) expect([before, after, brings(before, after)]).toEqual([before, after, false]);
  });

  it("reads a note made to be slow at once", () => {
    for (const piece of ["![^a", "[^a]", "[^a[", "[^", "// @", "https: @", "[$v](https://youtu.be/a)", "，[v](https://youtu.be/a)", "https://a，[v](https://youtu.be/a)", "https:a", "![", "![a](", "<a ", "<!-- ", "[[a|!]]", "//e.example/a", "![a](//e.example/b) ", "[a]: //e.example ", "<a b='//e.example/x' ", "https:", "[](https://a@", "&x;//a/", "<b>![a](/b)", "<https://e.example/a>"]) {
      const text = `${piece.repeat(Math.ceil(200_000 / piece.length))} [v](https://youtu.be/a)`;
      const started = performance.now();
      outsideContentOf(text);
      expect([piece, performance.now() - started < 3000]).toEqual([piece, true]);
    }
  }, 60_000);

  it("reads a long note at once", () => {
    const section = "## Part\nwords $x$ <b>bold</b> ![p](/api/media/a.png) https://e.example/page\n\n- one\n- two\n\n";
    const long = section.repeat(1000);
    const started = performance.now();
    outsideContentOf(long);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("counts a property only where it is drawn as a picture", () => {
    const none = new Set<string>();
    expect(outsidePictureOf("source", "https://e.example/page", none)).toBeNull();
    expect(outsidePictureOf("Cover image", "https://e.example/page", none)).toBe("https://e.example/page");
    expect(outsidePictureOf("face", "https://e.example/page", new Set(["face"]))).toBe("https://e.example/page");
    expect(outsidePictureOf("cover", "ab12.png", none)).toBeNull();
  });

  it("reads a note whose brackets hold an address", () => {
    for (const text of ["[see https://a.example/x]", "[me@a.example]", "[x www.a.example]", "[source:: https://a.example/x]"]) {
      expect([text, found(text)]).toEqual([text, []]);
    }
  });

  it("counts what any of the places that draw a note would load", () => {
    const a = "https://e.example/a.png";
    const cases = [
      `![p](HTTPS://e.example/a.png)`,
      "$`a$ ![p](" + a + ") $b`$",
      "$$`\n\n![p](" + a + ")\n\n`$$",
      ...["script", "style", "textarea", "title", "template", "select"].map((tag) => `a <${tag}> ![p](${a}) </${tag}> b`),
      `a <script> <video src="${a}"></video> </script> b`,
      `<!-- ![p](${a}) -->`,
      `Use \`![p](${a})\` here.`,
      `<!-- <img src="${a}"> -->`,
      `![own](data:image/png;base64,AA==) \`![p](${a})\``,
      // The website's choice of a picture runs across a blank line.
      `![a\n\nb](${a})`,
    ];
    for (const text of cases) expect([text, counts(text)]).toEqual([text, true]);
  });
});
