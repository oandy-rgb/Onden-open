// 關係圖重做（手機與電腦同一套）：整體（一個資料夾一塊底）、點一群、只看一群、點亮一篇、沒人連的筆記、深色、
// 並排約 600px 的兩格、只有一個資料夾、完全沒有連結。
const settle = (page) => page.waitForTimeout(2500);
const picture = (page) => page.locator(".workspace-graph-canvas svg, .all-cards-graph-wrap canvas").first().waitFor();
/** The button in the screen reader's list does what the point does. */
const listed = (page, name) => page.getByRole("button", { name }).first().dispatchEvent("click");
const call = (page, path, method, body) => page.evaluate(async ({ path, method, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}`);
  return r.status === 204 ? null : r.json();
}, { path, method, body });

/** Press on `from` and drag by `(dx, dy)`, still holding. */
async function drag(page, from, dx, dy) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 12 });
  await page.waitForTimeout(700);
}
const middle = async (locator) => {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const letGo = async (page) => {
  await page.mouse.up();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(2500);
};

/** A finger's tap (the pages here have a mouse): the graph tells them apart. */
const touch = (page, x, y) => page.locator(".workspace-graph-canvas svg").evaluate((svg, { x, y }) => {
  for (const type of ["pointerdown", "pointerup"]) {
    svg.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerType: "touch", pointerId: 9, bubbles: true }));
  }
}, { x, y });

export default {
  name: "關係圖重做",
  open: "?view=notes",
  steps: [
    ["打開關係圖", async (page, { base }) => {
      const folders = { 課程: ["作業系統概論", "資料結構", "演算法", "計算機網路", "線性代數", "機率", "資料庫系統", "編譯器"], 讀書: ["原子習慣", "快思慢想", "卡片盒筆記", "重構", "寫作風格"], 專題: ["需求訪談", "版面草圖", "測試紀錄"], "大三上的各種課程（試用）": ["課表", "期中考範圍"] };
      for (const [folder, notes] of Object.entries(folders)) {
        const top = await call(page, "/api/nodes", "POST", { title: folder });
        let last = "";
        for (const [i, title] of notes.entries()) {
          await call(page, "/api/nodes", "POST", { title, parent_id: top.id, markdown: i % 2 ? `[[${last}]]` : i === 4 ? "[[版面檢查用的長筆記]] [[作業系統概論]]" : `也見 [[${folder}]]。` });
          last = title;
        }
      }
      await call(page, "/api/nodes", "POST", { title: "跨資料夾的筆記本", markdown: "[[作業系統概論]] [[重構]] [[版面草圖]]" });
      await page.goto(`${base}?view=graph`);
      await picture(page);
      await settle(page);
    }],
    ["拖著一群", async (page) => {
      const box = await page.locator("circle.workspace-graph-blob").first().boundingBox();
      await drag(page, { x: box.x + box.width / 2, y: box.y + 3 }, 60, 70);
    }],
    ["放開之後", letGo],
    ["指到或點一下「課程」那一群，線散開", async (page, { phone }) => {
      // A blob has no element of its own to name: it is found by the name written under it.
      const box = await page.locator(".workspace-graph-name.is-folder", { hasText: /^課程$/ }).boundingBox();
      if (phone) await touch(page, box.x + box.width / 2, box.y - 12);
      else await page.mouse.move(box.x + box.width / 2, box.y - 12);
    }],
    ["打開「課程」", (page) => listed(page, /^資料夾課程/)],
    ["拖著一個點", async (page) => {
      await drag(page, await middle(page.locator(".workspace-graph-canvas circle.workspace-graph-dot.is-linked").first()), 70, 90);
    }],
    ["放開這個點", letGo],
    ["點亮一篇", async (page, { phone }) => {
      const box = await page.locator(".workspace-graph-canvas circle.workspace-graph-dot.is-linked").first().boundingBox();
      if (phone) await touch(page, box.x + box.width / 2, box.y + box.height / 2);
      else await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    }],
    ["返回整體，打開「資料夾的線」", async (page) => {
      await page.getByRole("button", { name: "返回", exact: true }).click();
      await page.getByRole("button", { name: "顯示", exact: true }).click();
      await page.getByRole("menuitemradio", { name: /資料夾的線/ }).click();
      await page.keyboard.press("Escape");
    }],
    ["關掉「資料夾的線」，打開沒人連的筆記", async (page) => {
      await page.getByRole("button", { name: "顯示", exact: true }).click();
      await page.getByRole("menuitemradio", { name: /資料夾的線/ }).click();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: /^沒人連的筆記/ }).click();
    }],
    ["換成深色，回到整體", async (page, { phone }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      if (phone) await page.getByRole("button", { name: "返回", exact: true }).click();
      else await page.getByRole("button", { name: /^沒人連的筆記/ }).click();
      await page.waitForTimeout(1000);
    }],
    ["深色的一群", (page) => listed(page, /^資料夾課程/)],
    ["並排兩格（電腦上每格約 600px）", async (page, { base }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.goto(`${base}?view=graph&right=${encodeURIComponent("view=graph")}`);
      await picture(page);
      await settle(page);
    }],
    ["完全沒有連結，只有一個資料夾", async (page, { base }) => {
      const { nodes } = await call(page, "/api/bootstrap", "GET");
      for (const node of nodes.filter((n) => n.node_type === "content")) await call(page, `/api/nodes/${node.id}`, "DELETE").catch(() => {});
      const top = await call(page, "/api/nodes", "POST", { title: "唯一的資料夾" });
      for (let i = 1; i <= 6; i++) await call(page, "/api/nodes", "POST", { title: `第 ${i} 篇`, parent_id: top.id });
      await page.goto(`${base}?view=graph`);
      await picture(page);
      await settle(page);
    }],
    ["連結很少：加一條", async (page) => {
      await call(page, "/api/nodes", "POST", { title: "散落的一篇", markdown: "[[第 1 篇]]" });
      await page.reload();
      await picture(page);
      await settle(page);
    }],
  ],
};
