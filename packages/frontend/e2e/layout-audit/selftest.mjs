#!/usr/bin/env node
// 規則自己的測試：用幾張小的假頁面，每條規則一個「該報」的壞例子（重現業主回報過的那幾類問題）和一個「不該報」的好例子。
// 不需要建置 app：node e2e/layout-audit/selftest.mjs
import { playwright, contextOptions, installHelpers } from "./env.mjs";
import { RULES } from "./rules/index.mjs";

const byId = Object.fromEntries(RULES.map((r) => [r.id, r]));
const STYLE = "<meta name=viewport content='width=device-width,initial-scale=1'><style>body{margin:0;font:14px sans-serif} .row{height:36px}</style>";
const week = (side, days = 7, width = 350, wide = false) => `
  <div data-pane-id="${side}" style="width:450px"><section class="tasks-page">
    <div class="cal-wide ${wide ? "" : "cal-compact"}">
    ${wide ? '<button class="cal-create">新增</button>' : ''}
    <header class="cal-head">${wide ? '' : '<button class="cal-add">新增</button>'}
      <div class="cal-views">${'<button role="radio">日</button>'.repeat(4)}</div>
    </header>
    <div class="tg" style="display:flex;overflow:auto;width:${width}px">
      ${'<button class="tg-day-name" style="flex:none;width:50px">日</button>'.repeat(days)}
    </div>
  </div></section></div>`;
const wideWeek = week("B", 7, 350, true);
// A list of rows (R18): `rows` of `row` px each.
const list = (rows, row = 60) => `<ul style="margin:0;padding:0;list-style:none">${`<li style="height:${row}px">一件事</li>`.repeat(rows)}</ul>`;
const scroller = (height, inner, style = "") => `<div style="height:${height}px;overflow-y:auto;${style}">${inner}</div>`;
// R30: a phone page on the shared line; `body` is what stands under the head.
const phonePage = (body, { left = 24, right = 12, heading = "", fade = "" } = {}) => `<style>:root{--ac-phone-gutter:24px} .phone-section-heading{font:600 13px sans-serif;color:#666;margin:0} ${fade ? ".phone-page-fade::after{content:'';display:block;height:20px;background:linear-gradient(transparent,#fff)}" : ""}</style>
  <div class="workspace-grid ${fade}"><header class="phone-page-head" style="display:flex;justify-content:space-between;height:52px;padding:0 ${right}px 0 ${left}px"><h1 class="phone-page-head__title" style="margin:0">閱讀</h1><div class="phone-page-head__tools"><button style="width:44px;height:44px;border:0;padding:0 12px"><svg width="20" height="20"></svg></button></div></header>${body}</div>`;
const row = (left) => `<p style="margin:0;padding-left:${left}px">一件事</p>`;
// A page whose save status turns 「存檔中…」 (wider) the first time the mouse reaches the button, and back a moment later, as the
// browser app does when a write happens to land between R5's two measurements. `/api/browser-app/state` is answered by the page.
const saving = (css = "") => `<style>${css}</style><div style="margin:20px"><p><span id="state">已存好</span> <span>旁邊的字</span></p><button>按鈕</button></div>
  <script>
    const save = { unsaved: false, lastSavedAt: 1 };
    window.fetch = async () => ({ ok: true, json: async () => ({ ...save }) });
    document.querySelector("button").addEventListener("mouseenter", () => {
      save.unsaved = true; document.getElementById("state").textContent = "存檔中…………";
      setTimeout(() => { save.unsaved = false; save.lastSavedAt++; document.getElementById("state").textContent = "已存好"; }, 600);
    }, { once: true });
  </script>`;
const CASES = [
  { rule: "R30", name: "手機：頂排、圖示、內容、分組標題都在共用的樣子", bad: false, vp: "mobile", html: phonePage(`<h3 class="phone-section-heading" style="padding-left:24px">今天</h3>${row(24)}${row(44)}`) },
  { rule: "R30", name: "手機：頂排第一個字在 16px", bad: true, vp: "mobile", html: phonePage(row(24), { left: 16 }) },
  { rule: "R30", name: "手機：最後一個圖示離右緣 14px", bad: true, vp: "mobile", html: phonePage(row(24), { right: 2 }) },
  { rule: "R30", name: "手機：內容左緣在 16px，超出頂排那條線", bad: true, vp: "mobile", html: phonePage(row(16)) },
  { rule: "R30", name: "手機：內容左緣在 28px，差一點沒對上", bad: true, vp: "mobile", html: phonePage(row(28)) },
  { rule: "R30", name: "手機：自己寫的分組標題（黑體、粗、小）", bad: true, vp: "mobile", html: phonePage(`<h3 style="padding-left:24px;margin:0;font:600 12px sans-serif">今天</h3>${row(24)}`) },
  { rule: "R30", name: "手機：會捲動的頁沒有漸淡", bad: true, vp: "mobile", html: phonePage(`<div style="height:2000px">${row(24)}</div>`) },
  { rule: "R30", name: "手機：會捲動的頁有共用的漸淡", bad: false, vp: "mobile", html: phonePage(`<div style="height:2000px">${row(24)}</div>`, { fade: "phone-page-fade" }) },
  { rule: "R22", name: "手機：app 頂欄加頁面自己的標題（兩排）", bad: true, vp: "mobile",
    html: `<div class="workspace-grid"><header class="app-topbar" style="height:48px">歷史</header><h1>歷史</h1></div>` },
  { rule: "R22", name: "手機：頁面自己會捲，外層又多出 68px，捲到底把頂排帶走", bad: true, vp: "mobile",
    html: `<div class="workspace-grid" style="padding-bottom:68px"><div style="height:100vh;overflow:auto"><header class="phone-page-head" style="position:sticky;top:0;height:52px;padding-left:16px"><h1 class="phone-page-head__title" style="margin:0">歷史</h1></header><div style="height:3000px">內容</div></div></div>` },
  { rule: "R22", name: "手機：頁面自己會捲，剛好一個視窗高，頂排留著", bad: false, vp: "mobile",
    html: `<div class="workspace-grid"><div style="height:100vh;overflow:auto"><header class="phone-page-head" style="position:sticky;top:0;height:52px;padding-left:16px"><h1 class="phone-page-head__title" style="margin:0">歷史</h1></header><div style="height:3000px">內容</div></div></div>` },
  { rule: "R22", name: "手機：兩個字的分頁撐到 44px，和三個字的分頁間距不同", bad: true, vp: "mobile",
    html: `<style>[role=tab]{min-width:44px;padding:0;border:0;font:15px/1 sans-serif}[role=tab]:first-child{text-align:left}</style><div class="workspace-grid"><header class="phone-page-head" style="display:flex;gap:16px;height:52px;padding-left:16px"><button role="tab">筆記</button><button role="tab">標籤</button><button role="tab">收件匣</button></header></div>` },
  { rule: "R22", name: "手機：分頁兩邊留一樣的距離，字數不同也等距", bad: false, vp: "mobile",
    html: `<style>[role=tab]{padding:0 12px;border:0;font:15px/1 sans-serif}</style><div class="workspace-grid"><header class="phone-page-head" style="display:flex;height:52px;padding-left:4px"><button role="tab">筆記</button><button role="tab">標籤</button><button role="tab">收件匣</button></header></div>` },
  { rule: "R22", name: "手機：一排、頁名一次、一個實心鈕", bad: false, vp: "mobile",
    html: `<style>:root{--ac-accent:#932f3e} button{height:44px;border:0} .p{background:var(--ac-accent)}</style><div class="workspace-grid"><header class="phone-page-head" style="height:52px;padding-left:16px"><h1 class="phone-page-head__title" style="margin:0">歷史</h1><button class="p">新增</button></header><p>內容</p></div>` },
  { rule: "R16", name: "工具列比視窗窄，被切掉的按鈕位置上有固定層（面外）", bad: false, vp: "mobile",
    html: `<div style="height:700px"><div style="height:640px;overflow:auto"><div style="height:1400px">內容</div></div><div style="width:160px;overflow-x:auto"><button style="height:44px;margin-left:200px">插入</button></div></div><div style="position:fixed;left:180px;top:640px;width:200px;height:60px;background:#ccc;z-index:5">side</div>` },
  { rule: "R16", name: "按鈕在工具列可見範圍內，被面以外的固定層蓋住", bad: true, vp: "mobile",
    html: `<div style="height:700px"><div style="height:640px;overflow:auto"><div style="height:1400px">內容</div></div><div style="width:300px;overflow-x:auto"><button style="height:44px">插入</button></div></div><div style="position:fixed;left:0;top:640px;width:200px;height:60px;background:#ccc;z-index:5">side</div>` },
  { rule: "R16", name: "工具列比視窗窄，右側按鈕可橫向捲到", bad: false, vp: "mobile",
    html: `<div style="height:700px"><div style="height:640px;overflow:auto"><div style="height:1400px">內容</div></div><div style="width:160px;overflow-x:auto"><button style="height:44px;margin-left:200px">插入</button></div></div>` },
  { rule: "R1", name: "兩個固定層：停靠面板蓋住底部導覽列上突出 5px 的圓形 ＋", bad: true, vp: "mobile",
    html: `<nav style="position:fixed;left:0;right:0;bottom:0;height:56px;z-index:1;background:#ddd"><button style="position:absolute;left:50%;top:-5px;width:52px;height:52px;margin-left:-26px;border-radius:50%;padding:0">+</button></nav><div style="position:fixed;left:0;right:0;bottom:56px;height:100px;z-index:2;background:#eee">AI</div>` },
  { rule: "R1", name: "導覽列在停靠面板上面：＋ 完整", bad: false, vp: "mobile",
    html: `<nav style="position:fixed;left:0;right:0;bottom:0;height:56px;z-index:3;background:#ddd"><button style="position:absolute;left:50%;top:-5px;width:52px;height:52px;margin-left:-26px;border-radius:50%;padding:0">+</button></nav><div style="position:fixed;left:0;right:0;bottom:56px;height:100px;z-index:2;background:#eee">AI</div>` },
  { rule: "R15", name: "白板（.react-flow）邊緣的卡片按鈕：拖一下就看得到，不算", bad: false, vp: "desktop",
    html: `<div class="react-flow" style="margin:20px;width:100px;height:100px;overflow:hidden"><button style="margin-left:80px;width:40px;height:30px">摺</button></div>` },
  { rule: "R15", name: "放大 1.5 倍的框（白板的卡片）裡看得到的控制項：框的大小要跟著放大，不算", bad: false, vp: "desktop",
    html: `<div style="transform:scale(1.5);transform-origin:0 0;margin:20px;width:100px;height:40px;overflow:hidden"><button style="display:block;margin-top:14px;height:26px">連結</button></div>` },
  { rule: "R15", name: "縮到一半的框裡被切掉的控制項：照報", bad: true, vp: "desktop",
    html: `<div style="transform:scale(0.5);transform-origin:0 0;margin:20px;width:100px;height:40px;overflow:hidden"><button style="display:block;margin-top:30px;height:30px">連結</button></div>` },
  { rule: "R15", name: "工具列下緣被宿主（overflow:hidden）切掉 20px", bad: true, vp: "mobile",
    html: `<div style="margin:20px;height:40px;overflow:hidden"><div style="padding-top:30px"><button style="height:30px">工具</button></div></div>` },
  { rule: "R15", name: "宿主可捲（overflow:auto）：捲得到，不算", bad: false, vp: "mobile",
    html: `<div style="margin:20px;height:40px;overflow:auto"><div style="padding-top:30px"><button style="height:30px">工具</button></div></div>` },
  { rule: "R15", name: "fixed 的按鈕不被 overflow:hidden 的父層切", bad: false, vp: "mobile",
    html: `<div style="margin:20px;height:40px;overflow:hidden"><button style="position:fixed;left:10px;top:200px;height:30px">浮動</button></div>` },
  { rule: "R16", name: "自己會捲的面比視窗高：底部工具列剛打開在視窗外", bad: true, vp: "mobile",
    html: `<div style="display:flex;flex-direction:column;height:1200px"><div style="flex:1;overflow:auto"><div style="height:3000px">頁面</div></div><div><button style="height:40px">工具</button></div></div>` },
  { rule: "R16", name: "面剛好排進視窗：底部工具列看得到", bad: false, vp: "mobile",
    html: `<div style="display:flex;flex-direction:column;height:700px"><div style="flex:1;overflow:auto"><div style="height:3000px">頁面</div></div><div><button style="height:40px">工具</button></div></div>` },
  { rule: "R16", name: "面被底部固定導覽列蓋住下緣", bad: true, vp: "mobile",
    html: `<div style="display:flex;flex-direction:column;height:820px"><div style="flex:1;overflow:auto"><div style="height:3000px">頁面</div></div><div><button style="height:40px">工具</button></div></div><nav style="position:fixed;left:0;right:0;bottom:0;height:56px;background:#ddd">導覽列</nav>` },
  { rule: "R15", name: "會捲的區域裡、比外層裁切框低的控制項：捲得到，不算", bad: false, vp: "mobile",
    html: `<div style="margin:20px;height:100px;overflow:hidden"><div style="height:60px;overflow:auto"><div style="height:200px;padding-top:90px"><button style="height:30px">列</button></div></div></div>` },
  { rule: "R15", name: "overflow:clip 的外殼裡的 fixed 導覽列：不被外殼切", bad: false, vp: "mobile",
    html: `<div style="height:300px;overflow:clip"><nav style="position:fixed;left:0;right:0;bottom:0;height:56px"><button style="height:44px">首頁</button></nav></div>` },
  { rule: "R16", name: "橫向會捲的工具列：被釘住的一組蓋住的工具，滑一下就到", bad: false, vp: "mobile",
    html: `<div style="display:flex;flex-direction:column;height:700px"><div style="flex:1;overflow:auto"><div style="height:3000px">頁面</div></div><div style="overflow-x:auto;width:200px"><div style="display:flex;width:600px"><button style="height:40px;width:150px">筆</button><button style="height:40px;width:150px;position:sticky;left:0;z-index:2;background:#fff">橡皮擦</button><button style="height:40px;width:150px">形狀</button><button style="height:40px;width:150px">更多</button></div></div></div>` },
  { rule: "R16", name: "橫向會捲的工具列在視窗下方：橫向捲動救不了", bad: true, vp: "mobile",
    html: `<div style="display:flex;flex-direction:column;height:1200px"><div style="flex:1;overflow:auto"><div style="height:3000px">頁面</div></div><div style="overflow-x:auto;width:200px"><div style="display:flex;width:600px"><button style="height:40px;width:150px">筆</button><button style="height:40px;width:150px">橡皮擦</button></div></div></div>` },
  { rule: "R2", name: "整列大按鈕被圓形浮動鈕壓到下緣 5px：浮動鈕整個點得到、列剩下 ≥44 高，不報", bad: false, vp: "mobile",
    html: `<div style="position:relative;margin:20px;height:120px"><button style="position:absolute;left:0;top:0;width:300px;height:60px">整列</button><button style="position:absolute;left:100px;top:55px;width:52px;height:52px;border-radius:50%;padding:0;z-index:2">+</button></div>` },
  { rule: "R2", name: "同樣的浮動鈕壓在只有 44 高的列上：列剩下不到 44，照報", bad: true, vp: "mobile",
    html: `<div style="position:relative;margin:20px;height:120px"><button style="position:absolute;left:0;top:0;width:300px;height:44px">窄列</button><button style="position:absolute;left:100px;top:39px;width:52px;height:52px;border-radius:50%;padding:0;z-index:2">+</button></div>` },
  { rule: "R9", name: "選擇清單（listbox）裡的列是「選了就生效」，審核不點它（點了會把筆記搬走）", bad: false, vp: "mobile",
    after: (page) => page.evaluate(() => document.title !== "moved"),
    html: `<style>li button{display:block;width:100%;height:44px;background:#fff;border:0}li button:hover{background:#333;color:#fff}</style><ul role="listbox" style="margin:0;padding:0;list-style:none"><li role="option"><button onclick="document.title='moved'">放到甲底下</button></li><li role="option"><button onclick="document.title='moved'">放到乙底下</button></li></ul>` },
  { rule: "R7", name: "整個被全螢幕面板蓋住的小按鈕：不是大小的問題（R1 的事），不報", bad: false, vp: "mobile",
    html: `<button style="position:absolute;left:20px;top:100px;width:24px;height:24px;padding:0">x</button><div style="position:fixed;inset:60px 0 0;background:#eee;z-index:5">面板</div>` },
  { rule: "R7", name: "筆記預覽文字裡的 wikilink 按鈕：行內，不算", bad: false, vp: "mobile",
    html: `<article class="obsidian-preview" style="margin:20px">這是一段文字，裡面有一個連到 <button style="display:inline;font:inherit;border:0;background:none;padding:0">快速上手</button> 的連結，後面還有字。</article>` },
  { rule: "R17", name: "底部導覽列被算成 0 高（變數沒定義時的樣子）", bad: true, vp: "mobile",
    html: `<nav class="mobile-bottom-nav" style="position:fixed;left:0;right:0;bottom:0;height:0;overflow:hidden"><button style="height:56px">筆記</button></nav><p>內容</p>` },
  { rule: "R17", name: "底部導覽列 56 高、在視窗內；沉浸模式 display:none 不算", bad: false, vp: "mobile",
    html: `<nav class="mobile-bottom-nav" style="position:fixed;left:0;right:0;bottom:0;height:56px;background:#ddd"><button style="height:56px">筆記</button></nav><nav class="mobile-bottom-nav" style="display:none"></nav><p>內容</p>` },
  { rule: "R11", screen: "split-tasks-equal", name: "寬版週曆在側欄新增任務", bad: false, vp: "desktop",
    html: week("A") + wideWeek },
  { rule: "R11", screen: "split-tasks-equal", name: "寬版側欄的新增按鈕看不到", bad: true, vp: "desktop",
    html: week("A") + wideWeek.replace('class="cal-create"', 'class="cal-create" hidden') },
  { rule: "R1", name: "展開箭頭被左側直條蓋住", bad: true, vp: "desktop",
    html: `<ul style="margin:20px;padding:0;list-style:none"><li style="position:relative;height:36px"><span style="position:absolute;left:0;top:0;width:12px;height:36px;background:#a33"></span><button style="position:absolute;left:2px;top:8px;width:16px;height:16px;z-index:0">▸</button><span style="position:absolute;left:0;top:0;width:12px;height:36px;z-index:1;background:#a33"></span></li></ul>` },
  { rule: "R1", name: "箭頭沒有被蓋住", bad: false, vp: "desktop",
    html: `<ul style="margin:20px;padding:0;list-style:none"><li style="position:relative;height:36px"><span style="position:absolute;left:0;top:0;width:3px;height:36px;background:#a33"></span><button style="position:absolute;left:14px;top:8px;width:16px;height:16px">▸</button></li></ul>` },
  { rule: "R2", name: "兩個按鈕重疊", bad: true, vp: "desktop",
    html: `<div style="margin:20px;position:relative;height:40px"><button style="position:absolute;left:0;width:80px;height:32px">甲</button><button style="position:absolute;left:60px;width:80px;height:32px">乙</button></div>` },
  { rule: "R2", name: "並排的按鈕不重疊；輸入框裡的清除鈕不算", bad: false, vp: "desktop",
    html: `<div style="margin:20px;display:flex;gap:4px"><button>甲</button><button>乙</button><span style="position:relative"><input style="width:120px"><button style="position:absolute;right:2px;top:2px">x</button></span></div>` },
  { rule: "R3", name: "文字被 overflow:hidden 切掉", bad: true, vp: "desktop",
    html: `<div style="margin:20px;width:80px;height:20px;overflow:hidden;white-space:nowrap">這是一段很長很長的文字會被切掉</div>` },
  { rule: "R3", name: "刻意的 ellipsis 不算", bad: false, vp: "desktop",
    html: `<div style="margin:20px;width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">這是一段很長很長的文字會被省略</div>` },
  { rule: "R4", name: "底部面板的最後一項被 flex 壓縮", bad: true, vp: "desktop",
    html: `<div class="ui-menu--sheet" style="position:fixed;left:0;right:0;bottom:0;height:200px;display:flex;flex-direction:column;overflow:hidden"><div style="min-height:0;overflow:hidden;background:#eee"><div style="height:90px">項目一</div></div><div style="min-height:0;overflow:hidden;background:#ddd"><div style="height:90px">項目二</div></div><div style="min-height:0;overflow:hidden;background:#ccc"><div style="height:90px">簡報</div></div></div>` },
  { rule: "R4", name: "會捲的面板，最後一項捲得到", bad: false, vp: "desktop",
    html: `<div class="ui-menu--sheet" style="position:fixed;left:0;right:0;bottom:0;height:200px;overflow:auto"><div style="height:120px;flex:none">項目一</div><div style="height:120px;flex:none">項目二</div><div style="height:60px;flex:none">簡報</div></div>` },
  { rule: "R4", name: "捲到底後最後一項還在底部導覽列下面（手機）", bad: true, vp: "mobile",
    html: `<div style="position:fixed;inset:0;overflow:auto"><div style="height:900px">很長的內容</div><button style="display:block;height:30px">最後一項：簡報</button></div><nav style="position:fixed;left:0;right:0;bottom:0;height:60px;background:#ddd">導覽列</nav>` },
  { rule: "R4", name: "捲動區底部留了導覽列高度的空間", bad: false, vp: "mobile",
    html: `<div style="position:fixed;inset:0;overflow:auto;padding-bottom:70px;box-sizing:border-box"><div style="height:900px">很長的內容</div><button style="display:block;height:30px">最後一項：簡報</button></div><nav style="position:fixed;left:0;right:0;bottom:0;height:60px;background:#ddd">導覽列</nav>` },
  { rule: "R5", name: "hover 時標題下那一行換行、把內容往下推", bad: true, vp: "desktop",
    html: `<style>.meta{width:220px;white-space:normal} .meta button{white-space:nowrap}.meta:hover button.t{white-space:normal;width:20px;display:inline-block}</style><div style="margin:20px"><h2>標題</h2><div class="meta"><button class="t">標籤按鈕</button> <span>修改</span></div><p>內文往下推</p></div>` },
  { rule: "R5", name: "量測前延遲載入的內容不算滑鼠移入造成的位移", bad: false, vp: "desktop",
    html: `<div style="margin:20px"><button>按鈕</button><p>內文</p></div><script>setTimeout(() => { document.querySelector("p").style.marginTop = "80px"; }, 80);</script>` },
  { rule: "R5", name: "量的那一刻剛好在存檔，狀態字變寬：和滑鼠無關", bad: false, vp: "desktop", html: saving() },
  { rule: "R5", name: "存檔的同時 hover 也真的推動內容：照報", bad: true, vp: "desktop",
    html: saving("button:hover{display:block;margin-top:20px}") },
  { rule: "R5", name: "hover 只變色、版面不動", bad: false, vp: "desktop",
    html: `<style>button:hover{background:#fcc}</style><div style="margin:20px"><h2>標題</h2><button>按鈕</button><p>內文</p></div>` },
  { rule: "R11", screen: "split-note-equal", name: "頁首按鈕仍有寬度，點擊卻被另一欄攔走", bad: true, vp: "desktop",
    html: '<div data-pane-id="B"><div class="view-strip-end"><button>預覽</button></div></div><div style="position:absolute;inset:0"></div>' },
  { rule: "R11", screen: "split-note-equal", name: "按到按鈕內的圖示，透明提示線不攔截點擊", bad: false, vp: "desktop",
    html: '<div data-pane-id="A"><div class="view-strip-end"><button><span>編輯</span></button></div></div><div style="position:absolute;inset:0;pointer-events:none"></div>' },
  { rule: "R11", name: "並排窗格裡的字超出窗格右緣（被切掉）", bad: true, vp: "desktop",
    html: `<div class="split-root--on"><div class="split-left" data-pane-size="narrow" style="width:200px;overflow:hidden"><div class="note-document" style="width:360px">當時美國長途電話網的交換機之間，線路閑置時，兩端會持續送出</div></div></div>` },
  { rule: "R11", name: "並排窗格裡的字折行在窗格內", bad: false, vp: "desktop",
    html: `<div class="split-root--on"><div class="split-left" data-pane-size="narrow" style="width:200px;overflow:hidden"><div class="note-document" style="width:200px">當時美國長途電話網的交換機之間，線路閑置時，兩端會持續送出</div></div></div>` },
  { rule: "R11", name: "窗格只有 600px 寬，data-pane-size 卻說 wide（尺寸等級與盒子對不上）", bad: true, vp: "desktop",
    html: `<section data-pane-size="wide" style="width:600px"><div class="note-document">短短一行字</div></section>` },
  { rule: "R11", name: "窗格 1000px 寬、data-pane-size 是 wide；600px 寬的是 narrow", bad: false, vp: "desktop",
    html: `<section data-pane-size="narrow" style="width:600px"><div class="note-document">短短一行字</div></section><section data-pane-size="wide" style="width:1000px"><div class="note-document">短短一行字</div></section>` },
  { rule: "R11", screen: "split-tasks-equal", name: "第一側沒有尺寸標記，仍能抓到週曆少一天", bad: true, vp: "desktop",
    html: week("A", 6) + week("B") },
  { rule: "R11", screen: "split-tasks-equal", name: "第二側週曆第七天藏在內層橫向捲軸後面", bad: true, vp: "desktop",
    html: week("A") + week("B", 7, 300) },
  { rule: "R11", screen: "split-tasks-equal", name: "第二側新增按鈕看不到", bad: true, vp: "desktop",
    html: week("A") + week("B").replace('class="cal-add"', 'class="cal-add" hidden') },
  { rule: "R11", screen: "split-tasks-equal", name: "兩側都放得下完整七天", bad: false, vp: "desktop",
    html: week("A") + week("B") },
  { rule: "R6", name: "寬度超過視窗，出現橫向捲軸", bad: true, vp: "mobile",
    html: `<div style="width:900px;height:20px;background:#eee">太寬</div>` },
  { rule: "R6", name: "沒有橫向捲軸", bad: false, vp: "mobile", html: `<div style="height:20px;background:#eee">剛好</div>` },
  { rule: "R7", name: "手機上 24×24 的按鈕", bad: true, vp: "mobile",
    html: `<div style="margin:30px"><button style="width:24px;height:24px;padding:0">x</button></div>` },
  { rule: "R7", name: "用 ::after 擴大到 44×44 的按鈕不算小", bad: false, vp: "mobile",
    html: `<style>.b{position:relative;width:24px;height:24px;padding:0}.b::after{content:"";position:absolute;inset:-14px}</style><div style="margin:30px"><button class="b">x</button></div>` },
  { rule: "R7", name: "捲動清單底端被切掉半列：捲過去就點得到，不算小", bad: false, vp: "mobile",
    html: `<ul role="listbox" style="margin:0;padding:0;list-style:none;height:70px;overflow-y:auto"><li role="option" style="height:44px"><button style="width:100%;height:44px">甲</button></li><li role="option" style="height:44px"><button style="width:100%;height:44px">乙</button></li></ul>` },
  { rule: "R7", name: "包在可捲動的 div 裡、底端被切掉的一列：捲過去就點得到，不算小", bad: false, vp: "mobile",
    html: `<div style="height:70px;overflow-y:auto"><ul style="margin:0;padding:0;list-style:none"><li><button style="width:100%;height:48px">甲</button></li><li><button style="width:100%;height:48px">乙</button></li></ul></div>` },
  { rule: "R7", name: "頁面捲到固定底列下面的一列：捲上來就點得到，不算小", bad: false, vp: "mobile",
    html: `<div style="height:2000px;position:relative"><button style="position:absolute;left:0;right:0;top:calc(100vh - 60px);height:44px">甲</button></div><nav style="position:fixed;left:0;right:0;bottom:0;height:120px;background:#ccc"></nav>` },
  { rule: "R7", name: "下半截被固定的提示蓋住的 44px 列：不是太小（被蓋住歸 R1／R4）", bad: false, vp: "mobile",
    html: `<button style="position:absolute;left:0;right:0;top:100px;height:44px">甲</button><div style="position:fixed;left:0;right:0;top:130px;height:40px;background:#333"></div>` },
  { rule: "R7", name: "整個看得到、但只有 30px 高的列仍然算小", bad: true, vp: "mobile",
    html: `<div style="height:200px;overflow-y:auto"><button style="width:100%;height:30px">甲</button></div>` },
  { rule: "R8", name: "樹狀清單同層標題縮排不齊", bad: true, vp: "desktop",
    html: `<ul role="tree" style="margin:20px;padding:0;list-style:none"><li role="treeitem" aria-level="1" style="padding-left:10px">甲</li><li role="treeitem" aria-level="1" style="padding-left:10px">乙</li><li role="treeitem" aria-level="1" style="padding-left:14px">丙</li><li role="treeitem" aria-level="1" style="padding-left:10px">丁</li></ul>` },
  { rule: "R8", name: "同層對齊", bad: false, vp: "desktop",
    html: `<ul role="tree" style="margin:20px;padding:0;list-style:none"><li role="treeitem" aria-level="1" style="padding-left:10px">甲</li><li role="treeitem" aria-level="1" style="padding-left:10px">乙</li><li role="treeitem" aria-level="1" style="padding-left:10px">丙</li></ul>` },
  { rule: "R8", name: "面板裡沒有清單 role 的列：圖示 20 和 18，字差 2px", bad: true, vp: "mobile",
    html: `<div role="dialog" style="display:flex;flex-direction:column;align-items:flex-start;margin:20px"><button style="display:flex;gap:10px;align-items:center;width:300px;height:44px;padding:0 8px;border:0"><svg aria-hidden="true" width="20" height="20"></svg>設定</button><button style="display:flex;gap:10px;align-items:center;width:300px;height:44px;padding:0 8px;border:0"><svg aria-hidden="true" width="18" height="18"></svg>登出</button></div>` },
  { rule: "R8", name: "面板裡上下排的列：圖示同大、字對齊（狀態圓點佔同寬的格）", bad: false, vp: "mobile",
    html: `<div role="dialog" style="display:flex;flex-direction:column;align-items:flex-start;margin:20px"><div style="display:grid;grid-template-columns:20px 1fr;column-gap:10px;padding:0 8px;width:300px;box-sizing:border-box"><span style="width:8px;height:8px;justify-self:center"></span><span>已連線</span></div><button style="display:flex;gap:10px;align-items:center;width:300px;height:44px;padding:0 8px;border:0"><svg aria-hidden="true" width="20" height="20"></svg>設定</button><button style="display:flex;gap:10px;align-items:center;width:300px;height:44px;padding:0 8px;border:0"><svg aria-hidden="true" width="20" height="20"></svg>登出</button></div>` },
  { rule: "R8", name: "面板裡左右並排的圖示按鈕不算上下排", bad: false, vp: "mobile",
    html: `<div role="dialog" style="display:flex;flex-direction:column;align-items:flex-start;margin:20px"><div style="display:flex"><button style="display:flex;gap:10px;align-items:center;justify-content:center;width:100px;height:44px;padding:0 8px;border:0"><svg aria-hidden="true" width="16" height="16"></svg>筆記</button><button style="display:flex;gap:10px;align-items:center;justify-content:center;width:100px;height:44px;padding:0 8px;border:0"><svg aria-hidden="true" width="16" height="16"></svg>很長的標籤</button></div><button style="display:flex;gap:10px;align-items:center;width:300px;height:44px;padding:0 8px;border:0"><svg aria-hidden="true" width="16" height="16"></svg><span>最上層</span></button></div>` },
  { rule: "R8", name: "開頭的字包在有內距的搜尋標示裡：標示框對齊就算對齊", bad: false, vp: "mobile",
    html: `<div role="dialog" style="display:flex;flex-direction:column;align-items:flex-start;margin:20px"><button style="display:flex;gap:10px;align-items:center;width:300px;height:44px;padding:0 8px;border:0"><svg aria-hidden="true" width="16" height="16"></svg><span><mark style='padding:0 2px'>版面</mark>檢查</span></button><button style="display:flex;gap:10px;align-items:center;width:300px;height:44px;padding:0 8px;border:0"><svg aria-hidden="true" width="16" height="16"></svg><span>父筆記</span></button></div>` },
  { rule: "R9", name: "手機點過之後 :hover 色留在列上", bad: true, vp: "mobile",
    html: `<style>li button{display:block;width:100%;height:44px;background:#fff;border:0;text-align:left}li button:hover{background:#333;color:#fff}</style><ul style="margin:0;padding:0;list-style:none"><li><button>甲</button></li><li><button>乙</button></li></ul>` },
  { rule: "R9", name: "只在有 hover 裝置才換色（@media (hover:hover)）", bad: false, vp: "mobile",
    html: `<style>li button{display:block;width:100%;height:44px;background:#fff;border:0;text-align:left}@media (hover:hover){li button:hover{background:#333;color:#fff}}</style><ul style="margin:0;padding:0;list-style:none"><li><button>甲</button></li><li><button>乙</button></li></ul>` },
  { rule: "R10", name: "清單直接畫在標題上（沒有浮層）", bad: true, vp: "desktop",
    html: `<div class="note-document" style="margin:20px;width:400px"><div style="height:34px"><ul role="listbox" style="margin:0;padding:4px;height:200px;list-style:none"><li>清單一</li><li>清單二</li></ul></div><textarea class="obsidian-title-input" style="width:380px;height:60px;display:block">筆記標題</textarea></div>` },
  { rule: "R10", name: "清單是不透明的浮層、蓋在標題上", bad: false, vp: "desktop",
    html: `<div class="note-document" style="margin:20px;width:400px"><div style="height:34px"></div><textarea class="obsidian-title-input" style="width:380px;height:60px;display:block">筆記標題</textarea></div><div class="ui-popover" style="position:fixed;left:30px;top:40px;width:200px;height:120px;background:#fff;z-index:50"><ul role="listbox" style="margin:0;padding:4px;list-style:none"><li>清單一</li><li>清單二</li></ul></div>` },
  { rule: "R10", name: "浮層透明：底下的字穿過來", bad: true, vp: "desktop",
    html: `<div class="note-document" style="margin:20px;width:400px"><div style="height:34px"></div><textarea class="obsidian-title-input" style="width:380px;height:60px;display:block">筆記標題</textarea></div><div class="ui-popover" style="position:fixed;left:30px;top:40px;width:200px;height:120px;background:transparent;z-index:50"><ul role="listbox" style="margin:0;padding:4px;list-style:none"><li>清單一</li><li>清單二</li></ul></div>` },
  { rule: "R12", name: "彈出清單的右邊出了視窗", bad: true, vp: "desktop",
    html: `<div class="ui-popover" style="position:fixed;left:1180px;top:100px;width:200px;height:100px;background:#fff"><ul role="listbox" style="margin:0;padding:4px;list-style:none"><li>清單一</li></ul></div>` },
  { rule: "R12", name: "鍵盤打開後對話框比視窗高、底下的按鈕出了視窗", bad: true, vp: "desktop",
    html: `<div role="dialog" style="position:fixed;left:300px;top:40px;width:400px;height:900px;background:#fff"><button style="position:absolute;bottom:10px">確定</button></div>` },
  { rule: "R12", name: "浮層整個在視窗內", bad: false, vp: "desktop",
    html: `<div class="ui-popover" style="position:fixed;left:900px;top:100px;width:200px;height:100px;background:#fff"><ul role="listbox" style="margin:0;padding:4px;list-style:none"><li>清單一</li></ul></div>` },
  { rule: "R13", name: "浮層寬 100px、內容 220px 被切掉", bad: true, vp: "desktop",
    html: `<div class="ui-popover" style="position:fixed;left:100px;top:100px;width:100px;overflow:hidden;background:#fff"><div style="width:220px;white-space:nowrap">一行比浮層寬的選項文字</div></div>` },
  { rule: "R13", name: "內容在浮層裡折行，不比浮層寬", bad: false, vp: "desktop",
    html: `<div class="ui-popover" style="position:fixed;left:100px;top:100px;width:100px;overflow:hidden;background:#fff"><div>一行比浮層寬的選項文字會折行</div></div>` },
  { rule: "R14", name: "對齊基準線的灰字行裡，圖示開頭的 inline-flex 按鈕把「＋ 標籤」抬高", bad: true, vp: "mobile",
    html: `<div style="margin:20px;display:flex;align-items:baseline;gap:16px;font:13px/1.4 sans-serif"><span>只有我</span><span>剛剛修改</span><div style="display:inline-flex;align-items:baseline"><button style="display:inline-flex;align-items:center;gap:4px;font:inherit;line-height:inherit;padding:0;border:0;background:none"><svg width=12 height=12 viewBox='0 0 24 24'><path d='M5 12h14M12 5v14' stroke='#000'/></svg> 標籤</button></div></div>` },
  { rule: "R14", name: "按鈕改成行內，但圖示是 display:block：🔒 掉到「只有我」上面一行", bad: true, vp: "mobile",
    html: `<div style="margin:20px;display:flex;align-items:baseline;gap:16px;font:13px/1.4 sans-serif"><button style="display:inline-block;white-space:nowrap;font:inherit;line-height:inherit;padding:0;border:0;background:none"><svg width=12 height=12 viewBox='0 0 24 24' style='display:block'><path d='M5 12h14M12 5v14' stroke='#000'/></svg> 只有我</button><span>剛剛修改</span></div>` },
  { rule: "R14", name: "同一顆按鈕改成行內：字回到同一條基準線", bad: false, vp: "mobile",
    html: `<div style="margin:20px;display:flex;align-items:baseline;gap:16px;font:13px/1.4 sans-serif"><span>只有我</span><span>剛剛修改</span><div style="display:inline-flex;align-items:baseline"><button style="display:inline-block;font:inherit;line-height:inherit;padding:0;border:0;background:none"><svg width=12 height=12 viewBox='0 0 24 24'><path d='M5 12h14M12 5v14' stroke='#000'/></svg> 標籤</button></div></div>` },
  { rule: "R18", name: "收合抽屜打開後只露出一列多", bad: true, vp: "mobile",
    html: `<section style="max-height:140px;display:flex;flex-direction:column;overflow:hidden"><div style="height:44px">待辦</div><div style="min-height:0;overflow-y:auto">${list(8)}</div></section>` },
  { rule: "R18", name: "清單露出三列以上", bad: false, vp: "mobile", html: scroller(200, list(8)) },
  { rule: "R18", name: "框夠高，但被裁切它的父層切到剩一列", bad: true, vp: "mobile", html: `<div style="height:80px;overflow:hidden">${scroller(300, list(8))}</div>` },
  { rule: "R18", name: "下半被固定底列蓋住，只剩一列", bad: true, vp: "mobile",
    html: `${scroller(300, list(8))}<nav style="position:fixed;left:0;right:0;top:70px;bottom:0;background:#ccc"></nav>` },
  { rule: "R18", name: "整塊在全版面板後面：不是正在看的東西", bad: false, vp: "mobile",
    html: `${scroller(80, list(8))}<section style="position:fixed;inset:0;background:#fff">全版面板</section>` },
  { rule: "R18", name: "停在底部的固定面板不被外層的短頁面裁掉：面板裡只露出一列要報", bad: true, vp: "mobile",
    html: `<div style="height:100px;overflow:auto"><section style="position:fixed;left:0;right:0;bottom:0;height:90px;background:#fff">${scroller(90, list(8))}</section></div>` },
  { rule: "R18", name: "固定面板夠高，外層頁面再短也不算", bad: false, vp: "mobile",
    html: `<div style="height:100px;overflow:auto"><section style="position:fixed;left:0;right:0;bottom:0;height:260px;background:#fff">${scroller(260, list(8))}</section></div>` },
  { rule: "R18", name: "只有橫向捲動的分頁列", bad: false, vp: "mobile",
    html: `<div style="overflow-x:auto;white-space:nowrap;height:36px">${'<button style="height:36px">分頁</button>'.repeat(20)}</div>` },
  { rule: "R18", name: "多行輸入框的高度是它自己的行數", bad: false, vp: "mobile", html: `<textarea rows="2">一\n二\n三\n四\n五\n六</textarea>` },
  { rule: "R18", name: "程式碼區塊看得到三行以上", bad: false, vp: "mobile",
    html: `<pre style="max-height:80px;overflow:auto;line-height:20px;margin:0">${"const a = 1;\n".repeat(10)}</pre>` },
  { rule: "R18", name: "程式碼區塊只看得到一行半", bad: true, vp: "mobile",
    html: `<pre style="max-height:30px;overflow:auto;line-height:20px;margin:0">${"const a = 1;\n".repeat(10)}</pre>` },
  { rule: "R18", name: "提示訊息多出幾 px：藏起來的不到半列", bad: false, vp: "mobile", html: scroller(48, `<div style="height:56px">已經存好了</div>`) },
  { rule: "R18", name: "量不到重複子項：用固定下限 44px 三列", bad: true, vp: "mobile", html: scroller(90, `<div style="height:400px">一大塊</div>`) },
  { rule: "R19", name: "按 Tab 停到的按鈕畫兩圈（outline 加 box-shadow）", bad: true, vp: "desktop",
    html: `<style>button:focus-visible{outline:2px solid red;box-shadow:0 0 0 4px blue}</style><button>兩圈</button>` },
  { rule: "R19", name: "停到的輸入框只換邊框顏色，沒有圈", bad: true, vp: "desktop",
    html: `<style>input{border:1px solid gray;outline:none}input:focus{border-color:red}</style><input aria-label="只換邊框">` },
  { rule: "R19", name: "自己一圈、外框又跟著畫一圈", bad: true, vp: "desktop",
    html: `<style>div:focus-within{outline:2px solid red}button:focus-visible{outline:2px solid red}</style><div><button>外框也畫</button></div>` },
  { rule: "R19", name: "剛好一圈：自己的 outline，或外框代替它畫；原本就有的陰影不算", bad: false, vp: "desktop",
    html: `<style>body{margin:20px}button{box-shadow:0 1px 2px gray}button:focus-visible{outline:2px solid red}label:focus-within{outline:2px solid red}input{outline:none}</style><button>一圈</button><label><input aria-label="框代替"></label>` },
  { rule: "R19", name: "唯一的一圈是 box-shadow（高對比模式看不到）", bad: true, vp: "desktop",
    html: `<style>button:focus-visible{outline:none;box-shadow:0 0 0 2px blue}</style><button>陰影環</button>` },
  { rule: "R19", name: "框被捲動的容器左右裁掉，只剩上下兩條線", bad: true, vp: "desktop",
    html: `<style>button:focus-visible{outline:2px solid red;outline-offset:2px}</style><div style="overflow:auto;width:200px;margin:20px;padding:10px 0"><button style="width:200px;border:0;padding:0">整列</button></div>` },
  { rule: "R19", name: "框只被裁掉一邊：還看得出是框", bad: false, vp: "desktop",
    html: `<style>button:focus-visible{outline:2px solid red;outline-offset:2px}</style><div style="overflow:auto;margin:20px;padding:0 10px 10px"><button>上緣貼齊</button></div>` },
  { rule: "R19", name: "不該畫框的文字欄畫了一圈", bad: true, vp: "desktop",
    html: `<style>body{margin:20px}textarea:focus-visible{outline:2px solid red}</style><textarea class="quick-capture-textarea" aria-label="記事"></textarea>` },
  { rule: "R20", name: "強制配色下按下的鈕只靠底色", bad: true, vp: "desktop",
    html: `<button aria-pressed="true" style="background:pink">按下</button>` },
  { rule: "R20", name: "外框是頁面底色：等於沒畫", bad: true, vp: "desktop",
    html: `<style>[aria-pressed]{outline:2px solid Canvas}</style><button aria-pressed="true">看不見的框</button>` },
  { rule: "R20", name: "強制配色下有外框；沒按下的不管", bad: false, vp: "desktop",
    html: `<style>@media (forced-colors: active){[aria-pressed="true"]{outline:2px solid Highlight}}</style><button aria-pressed="true">按下</button><button aria-pressed="false">沒按</button>` },
  { rule: "R20", name: "強制配色下關著的開關，滑塊和頁面同色", bad: true, vp: "desktop",
    html: `<button role="switch" aria-checked="false" aria-label="開關" style="width:40px;height:22px"><span style="display:block;width:16px;height:16px;background:gray"></span></button>` },
  { rule: "R21", name: "手指點手寫頁，程式拿焦點就畫出焦點框", bad: true, vp: "mobile",
    html: `<style>[tabindex]:focus-visible{outline:2px solid red}</style><div tabindex="0" style="height:500px" onpointerdown="this.focus()">手寫頁</div>` },
  { rule: "R21", name: "指標帶來的焦點有記號，不畫框", bad: false, vp: "mobile",
    html: `<style>[tabindex]:focus-visible{outline:2px solid red}[tabindex]:focus-visible[data-pointer-focus]{outline:none}</style><div tabindex="0" style="height:500px" onpointerdown="this.setAttribute('data-pointer-focus', ''); this.focus()">手寫頁</div>` },
];

const browser = await playwright.chromium.launch();
let failed = 0;
for (const c of CASES) {
  const vp = c.vp === "mobile" ? { id: "pixel5", mobile: true, device: "Pixel 5" } : { id: "1280", width: 1280, height: 800 };
  const context = await browser.newContext(contextOptions(vp));
  const page = await context.newPage();
  await page.setContent(STYLE + c.html);
  await installHelpers(page);
  const hits = await byId[c.rule].run(page, { vp, screen: { id: c.screen } });
  let ok = c.bad ? hits.length > 0 : hits.length === 0;
  if (c.after && !(await c.after(page))) ok = false; // a rule must not change what the page holds
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${c.rule} ${c.name}（${c.bad ? "應該報" : "不該報"}，報了 ${hits.length} 筆${hits[0] ? `：${JSON.stringify(hits[0].detail).slice(0, 120)}` : ""}）`);
  await context.close();
}
await browser.close();
console.log(`\n${CASES.length - failed}/${CASES.length} 通過`);
process.exit(failed ? 1 : 0);
