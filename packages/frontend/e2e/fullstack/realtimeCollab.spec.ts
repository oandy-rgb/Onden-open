import { randomUUID } from "node:crypto";
import { test, expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { addToDefaultSpace, BASE, copySaved, defaultSpaceId, expectOfflineReady, H, ready } from "./helpers";
import { startIme } from "./imeHelpers";
import { createServer, request as forward } from "node:http";
import { connect } from "node:net";

// Live editing together (experiment). Two real browser contexts, two different people, one note.
//
// Only runs on a server started with ONDEN_REALTIME_COLLAB=1 (the stack's backend env; cloud-stack.mjs passes it through);
// without it the feature does not exist and every test here skips by name.
//
//   1. each types a segment, both see both, and each is shown the other's name and caret
//   2. one loses the connection for a few seconds, types, comes back: the break is mended and the text is the same
//   3. both type in the same sentence at once: the same text on both sides, and it is what the note stores
//   4. one is composing Zhuyin while the other types: the composing phrase is whole, the other's words arrive after it ends
//   5. a save from another path (the API, as an AI or a ticked task would) reaches both and is not overwritten
//   6. the note is moved to the trash while both are in it: the room ends for both, saying why, and nobody's page is left in it
//   7. one is cut off while typing and types on (corrects a word already sent; closes the tab; reloads; stays away until the
//      room is gone; is taken off the note meanwhile): every word stands in the note once, or is kept for that person
//
// Each person's words are stored under their own name (checked through the note's history).

const SERVER_HAS_IT = async (request: APIRequestContext): Promise<boolean> => {
  const res = await request.get("/api/bootstrap");
  if (!res.ok()) return false;
  const body = await res.json() as { features?: { realtime_collab?: boolean } };
  return body.features?.realtime_collab === true;
};

// COLLAB_PHONE=1 runs the same journeys at a phone's width (390 px, touch, emulation only: not a real phone).
const PHONE = process.env.COLLAB_PHONE === "1";
const SIZE = PHONE ? { width: 390, height: 800 } : { width: 1280, height: 800 };
if (PHONE) test.use({ viewport: SIZE, hasTouch: true });

type Network = Awaited<ReturnType<typeof cuttableNetwork>>;
type Person = { context: BrowserContext; page: Page; name: string; email: string; password: string };

/** A network of one person's own that can be lost: an HTTP proxy this test runs. `setOffline` alone leaves an open event
 *  stream running, so the page would still hear what the room stored; `cut` ends every connection and takes no new one. */
async function cuttableNetwork() {
  let down = false;
  const sockets = new Set<import("node:net").Socket>();
  const server = createServer((req, res) => {
    const url = new URL(req.url!);
    const upstream = forward({ host: url.hostname, port: url.port, method: req.method, path: url.pathname + url.search, headers: req.headers }, (up) => {
      res.writeHead(up.statusCode!, up.headers);
      up.pipe(res);
      up.on("error", () => res.destroy());
    });
    upstream.on("error", () => res.destroy());
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });
  // (the context's own API requests tunnel instead)
  server.on("connect", (req, socket, head) => {
    const [host, port] = req.url!.split(":");
    const upstream = connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
    socket.on("close", () => upstream.destroy());
  });
  server.on("connection", (socket) => {
    if (down) { socket.destroy(); return; }
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    proxy: { server: `http://127.0.0.1:${(server.address() as { port: number }).port}`, bypass: "<-loopback>" },
    cut() { down = true; for (const socket of sockets) socket.destroy(); },
    restore() { down = false; },
    close() { this.cut(); server.close(); },
  };
}

/** A second signed-in person in the default space, in a context of their own. */
async function secondPerson(browser: Browser, request: APIRequestContext, stamp: string, proxy?: { server: string; bypass: string }): Promise<Person> {
  const name = `Bo ${stamp.slice(0, 6)}`;
  const context = await browser.newContext({ baseURL: BASE, viewport: SIZE, hasTouch: PHONE, storageState: { cookies: [], origins: [] }, proxy });
  const signup = await context.request.post("/api/auth/sign-up/email", { headers: H.headers, data: { name, email: `collab-${stamp}@example.com`, password: `test-${stamp}` } });
  expect(signup.ok(), `sign-up: ${signup.status()}`).toBeTruthy();
  const user = (await signup.json() as { user: { id: string } }).user;
  const actor = await (await request.post("/api/actors", { ...H, data: { name, type: "human", external_id: user.id } })).json() as { id: string };
  await addToDefaultSpace(request, actor.id, "edit");
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem("onden.welcomeDismissed", "1"));
  return { context, page, name, email: `collab-${stamp}@example.com`, password: `test-${stamp}` };
}

/** A note in the default space (the one people share); a new note otherwise starts in the owner's personal space. */
async function newNote(request: APIRequestContext, markdown: string): Promise<string> {
  const res = await request.post("/api/nodes", { ...H, data: { title: `Together ${randomUUID().slice(0, 8)}`, markdown, space_id: await defaultSpaceId(request) } });
  expect(res.ok(), `create: ${res.status()}`).toBeTruthy();
  return (await res.json() as { id: string }).id;
}

const editor = (page: Page) => page.locator(".cm-content").first();

/** COLLAB_SHOTS=<folder>: also write a screenshot of each person's page there (for the PR description). */
const shot = async (page: Page, name: string) => { if (process.env.COLLAB_SHOTS) await page.screenshot({ path: `${process.env.COLLAB_SHOTS}/${name}.png` }); };
const stored = async (request: APIRequestContext, id: string) =>
  ((await (await request.get(`/api/nodes/${id}`)).json()) as { markdown: string }).markdown;

/** Click the end of the note and type there. */
async function typeAtEnd(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text, { delay: 15 });
}

/** Both pages open on the note, and each in the room (the other's name is shown). */
async function bothIn(owner: Page, bo: Person, id: string) {
  await ready(owner, `/?view=notes&node=${id}`);
  await ready(bo.page, `/?view=notes&node=${id}`);
  await expect(editor(owner)).toBeVisible();
  await expect(editor(bo.page)).toBeVisible();
  await expect(owner.locator(".collab-strip")).toContainText(bo.name, { timeout: 15_000 });
  await expect(bo.page.locator(".collab-strip")).toContainText("E2E", { timeout: 15_000 });
}

test.describe("live editing together", () => {
  let skip = false;
  test.beforeEach(async ({ request }) => {
    skip = !(await SERVER_HAS_IT(request));
    test.skip(skip, "the server was not started with ONDEN_REALTIME_COLLAB=1");
  });

  test("each types a segment and both see both, with the other's name and caret", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const stamp = randomUUID();
    const id = await newNote(request, "Shared start");
    const bo = await secondPerson(browser, request, stamp);
    try {
      await bothIn(page, bo, id);
      await typeAtEnd(page, " / owner wrote this");
      await expect(editor(bo.page)).toContainText("owner wrote this", { timeout: 10_000 });
      await typeAtEnd(bo.page, " / bo wrote that");
      await expect(editor(page)).toContainText("bo wrote that", { timeout: 10_000 });
      await expect(editor(page)).toContainText("owner wrote this / bo wrote that");
      // The other's caret is drawn in the text, in a colour of the person's own.
      await expect(page.locator(".cm-collab-caret")).toHaveCount(1, { timeout: 10_000 });
      await expect(bo.page.locator(".cm-collab-caret")).toHaveCount(1, { timeout: 10_000 });
      await shot(page, PHONE ? "owner-phone" : "owner-page");
      await shot(bo.page, PHONE ? "bo-phone" : "bo-page");
      // The note holds it, and says so only once it does.
      await expect.poll(() => stored(request, id), { timeout: 15_000 }).toBe("Shared start / owner wrote this / bo wrote that");
      // Each person's words are their own save in the note's history.
      // (the versions the note's history lists: GET /api/nodes/:id/versions, newest first)
      const versions = await (await request.get(`/api/nodes/${id}/versions`)).json() as Array<{ actor_name: string | null }>;
      expect(new Set(versions.map((v) => v.actor_name)).has(bo.name)).toBe(true);
    } finally {
      await bo.context.close();
    }
  });

  test("a page that opens on this device's saved copy joins too: reload, the note's address, a reopened tab, a reload offline", async ({ page, request, browser }) => {
    test.setTimeout(240_000);
    const id = await newNote(request, "Opened again");
    const bo = await secondPerson(browser, request, randomUUID());
    const url = `/?view=notes&node=${id}`;
    const inRoom = async (p: Page) => {
      await expect(p.locator(".collab-strip")).toContainText("E2E", { timeout: 20_000 });
      await expect(page.locator(".collab-strip")).toContainText(bo.name, { timeout: 20_000 });
    };
    // (at most five pages here: a page that was replaced keeps its place in the room for 20 s, and one person has five)
    // A reopen asks only for what the sync deltas lack, never the whole bootstrap: wait for the copy, then check that is the path.
    const reopens = async (p: Page, open: () => Promise<unknown>) => {
      await expect.poll(() => copySaved(p), { timeout: 30_000 }).toBe(true);
      const meta = bo.context.waitForEvent("request", (r) => r.url().endsWith("/api/bootstrap?nodes=none"));
      await open();
      await meta;
    };
    try {
      await ready(page, url);
      await ready(bo.page, url);
      await inRoom(bo.page);

      await reopens(bo.page, () => bo.page.reload());
      await inRoom(bo.page);

      await reopens(bo.page, () => bo.page.goto(url));
      await inRoom(bo.page);

      let tab = bo.page;
      await reopens(tab, async () => {
        await tab.close();
        tab = await bo.context.newPage();
        await tab.goto(url);
      });
      await inRoom(tab);

      // Opened with no connection: it joins when the connection is back.
      await expectOfflineReady(tab);
      await expect.poll(() => copySaved(tab), { timeout: 30_000 }).toBe(true);
      await bo.context.setOffline(true);
      await tab.reload();
      await expect(editor(tab)).toContainText("Opened again");
      await bo.context.setOffline(false);
      await inRoom(tab);

      await typeAtEnd(tab, " / typed after all that");
      await expect(editor(page)).toContainText("typed after all that", { timeout: 10_000 });
    } finally {
      await bo.context.close();
    }
  });

  test("a person who signs out and in again joins the note opened from its address", async ({ page, request, browser }) => {
    test.setTimeout(150_000);
    const id = await newNote(request, "Signed in again");
    const bo = await secondPerson(browser, request, randomUUID());
    try {
      await bothIn(page, bo, id);
      await bo.page.getByRole("button", { name: new RegExp(bo.name) }).first().click();
      await bo.page.getByRole("button", { name: "Sign out" }).click();
      await bo.page.getByLabel("Email").fill(bo.email);
      await bo.page.getByLabel("Password", { exact: true }).fill(bo.password);
      await bo.page.locator(".login-submit").click();
      await expect(bo.page.locator(".app-topbar nav").first()).toBeVisible({ timeout: 30_000 });
      await bo.page.goto(`/?view=notes&node=${id}`);
      await expect(bo.page.locator(".collab-strip")).toContainText("E2E", { timeout: 20_000 });
      await typeAtEnd(bo.page, " / typed after signing in");
      await expect(editor(page)).toContainText("typed after signing in", { timeout: 10_000 });
    } finally {
      await bo.context.close();
    }
  });

  test("a few seconds without the connection are mended: what was typed meanwhile arrives, the text is the same", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const id = await newNote(request, "Line one");
    const bo = await secondPerson(browser, request, randomUUID());
    try {
      await bothIn(page, bo, id);
      await expectOfflineReady(bo.page);
      await bo.context.setOffline(true);
      await typeAtEnd(page, " + typed while bo was away");
      await bo.page.waitForTimeout(2500);
      await bo.context.setOffline(false);
      await expect(editor(bo.page)).toContainText("typed while bo was away", { timeout: 20_000 });
      await typeAtEnd(bo.page, " + bo is back");
      await expect(editor(page)).toContainText("bo is back", { timeout: 15_000 });
      await expect.poll(async () => (await editor(page).innerText()).replace(/\s+/g, " ").trim(), { timeout: 15_000 })
        .toBe((await editor(bo.page).innerText()).replace(/\s+/g, " ").trim());
      await expect.poll(() => stored(request, id), { timeout: 15_000 }).toContain("bo is back");
    } finally {
      await bo.context.close();
    }
  });

  test("both type in the same sentence at once and end with the same text, nothing lost, which is what the note stores", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const id = await newNote(request, "The quick fox jumps");
    const bo = await secondPerson(browser, request, randomUUID());
    try {
      await bothIn(page, bo, id);
      // Both type at the end of the same sentence at the same time: their letters may interleave (as in any shared editor),
      // but both sides must show the same text with every letter in it.
      await Promise.all([typeAtEnd(page, " 11111111"), typeAtEnd(bo.page, " 22222222")]);
      const count = (text: string, ch: string) => text.split(ch).length - 1;
      await expect.poll(async () => {
        const a = (await editor(page).innerText()).replace(/\s+/g, " ").trim();
        const b = (await editor(bo.page).innerText()).replace(/\s+/g, " ").trim();
        return a === b && count(a, "1") === 8 && count(a, "2") === 8 && a.startsWith("The quick fox jumps") ? a : "";
      }, { timeout: 20_000 }).not.toBe("");
      const text = (await editor(page).innerText()).replace(/\s+/g, " ").trim();
      await expect.poll(async () => (await stored(request, id)).replace(/\s+/g, " ").trim(), { timeout: 20_000 }).toBe(text);
    } finally {
      await bo.context.close();
    }
  });

  test("a phrase being composed (Zhuyin) is not broken by what the other person types; their words arrive after it", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const id = await newNote(request, "hello");
    const bo = await secondPerson(browser, request, randomUUID());
    try {
      await bothIn(page, bo, id);
      await editor(page).click();
      await page.keyboard.press("Control+End");
      const ime = await startIme(page);
      await ime.composeSteps(["ㄋ", "ㄋㄧ"]);
      expect(await ime.composing()).toBe(true);
      await typeAtEnd(bo.page, " (from bo)");
      await bo.page.waitForTimeout(1500);
      // Still composing: nothing of bo's has been pushed into the phrase.
      expect(await ime.composing()).toBe(true);
      await expect(editor(page)).not.toContainText("from bo");
      await ime.composeSteps(["你"]);
      await ime.pickWithEnter("你");
      await expect.poll(() => ime.composing()).toBe(false);
      await expect(editor(page)).toContainText("from bo", { timeout: 10_000 });
      const text = (await editor(page).innerText()).replace(/\s+/g, " ").trim();
      expect(text).toContain("你");
      expect(text).not.toMatch(/[ㄋㄧ]/); // no stray zhuyin left behind
      await expect.poll(async () => (await stored(request, id)).replace(/\s+/g, " ").trim(), { timeout: 20_000 }).toBe(text);
    } finally {
      await bo.context.close();
    }
  });

  test("a save from another path (as an AI or a ticked task would make) reaches both people and is not overwritten", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const id = await newNote(request, "- [ ] buy milk\n\nnotes");
    const bo = await secondPerson(browser, request, randomUUID());
    try {
      await bothIn(page, bo, id);
      await typeAtEnd(page, " and more");
      const res = await request.patch(`/api/nodes/${id}`, { ...H, data: { markdown: "- [x] buy milk\n\nnotes", base_markdown: "- [ ] buy milk\n\nnotes" } });
      expect(res.ok(), `patch: ${res.status()}`).toBeTruthy();
      // (the editor draws a task box for "- [x]": it is the box that is ticked, not the text that says so)
      await expect(bo.page.locator('.cm-task-box[aria-checked="true"]')).toHaveCount(1, { timeout: 15_000 });
      await expect(page.locator('.cm-task-box[aria-checked="true"]')).toHaveCount(1, { timeout: 15_000 });
      await expect(editor(page)).toContainText("notes and more");
      await expect.poll(() => stored(request, id), { timeout: 20_000 }).toBe("- [x] buy milk\n\nnotes and more");
    } finally {
      await bo.context.close();
    }
  });

  test("the note moved to the trash ends the room for both, saying so once", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const id = await newNote(request, "About to go");
    const bo = await secondPerson(browser, request, randomUUID());
    try {
      await bothIn(page, bo, id);
      await typeAtEnd(bo.page, " / bo was here");
      await expect.poll(() => stored(request, id), { timeout: 15_000 }).toBe("About to go / bo was here");
      const res = await request.delete(`/api/nodes/${id}`, H);
      expect(res.ok(), `delete: ${res.status()}`).toBeTruthy();
      // Bo is told in plain words why live editing ended, and the strip saying who is here is gone.
      await expect(bo.page.getByText(/這則筆記被移到垃圾桶|moved to the trash/).first()).toBeVisible({ timeout: 15_000 });
      await expect(bo.page.locator(".collab-strip")).toHaveCount(0, { timeout: 15_000 });
      await shot(bo.page, PHONE ? "bo-phone-trashed" : "bo-page-trashed");
      // What was stored before stays in the trashed note; nothing more was written after the delete.
      const trashed = await (await request.get(`/api/nodes/${id}?include_deleted=1`, H)).json().catch(() => null) as { markdown?: string } | null;
      if (trashed?.markdown !== undefined) expect(trashed.markdown).toBe("About to go / bo was here");
    } finally {
      await bo.context.close();
    }
  });

  const count = (text: string, word: string) => text.split(word).length - 1;
  /** Bo types " oen", the other sees it, then bo's network is cut and bo corrects it to " one". The note is not stored yet. */
  async function cutAfterSending(page: Page, bo: Person, net: Network) {
    await typeAtEnd(bo.page, " oen");
    await expect(editor(page)).toContainText("oen", { timeout: 10_000 });
    net.cut();
    await bo.page.keyboard.press("Backspace");
    await bo.page.keyboard.press("Backspace");
    await bo.page.keyboard.type("ne", { delay: 15 });
  }
  /** The note holds each word once and never the word as it was before its correction. */
  async function onceEach(request: APIRequestContext, id: string, words: string[]) {
    const fits = async () => {
      const text = await stored(request, id);
      return words.every((w) => count(text, w) === 1) && !text.includes("oen") ? "fits" : JSON.stringify(text);
    };
    await expect.poll(fits, { timeout: 40_000 }).toBe("fits");
    // and stays so: a later save of the room or of a page must not add a second copy
    await new Promise((r) => setTimeout(r, 6000));
    expect(await fits()).toBe("fits");
  }

  for (const [how, away] of [
    ["comes back to the same page", async (bo: Person, _id: string, net: Network) => { await bo.page.waitForTimeout(11_000); net.restore(); }],
    ["reloads while cut off", async (bo: Person, id: string, net: Network) => {
      await bo.page.waitForTimeout(11_000);
      await bo.page.reload();
      net.restore();
      await ready(bo.page, `/?view=notes&node=${id}`);
    }],
    ["closes the tab while cut off", async (bo: Person, id: string, net: Network) => {
      await bo.page.waitForTimeout(2000);
      await bo.page.close();
      net.restore();
      bo.page = await bo.context.newPage();
      await ready(bo.page, `/?view=notes&node=${id}`);
    }],
  ] as const) {
    test(`cut off after a word was sent, corrects it, ${how}: the note has the correction once`, async ({ page, request, browser }) => {
      test.setTimeout(150_000);
      const id = await newNote(request, "Start");
      const net = await cuttableNetwork();
      const bo = await secondPerson(browser, request, randomUUID(), net.proxy);
      try {
        await bothIn(page, bo, id);
        await expectOfflineReady(bo.page);
        await cutAfterSending(page, bo, net);
        // (elsewhere in the note: two people's words typed at one place may interleave, as in any shared editor)
        await editor(page).click();
        await page.keyboard.press("Control+Home");
        await page.keyboard.type("mine / ", { delay: 15 });
        await away(bo, id, net);
        await onceEach(request, id, ["one", "mine"]);
        await expect(editor(bo.page)).toContainText("one", { timeout: 20_000 });
        // (spaces folded: the other person's caret, drawn in the text of a page back in the room, reads as a line break)
        await expect.poll(async () => (await editor(bo.page).innerText()).replace(/\s+/g, " ").trim(), { timeout: 20_000 }).toBe((await stored(request, id)).trim());
        await shot(bo.page, `bo-after-${how.replace(/ /g, "-")}`);
      } finally {
        await bo.context.close();
        net.close();
      }
    });
  }

  test("cut off for longer than a moment: still in the room when the connection is back, with no notice", async ({ page, request, browser }) => {
    test.setTimeout(120_000);
    const id = await newNote(request, "Start");
    const net = await cuttableNetwork();
    const bo = await secondPerson(browser, request, randomUUID(), net.proxy);
    try {
      await bothIn(page, bo, id);
      let joins = 0;
      bo.page.on("request", (r) => { if (r.url().endsWith("/join")) joins++; });
      net.cut();
      await typeAtEnd(bo.page, " away");
      await bo.page.waitForTimeout(12_000); // past the time a break is taken for one, before the room gives the place up
      await expect(bo.page.locator(".obsidian-save-state")).toHaveText("Waiting to sync");
      net.restore();
      await expect(editor(page)).toContainText("away", { timeout: 15_000 });
      await expect(bo.page.locator(".collab-strip")).toContainText("E2E", { timeout: 15_000 });
      await expect(bo.page.getByText("Lost the connection to the shared note")).toHaveCount(0);
      expect(joins).toBe(0);
      await typeAtEnd(bo.page, " back");
      await expect.poll(() => stored(request, id), { timeout: 20_000 }).toBe("Start away back");
    } finally {
      await bo.context.close();
      net.close();
    }
  });

  // Every deployment does this to people who are typing.
  for (const [where, text, whole, asks] of [
    ["in two lines", "Start\n\nEnd", "mine mine2 mine3 mine4 / Start\n\nEnd one two three four five six", false],
    ["in the same line", "Start", null, true],
  ] as const) {
    test(`the server restarts while both type ${where}: ${asks ? "one question, with the words of both" : "all of it is in the note once"}`, async ({ page, request, browser }) => {
      test.setTimeout(240_000);
      test.skip(!process.env.E2E_STACK_PID, "only a stack started by cloud-stack.mjs can restart its server");
      const id = await newNote(request, text);
      const bo = await secondPerson(browser, request, randomUUID());
      try {
        await bothIn(page, bo, id);
        await typeAtEnd(bo.page, " one");
        await expect(editor(page)).toContainText("one", { timeout: 15_000 });
        await editor(page).click();
        await page.keyboard.press("Control+Home");
        // both go on typing from before the server goes until after it has gone
        const typing = [page.keyboard.type("mine mine2 mine3 mine4 / ", { delay: 150 }), bo.page.keyboard.type(" two three four five six", { delay: 150 })];
        await page.waitForTimeout(1000);
        process.kill(Number(process.env.E2E_STACK_PID), "SIGUSR2");
        await Promise.all(typing);
        if (whole !== null) await expect.poll(() => stored(request, id).catch(() => null), { timeout: 90_000 }).toBe(whole);
        else await expect(bo.page.getByText("1 thing waits for your decision")).toBeVisible({ timeout: 90_000 });
        await expect(page.locator(".collab-strip")).toContainText(bo.name, { timeout: 60_000 });
        await expect(bo.page.locator(".collab-strip")).toContainText("E2E", { timeout: 60_000 });
        await page.waitForTimeout(6000);
        const end = await stored(request, id);
        if (whole !== null) expect(end).toBe(whole);
        else {
          await bo.page.getByText("1 thing waits for your decision").click();
          await shot(bo.page, "restart-same-line");
          const shown = end + await bo.page.locator("body").innerText();
          for (const word of ["mine4", "six"]) expect(shown).toContain(word);
        }
        for (const p of [page, bo.page]) {
          await expect(p.locator(".failed-write-recovery").filter({ visible: true })).toHaveCount(0);
          await expect.poll(async () => (await editor(p).innerText()).replace(/\s+/g, " ").trim(), { timeout: 15_000 }).toBe(end.replace(/\s+/g, " ").trim());
        }
      } finally {
        await bo.context.close();
      }
    });
  }

  // The connection comes back under a half-composed word: what the other person typed meanwhile must wait for the word,
  // or the next key saves the old text over it.
  test("cut off and back while composing (Zhuyin): the other person's words stay, and the word goes in", async ({ page, request, browser }) => {
    test.setTimeout(150_000);
    const id = await newNote(request, "Start\n\nMiddle\n\nEnd");
    const net = await cuttableNetwork();
    const bo = await secondPerson(browser, request, randomUUID(), net.proxy);
    try {
      await bothIn(page, bo, id);
      await expectOfflineReady(bo.page);
      net.cut();
      await typeAtEnd(bo.page, " two");
      await editor(page).click();
      await page.keyboard.press("Control+Home");
      await page.keyboard.type("mine / ", { delay: 15 });
      await expect.poll(() => stored(request, id), { timeout: 20_000 }).toContain("mine / ");
      await bo.page.waitForTimeout(11_000);
      const ime = await startIme(bo.page);
      await ime.composeSteps(["ㄋ", "ㄋㄧ"]);
      net.restore();
      // long enough for a try to reach the server (they are at most 5 s apart), with the word still open
      await bo.page.waitForTimeout(8000);
      await ime.composeSteps(["你"]);
      await ime.pickWithEnter("你");
      await expect.poll(() => stored(request, id), { timeout: 30_000 }).toBe("mine / Start\n\nMiddle\n\nEnd two你");
      // and stays so
      await bo.page.waitForTimeout(6000);
      expect(await stored(request, id)).toBe("mine / Start\n\nMiddle\n\nEnd two你");
      await expect(editor(bo.page)).toContainText("mine / Start", { timeout: 10_000 });
    } finally {
      await bo.context.close();
      net.close();
    }
  });

  test("alone in the note, cut off until the room is gone: what was typed before and during stands once", async ({ request, browser }) => {
    test.setTimeout(180_000);
    const id = await newNote(request, "Start");
    const net = await cuttableNetwork();
    const bo = await secondPerson(browser, request, randomUUID(), net.proxy);
    try {
      await ready(bo.page, `/?view=notes&node=${id}`);
      await expect(editor(bo.page)).toBeVisible();
      await expectOfflineReady(bo.page);
      await bo.page.waitForTimeout(1500);
      await typeAtEnd(bo.page, " oen");
      await bo.page.waitForTimeout(300);
      net.cut();
      await bo.page.keyboard.press("Backspace");
      await bo.page.keyboard.press("Backspace");
      await bo.page.keyboard.type("ne", { delay: 15 });
      await bo.page.waitForTimeout(45_000);
      net.restore();
      await onceEach(request, id, ["one"]);
    } finally {
      await bo.context.close();
      net.close();
    }
  });

  test("taken off the note while cut off: nothing of theirs is written, and their words are kept for them", async ({ page, request, browser }) => {
    test.setTimeout(150_000);
    const id = await newNote(request, "Start");
    const net = await cuttableNetwork();
    const bo = await secondPerson(browser, request, randomUUID(), net.proxy);
    try {
      await bothIn(page, bo, id);
      net.cut();
      await typeAtEnd(bo.page, " secret-words");
      const members = await (await request.get(`/api/spaces/${await defaultSpaceId(request)}/members`)).json() as { members: Array<{ id: string; name: string }> };
      const who = members.members.find((m) => m.name === bo.name)!;
      const removed = await request.delete(`/api/spaces/${await defaultSpaceId(request)}/members/${who.id}`, H);
      expect(removed.ok(), `remove: ${removed.status()} ${await removed.text()}`).toBeTruthy();
      await bo.page.waitForTimeout(11_000);
      net.restore();
      await bo.page.waitForTimeout(15_000);
      expect(await stored(request, id)).toBe("Start");
      // still on this device: in the editor, or in what the page keeps for them
      const kept = await bo.page.evaluate(() => Object.values(localStorage).join("\n") + document.body.innerText);
      expect(kept).toContain("secret-words");
      await shot(bo.page, "bo-taken-off");
    } finally {
      await bo.context.close();
      net.close();
    }
  });
});
