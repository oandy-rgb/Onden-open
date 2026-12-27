// R20 高對比模式（forced-colors）分得出選中／按下：底色會被系統拿掉，選中、按下、勾選、目前所在的元素要有看得見的外框
// （components/ui/ui.css 那一條共用規則）。開關另外要看得到滑塊（components/ui/Switch.css）：關著的開關沒有外框可靠。
// 在真的瀏覽器裡模擬強制配色量，元件自己寫的 outline 蓋掉那一條時會被抓到。

const STATE = '[aria-selected="true"], [aria-pressed="true"], [aria-checked="true"], [aria-current]:not([aria-current="false"])';

export default {
  id: "R20", name: "高對比模式下選中／按下的東西沒有記號", severity: 1,
  when: (vp) => vp.id === "1440",
  async run(page) {
    await page.emulateMedia({ forcedColors: "active" });
    const hits = await page.evaluate((state) => {
      const A = window.__audit;
      // 系統底色的框畫在系統底色上等於沒畫。
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = "Canvas";
      const canvas = getComputedStyle(probe).color;
      probe.remove();
      const found = (el, detail) => {
        const r = el.getBoundingClientRect();
        return { ...A.describe(el), detail, box: { x: r.x, y: r.y, w: r.width, h: r.height } };
      };
      const blankSwitches = [...document.querySelectorAll('[role="switch"]')].filter((el) => A.visible(el)
        && el.firstElementChild && ["rgba(0, 0, 0, 0)", canvas].includes(getComputedStyle(el.firstElementChild).backgroundColor))
        .map((el) => found(el, { thumb: "看不到" }));
      return blankSwitches.concat([...document.querySelectorAll(state)].filter((el) => el !== document.activeElement && A.visible(el)).flatMap((el) => {
        const s = getComputedStyle(el);
        if (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 && s.outlineColor !== canvas) return [];
        return [found(el, { outline: `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}` })];
      }));
    }, STATE);
    await page.emulateMedia({ forcedColors: "none" });
    return hits;
  },
};
