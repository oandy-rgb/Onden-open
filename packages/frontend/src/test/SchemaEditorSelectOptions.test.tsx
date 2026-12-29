import { describe, it, expect } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { SchemaEditor, type FieldDef } from "../components/TagsPanel";
import { parseOptionList } from "../lib/tagFieldEdits";

let latest: FieldDef[] = [];
function Harness() {
  const [fields, setFields] = useState<FieldDef[]>([{ name: "status", type: "select", options: [] }]);
  latest = fields;
  return <SchemaEditor fields={fields} onChange={setFields} />;
}

describe("select field options box", () => {
  it("keeps separators while typing, key by key, and saves the parsed list", () => {
    render(<Harness />);
    const box = screen.getByPlaceholderText(/options \(comma-separated/) as HTMLInputElement;
    let text = "";
    for (const ch of "待辦,進行中，完成、") {
      text += ch;
      fireEvent.change(box, { target: { value: text } });
      expect(box.value).toBe(text);
    }
    expect(latest[0].options).toEqual(["待辦", "進行中", "完成"]);
    fireEvent.blur(box);
    expect(box.value).toBe("待辦, 進行中, 完成");
  });

  it("parseOptionList accepts , ， 、 and drops blanks", () => {
    expect(parseOptionList(" a,b，c、 ,, d ")).toEqual(["a", "b", "c", "d"]);
  });
});
