import { renderHook } from "@testing-library/react";
import { useContext } from "react";
import { expect, it } from "vitest";
import { FollowWikilink } from "../hooks/followWikilink";

it("a press with no workspace around it fails out loud instead of doing nothing", () => {
  const { result } = renderHook(() => useContext(FollowWikilink));
  expect(() => { void result.current("Plan", null, null); }).toThrow(/FollowWikilink/);
});
