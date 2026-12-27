// The stickers that come with the app: 60 pictures of Microsoft Fluent Emoji (MIT; src/vendor/fluent-emoji, rebuilt by
// scripts/builtin-stickers.mjs), in a few groups. Loaded on use only (hooks/useBuiltinStickers; the boot check refuses it in the boot JS), with
// the drawings inside this chunk, so they work offline and with no server. They are not rows of the sticker table: one placed is a copy that
// carries its own drawing (`art.svg`, @onden/markdown placedSticker), so it stays when a later version drops the picture.

import type { StickerArt } from "@onden/markdown/ink";
import { t } from "./i18n";
import { builtinStickerId } from "./stickerPanelModel";

const drawings = import.meta.glob<string>("../vendor/fluent-emoji/*.svg", { query: "?raw", import: "default", eager: true });

/** [number, file, name, search words]. The number is in the sticker's id, which 「最近用過」 keeps: never reuse or change one. The name is a UI
 *  string (zh-TW in the dictionary); the words find the picture in either language. */
const GROUPS: ReadonlyArray<{ id: string; name: string; pictures: ReadonlyArray<readonly [number, string, string, string]> }> = [
  { id: "feelings", name: "Feelings", pictures: [
    [1, "grinning-face", "Grinning face", "開心 笑 哈哈 happy smile"],
    [2, "smiling-eyes", "Smiling face", "開心 微笑 害羞 happy blush"],
    [3, "tears-of-joy", "Laughing to tears", "大笑 爆笑 哭笑 lol funny"],
    [4, "smiling-hearts", "Face with hearts", "喜歡 愛 幸福 love like"],
    [5, "winking", "Winking face", "俏皮 wink"],
    [6, "sunglasses", "Face with sunglasses", "墨鏡 酷 帥 cool"],
    [7, "thinking", "Thinking face", "思考 疑惑 hmm wonder"],
    [8, "sleeping", "Sleeping face", "睡覺 累 想睡 sleep tired"],
    [9, "crying", "Crying face", "難過 哭 傷心 sad cry"],
    [10, "angry", "Angry face", "怒 不爽 mad"],
    [11, "partying", "Partying face", "派對 開心 party celebrate"],
    [12, "shocked", "Shocked face", "驚訝 震驚 scream surprise"],
  ] },
  { id: "marks", name: "Marks", pictures: [
    [13, "heart", "Heart", "喜歡 愛 紅心 love like"],
    [14, "star", "Little star", "重點 收藏 最愛 favourite important"],
    [15, "sparkles", "Sparkles", "亮晶晶 閃 新 shine new"],
    [16, "fire", "Fire", "熱門 加油 急 hot"],
    [17, "hundred", "Full marks", "滿分 100 讚 perfect score"],
    [18, "check", "Tick", "勾 完成 正確 check done yes"],
    [19, "cross", "Cross", "叉 錯 取消 wrong no"],
    [20, "right-arrow", "Right arrow", "箭頭 下一步 next go"],
    [21, "exclamation", "Exclamation mark", "注意 重要 important"],
    [22, "question", "Question mark", "疑問 不懂 why ask"],
    [23, "light-bulb", "Light bulb", "想法 靈感 點子 idea"],
    [24, "warning", "Warning", "注意 小心 careful alert"],
  ] },
  { id: "weather", name: "Weather", pictures: [
    [25, "sun", "Sunny", "晴天 熱 sun"],
    [26, "cloudy", "Cloudy", "陰天 雲 cloud"],
    [27, "rain", "Rainy", "雨天 雨 rain"],
    [28, "snowflake", "Snowflake", "下雪 冷 冬天 snow cold winter"],
    [29, "rainbow", "Rainbow", "希望 hope"],
    [30, "moon", "Moon", "晚上 睡覺 night"],
  ] },
  { id: "food", name: "Food and drink", pictures: [
    [31, "apple", "Apple", "水果 fruit"],
    [32, "strawberry", "Strawberry", "水果 fruit berry"],
    [33, "ramen", "Noodles", "拉麵 晚餐 午餐 ramen bowl"],
    [34, "shortcake", "Cake slice", "甜點 草莓蛋糕 dessert"],
    [35, "coffee", "Hot drink", "咖啡 茶 coffee tea"],
    [36, "bubble-tea", "Bubble tea", "珍奶 手搖 飲料 boba drink"],
  ] },
  { id: "study", name: "Studying", pictures: [
    [37, "books", "Books", "讀書 課本 book read"],
    [38, "pencil", "Pencil", "寫 作業 write homework"],
    [39, "memo", "Note paper", "紀錄 考試 note exam"],
    [40, "graduation-cap", "Graduation cap", "畢業 學校 school graduate"],
    [41, "laptop", "Laptop", "電腦 程式 computer code"],
    [42, "alarm-clock", "Alarm clock", "時間 截止 起床 time deadline"],
    [43, "pushpin", "Pushpin", "重點 釘選 pin"],
    [44, "target", "Target", "靶 專注 goal aim focus"],
  ] },
  { id: "outings", name: "Outings and parties", pictures: [
    [45, "airplane", "Airplane", "旅行 出國 travel flight plane"],
    [46, "bus", "Bus", "交通 通勤 transport"],
    [47, "bicycle", "Bicycle", "單車 運動 bike"],
    [48, "house", "House", "回家 家 home"],
    [49, "party-popper", "Party popper", "慶祝 恭喜 celebrate congrats"],
    [50, "balloon", "Balloon", "派對 party"],
    [51, "gift", "Gift", "生日 present"],
    [52, "birthday-cake", "Birthday cake", "生日 慶生 birthday"],
    [53, "trophy", "Trophy", "冠軍 第一名 win award"],
  ] },
  { id: "animals", name: "Animals", pictures: [
    [54, "cat", "Cat", "貓咪 喵 kitty pet"],
    [55, "dog", "Dog", "狗狗 汪 puppy pet"],
    [56, "rabbit", "Rabbit", "兔兔 bunny"],
    [57, "bear", "Bear", "熊熊"],
    [58, "panda", "Panda", "熊貓"],
    [59, "frog", "Frog", "蛙"],
    [60, "butterfly", "Butterfly", "春天 spring"],
  ] },
];

/** The side of a built-in's own box (page units before it is fitted to what is on screen). */
const SIDE = 128;

export type BuiltinSticker = { id: string; file: string; name: string; words: string; art: StickerArt };

export const BUILTIN_GROUPS: ReadonlyArray<{ id: string; name: string; stickers: BuiltinSticker[] }> = GROUPS.map((group) => ({
  id: group.id,
  name: group.name,
  stickers: group.pictures.map(([number, file, name, words]) => ({
    id: builtinStickerId(number), file, name, words,
    art: { v: 1, box: { w: SIDE, h: SIDE }, ink: { strokes: [], shapes: [] }, texts: [], images: [], svg: drawings[`../vendor/fluent-emoji/${file}.svg`]! },
  })),
}));

export const BUILTIN_STICKERS: readonly BuiltinSticker[] = BUILTIN_GROUPS.flatMap((group) => group.stickers);

/** The built-ins that hold every word of `query` in their name (either language), search words or group (any case). */
export function searchBuiltinStickers(query: string): BuiltinSticker[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return BUILTIN_GROUPS.flatMap((group) => group.stickers.filter((s) => {
    const haystack = `${s.name} ${t(s.name)} ${s.words} ${group.name} ${t(group.name)}`.toLocaleLowerCase();
    return words.every((word) => haystack.includes(word));
  }));
}
