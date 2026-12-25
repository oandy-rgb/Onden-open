// 復原卡寫出是哪一篇筆記；面板收合後，筆記自己還是說有字在復原區。固定資料跑在瀏覽器版（寫入直接收在本機），
// 做不出被拒絕的寫入，所以把一張「沒存進去」的卡放進這個瀏覽器，和 App 自己留下的形狀一樣。
import { IDS } from "../layout-audit/seed.mjs";

export default {
  name: "復原卡寫出筆記名稱",
  open: `?view=notes&node=${IDS.parent}&lens=editor`,
  steps: [
    ["有一筆沒存進去的修改", (page) => page.evaluate((id) => {
      const scoped = Object.keys(localStorage).map((key) => key.split(":account-v1:")[1]).find(Boolean);
      const markdown = "沒存進去的那一行";
      localStorage.setItem(`onden.lostWrites:account-v1:${scoped}`, JSON.stringify([{
        id: "screen-card", method: "PATCH", path: `/api/nodes/${id}`, body: JSON.stringify({ markdown }),
        idemKey: "screen-card", text: markdown, at: 0, rejection: "你沒有權限這樣做。", noteText: { markdown },
      }]));
      window.dispatchEvent(new StorageEvent("storage"));
    }, IDS.parent)],
    ["收合復原面板", (page) => page.getByRole("button", { name: "收合復原面板" }).click()],
  ],
};
