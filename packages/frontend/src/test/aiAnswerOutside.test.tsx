// An AI's answer nobody has accepted fetches nothing from outside on its own (components/OutsideContent): the address and a
// Load button stand where it would be. The same words in a note load as before. That nothing is requested is checked
// in a real browser (e2e/ai-content/safety.mjs).
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AiAnswer, NotePreview } from "../components/markdownSurfaces";

afterEach(cleanup);

const OUT = "https://elsewhere.example/picture.png";
const answer = (markdown: string) => render(<AiAnswer nodes={[]}>{markdown}</AiAnswer>).container;

describe("AiAnswer with something from outside", () => {
  it("shows the address and draws it only when asked", () => {
    const box = answer(`![x](${OUT})`);
    expect(box.querySelector("img")).toBeNull();
    expect(box.textContent).toContain(OUT);
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(box.querySelector("img")?.getAttribute("src")).toBe(OUT);
  });

  it("holds a video whose file is named by a child element", () => {
    const box = answer(`<video controls><source src="${OUT}.mp4"></video>`);
    expect(box.querySelector("video")).toBeNull();
    expect(box.textContent).toContain(`${OUT}.mp4`);
  });

  it("holds a video's bare address, and leaves a link with words a link, however they look", () => {
    const box = answer("https://youtu.be/abcdefghijk\n\n[**watch**](https://youtu.be/lmnopqrstuv)");
    expect(box.querySelector("img")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Load" })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "watch" }).getAttribute("href")).toBe("https://youtu.be/lmnopqrstuv");
  });

  it("shows the address of every picture inside a link before loading any", () => {
    const box = answer(`[![a](${OUT}?a)![b](${OUT}?b)](https://youtu.be/abcdefghijk)`);
    expect(box.querySelector("img")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Load" })).toHaveLength(2);
    expect(box.textContent).toContain(`${OUT}?b`);
  });

  it("draws an uploaded file and inline data as they are", () => {
    const box = answer("![a](/api/media/abc.png)\n\n![b](data:image/png;base64,AAAA)");
    expect(box.querySelectorAll("img")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Load" })).toBeNull();
  });

  it("holds an address of this server that is not an uploaded file, however it is written", () => {
    const box = answer("![a](/api/media/../rss/x)");
    expect(box.querySelector("img")).toBeNull();
  });

  it("leaves a note's own outside picture loading by itself", () => {
    const box = render(<NotePreview nodes={[]}>{`![x](${OUT})`}</NotePreview>).container;
    expect(box.querySelector("img")?.getAttribute("src")).toBe(OUT);
  });
});
