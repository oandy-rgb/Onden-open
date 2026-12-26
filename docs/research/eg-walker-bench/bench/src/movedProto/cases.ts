// 提案 4.2 固定案例表的 37 列（跑法同 run.ts）。第一欄 X（衝突時顯示的那邊），第二欄 Y；want＝null 表示走不到答案、交給逐行合併加出口檢查；clean＝最後是「已合併」(true) 還是衝突。
import { mergeBody, mergeVersions, splitUnits, type Side } from "./proto.js";

const 甲 = "甲段講天氣很好。", 乙 = "乙段說午餐吃麵。", 丙 = "丙段記下週要考試。", 丁 = "丁段寫回家作業。", 戊 = "戊段是晚上的事。", 己 = "己段最後收尾。", 新 = "新段是另外一件事。";
const P = (...p: string[]) => p.join("\n\n");
const ABC = P(甲, 乙, 丙);
const T = (n = 80) => `| 科 | 分 |\n| --- | --- |\n| 數 | ${n} |`;
const Q = "> 引言第一行\n> 引言第二行";
const K = (b = "b") => `\`\`\`\ncode a\n\ncode ${b}\n\`\`\``;
const L = "- 清單一\n- 清單二", L1 = "- 清單一";
const nums = (...n: string[]) => n.join("\n");
const 長 = "今天下午去圖書館還書順便借新的小說然後回家";
const call = "Call mom today", report = "Write the report today", milk = "Buy milk today", eggs = "Buy milk and eggs today", gym = "Go to the gym today";

// lines：走逐行合併的那幾列裡，還要比文字的。
type Row = [no: number, base: string, x: string, y: string, want: string | null, clean: boolean, lines?: string];
const rows: Row[] = [
  [1, ABC, P(丙, 甲, 乙), P(甲, `${乙}改`, 丙), P(丙, 甲, `${乙}改`), true],
  [2, ABC, P(乙, 丙, 甲), P(`${甲}改`, 乙, 丙), P(乙, 丙, `${甲}改`), true],
  [3, ABC, P(乙, 丙, 甲), P(甲, 新, 乙, 丙), P(新, 乙, 丙, 甲), true],
  [4, ABC, P(丙, 甲, 乙), P(甲, 新, 乙, 丙), P(丙, 甲, 新, 乙), true],
  [5, ABC, P(乙, 丙, 甲), P(乙, 丙), P(乙, 丙), true],
  [6, ABC, P(乙, 丙, 甲), P(甲, 丙), P(丙, 甲), true],
  [7, ABC, P(乙, 丙, 甲), P(`${甲}\n${乙}`, 丙), null, false],
  [8, ABC, P(乙, 丙, 甲), P(丙, 甲, 乙), null, false],
  [9, P(甲, 乙, 甲), P(乙, 甲, 甲), P(甲, `${乙}改`, 甲), null, true],
  [10, ABC, P(乙, 丙, `${甲}改`), P(甲, `${乙}改`, 丙), P(`${乙}改`, 丙, `${甲}改`), true],
  [11, ABC, P(乙, 甲, 丙), P(甲, 乙, `${丙}改`), P(乙, 甲, `${丙}改`), true],
  [12, ABC, P(乙, `${丙}我`, 甲), P(甲, 乙, `${丙}你`), P(乙, `${丙}我`, 甲), false],
  [13, ABC, P(丙, 甲, 乙), P(甲, 乙, 丙, 丁), P(丙, 甲, 乙, 丁), true],
  [14, nums("1. 一", "2. 二", "3. 三"), nums("3. 三", "1. 一", "2. 二"), nums("1. 一", "2. 二改", "3. 三"), nums("3. 三", "1. 一", "2. 二改"), true],
  [15, P(甲, 乙, 丙, 丁, 戊, 己), P(`${甲}X`, 乙, 己, 丙, 丁, 戊), P(`${甲}Y`, `${乙}\n${丙}`, 丁, 戊, 己), null, false],
  [16, P(甲, 乙, 丙, 丁), P(丁, 甲, `${乙}我`, 丙), P(甲, `${乙}你`, 丙, 丁), P(丁, 甲, `${乙}我`, 丙), false],
  [17, P(甲, T(), 丙), P(T(), 丙, 甲), P(甲, T(85), 丙), P(T(85), 丙, 甲), true],
  [18, P(甲, Q, 丙), P(Q, 丙, 甲), P(甲, Q, `${丙}改`), P(Q, `${丙}改`, 甲), true],
  [19, P(甲, K(), 丙), P(K(), 丙, 甲), P(甲, K("bb"), 丙), P(K("bb"), 丙, 甲), true],
  [20, P(L, T(), 丙), P(丙, L, T()), P(L, T(85), 丙), P(丙, L, T(85)), true],
  [21, P(T(), 丙, L1), P(丙, L1, T()), P(T(), 丙, L1, T(90)), P(丙, L1, T(90), T()), true],
  [22, P(甲, 乙), P(乙, 甲), P(`${甲}改`, 乙), P(乙, `${甲}改`), true],
  [23, `${ABC}\n`, P(乙, 丙, 甲), `${P(甲, `${乙}改`, 丙)}\n`, P(`${乙}改`, 丙, 甲), true],
  [24, ABC, P(甲, 丙, 乙), P(甲, `${乙}改`, 丙), P(甲, 丙, `${乙}改`), true],
  [25, ABC, P(乙, 丙, 甲), `${P(甲, 乙, 丙, 丁)}\n`, `${P(乙, 丙, 丁, 甲)}\n`, true],
  [26, ABC, P(甲, 丙, 乙), P(`${甲}\n${乙}`, 新, 丙), null, false],
  [27, P(甲, 乙), P(乙, 甲), P(甲, `${乙}改`), P(`${乙}改`, 甲), true],
  [28, ABC, P(乙, 丙, `${甲}改`), P(乙, 丙), P(乙, 丙, `${甲}改`), false],
  [29, P(L, T(), 丙), P("- 清單二\n- 清單一", T(), 丙), P("- 清單二", T(), 丙), P("- 清單二", T(), 丙), true],
  [30, ABC, P(乙, `${甲}改`, 丙), P(甲, `${乙}\n${丙}`), P(乙, `${甲}改`, 丙), false],
  [31, ABC, P(乙, 甲, 丙), P(甲, `${乙}改`, `${丙}改`), P(`${乙}改`, 甲, `${丙}改`), true],
  // 兩邊搬同一段、其中一邊也改字：不能說已合併卻丟掉一邊的搬動
  [32, ABC, P(甲, 丙, 乙), P(`${乙}改`, 甲, 丙), P(甲, 丙, 乙), false],
  // 一邊搬、另一邊把那段從中間切開（沒有標點）：前後半不能拆散顛倒，逐行合併本來就答對
  [33, P(長, 乙, 丙), P(乙, 丙, 長), P(長.slice(0, -4), 長.slice(-4), 乙, 丙), null, true, P(乙, 丙, 長.slice(0, -4), 長.slice(-4))],
  // 刪掉的段落只剩和別段共用的詞：刪除不能不見
  [34, P(call, report, milk), P(eggs, call, report), P(call, report), P(eggs, call, report), false],
  // 兩邊都搬而且改同一段：逐行合併把那段放兩次，不能說已合併
  [35, P(甲, 乙, 丙, 丁, 戊), P(甲, 乙, 丙, 戊, `${丁}我`), P(甲, 丙, 戊, `${丁}你`, 乙), null, false],
  // 走逐行那條路的刪改衝突：刪掉的段落只剩和別段共用的詞
  [36, P(call, report, milk, gym), P(call, gym, report, eggs), P(call, gym, report), null, false],
  // 一邊把一段切成兩段，另一邊把上面的段落對調：切開的兩半不能被隔開
  [37, P("## 作車", "## 晚報", "## 考宿", "啡舍今天開門，告示明天再貼。", "> 引言第一行\n> 引言第二行"),
    P("## 作車", "## 考宿", "## 晚報", "啡舍今天開門，告示明天再貼。", "> 引言第一行\n> 引言第二行"),
    P("## 作車", "## 晚報", "啡舍今天開門", "告示明天再貼。", "> 引言第一行\n> 引言第二行"), null, false],
];

let bad = 0;
for (const [no, base, x, y, want, clean, lines] of rows) {
  const sides: Side[] = [{ writer: { origin: "x", seq: 1 }, text: x }, { writer: { origin: "y", seq: 1 }, text: y }];
  const all = mergeVersions(base, sides), back = mergeVersions(base, [...sides].reverse());
  const got = all.path === "lines" ? null : all.answer.merged;
  const right = got === want && all.answer.clean === clean && (lines === undefined || all.answer.merged === lines);
  if (!right) bad++;
  console.log(`${right ? "ok " : "NG "} ${no} ${all.path}${all.refused ? `(${all.refused})` : ""} ${all.answer.clean ? "merged" : "conflict"}`
    + (want === null || got !== want ? ` → ${JSON.stringify(all.answer.merged)}｜逐行 ${mergeBody(base, x, y).clean ? "merged" : "conflict"} ${JSON.stringify(mergeBody(base, x, y).merged)}` : "")
    + (back.answer.merged !== all.answer.merged || back.answer.clean !== all.answer.clean ? `｜對調 ${back.answer.clean ? "merged" : "conflict"} ${JSON.stringify(back.answer.merged)}` : ""));
}
console.log(`不符 ${bad}／${rows.length}；${splitUnits(ABC).units.length === 3 ? "" : "切段異常"}`);
