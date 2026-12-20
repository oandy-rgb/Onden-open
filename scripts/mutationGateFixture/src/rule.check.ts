import { expect, it } from "vitest";
import { winner } from "./rule";

it("the later stamp wins", () => {
  expect(winner({ stamp: 2, id: "x" }, { stamp: 1, id: "y" })).toBe("a");
  expect(winner({ stamp: 1, id: "x" }, { stamp: 2, id: "y" })).toBe("b");
});
it("a tie goes to the larger id", () => {
  expect(winner({ stamp: 1, id: "x" }, { stamp: 1, id: "y" })).toBe("b");
  expect(winner({ stamp: 1, id: "y" }, { stamp: 1, id: "x" })).toBe("a");
});
