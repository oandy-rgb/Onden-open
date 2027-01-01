// The note's ⋯ offers two review actions for a note with Q:/A: lines: making cards and starting a review. They carry
// different names (not both 「複習」).
import { expect, it } from "vitest";
import { reviewModule } from "../modules/review";

const action = (id: string) => reviewModule.noteCommands!.find((command) => command.id === id)!.row!.action;

it("the two review actions of a note have different names", () => {
  expect(action("a-extract-cards")).toBeTruthy();
  expect(action("a-review-here")).toBeTruthy();
  expect(action("a-extract-cards")).not.toBe(action("a-review-here"));
});
