// A settings heading is set in capitals (`.settings-section-title`, styles/global.css). A heading that shows a
// name the person gave — a space, a member, a sticker set — keeps their spelling: it also carries
// `settings-section-title--name`. The same mistake reached two pages one after the other, so it is checked here.
// A failure names the file and line: add `settings-section-title--name` to that heading's class.
// Not covered: a class written as an expression (`className={…}`), and a name put in a variable first and shown as
// `{title}`; such a heading is checked by review.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { if (name !== "test" && name !== "node_modules") walk(path, out); }
    else if (/\.tsx$/.test(name) && !/\.test\./.test(name)) out.push(path);
  }
  return out;
}

// A heading's content, with the words of the interface (string literals) taken out, that reads a person's or a
// thing's name: `person.name`, `spaceLabel(…)`, `setLabel(setName)`.
const SHOWS_A_NAME = /\.name\b|[a-z]Label\(|setName|displayName/;
const HEADING = /<h([1-6])\s+className="(settings-section-title[^"]*)"[^>]*>([\s\S]*?)<\/h\1>/g;

function namedHeadingsInCapitals(source: string): number[] {
  const lines: number[] = [];
  for (const m of source.matchAll(HEADING)) {
    const [, , classes, content] = m;
    const code = content.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');
    if (SHOWS_A_NAME.test(code) && !classes.split(/\s+/).includes("settings-section-title--name")) {
      lines.push(source.slice(0, m.index).split("\n").length);
    }
  }
  return lines;
}

describe("a settings heading keeps the spelling of a name the person gave", () => {
  it("sees what it looks for", () => {
    expect(namedHeadingsInCapitals('<h3 className="settings-section-title">{person.name}</h3>')).toEqual([1]);
    expect(namedHeadingsInCapitals('<h3 className="settings-section-title">{t("Who is in {space}", { space: spaceLabel(s) })}</h3>')).toEqual([1]);
    expect(namedHeadingsInCapitals('<h3 className="settings-section-title settings-section-title--name">{person.name}</h3>')).toEqual([]);
    expect(namedHeadingsInCapitals('<h4 className="settings-section-title">{t("Recently deleted stickers")}</h4>')).toEqual([]);
  });

  it("every such heading in the app", () => {
    const found = walk(SRC).flatMap((path) =>
      namedHeadingsInCapitals(readFileSync(path, "utf8")).map((line) => `${relative(SRC, path).split(sep).join("/")}:${line}`));
    expect(found, "add settings-section-title--name to these headings").toEqual([]);
  });
});
