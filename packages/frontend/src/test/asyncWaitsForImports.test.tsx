import { Suspense } from "react";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { lazyWithReload } from "../lib/lazyWithReload";

const Slow = lazyWithReload(() => import("./helpers/slowScreen"), { warm: false });

it("a findBy does not count the time the screen's own code takes to load", async () => {
  render(<Suspense fallback={null}><Slow /></Suspense>);
  expect(await screen.findByText("loaded")).toBeTruthy();
});
