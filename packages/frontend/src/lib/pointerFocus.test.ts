// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { installPointerFocusMarker } from "./pointerFocus";

const POINTER_FOCUS = "data-pointer-focus"; // what styles/global.css selects on

let uninstall: () => void;
beforeEach(() => { uninstall = installPointerFocusMarker(); });
afterEach(() => { uninstall(); document.body.innerHTML = ""; });

const add = (html: string): HTMLElement => {
  document.body.insertAdjacentHTML("beforeend", html);
  return document.body.lastElementChild as HTMLElement;
};
const touch = () => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
const key = (name: string) => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));

describe("pointer focus marker", () => {
  test("focus after a press is marked; the mark leaves with the focus", () => {
    const page = add('<div tabindex="0"></div>');
    touch();
    page.focus();
    expect(page.hasAttribute(POINTER_FOCUS)).toBe(true);
    key("z");
    expect(page.hasAttribute(POINTER_FOCUS)).toBe(true); // a shortcut on the drawing does not bring the ring up
    page.blur();
    expect(page.hasAttribute(POINTER_FOCUS)).toBe(false);
  });

  test("focus reached by a key is not marked", () => {
    const button = add("<button>a</button>");
    touch();
    key("Tab");
    button.focus();
    expect(button.hasAttribute(POINTER_FOCUS)).toBe(false);
  });

  test("a key or press stopped on the window (an open dialog does that) is still heard", () => {
    const row = add("<button>a</button>");
    const stop = (e: Event) => e.stopImmediatePropagation();
    touch();
    window.addEventListener("keydown", stop, true);
    key("Tab");
    row.focus();
    window.removeEventListener("keydown", stop, true);
    expect(row.hasAttribute(POINTER_FOCUS)).toBe(false);
    row.blur();
    window.addEventListener("pointerdown", stop, true);
    touch();
    row.focus();
    window.removeEventListener("pointerdown", stop, true);
    expect(row.hasAttribute(POINTER_FOCUS)).toBe(true);
  });

  test("text fields are never marked; a range is not a text field", () => {
    const fields = [add("<input>"), add('<input type="search">'), add("<textarea></textarea>"), add('<div contenteditable="true" tabindex="0"></div>')];
    const range = add('<input type="range">');
    touch();
    for (const field of fields) {
      field.focus();
      expect(field.hasAttribute(POINTER_FOCUS)).toBe(false);
    }
    range.focus();
    expect(range.hasAttribute(POINTER_FOCUS)).toBe(true);
  });
});
