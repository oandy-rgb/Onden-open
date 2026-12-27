// The loading screen of pages/index.astro, before React: when the app's own code does not arrive, Astro's island
// loader (which has already asked twice) says `astro:hydration-error`, and nothing else is running to hear it. head.ts
// copies this function, as text, into an inline script of the web page, so it needs no file that could itself be lost: that is
// why it is plain JavaScript that uses nothing outside itself.
// It keeps lazyWithReload's rule with the same mark: one automatic reload per build, none within 30 s of the last,
// none offline (test/bootFailure.test.ts holds the two together). Comments stay outside the function (a comment
// inside would change the script's hash in the CSP).
/* global window, document, navigator, sessionStorage, localStorage, location -- the page runs this text as it stands */

export function watchBootFailure() {
  window.addEventListener("astro:hydration-error", function () {
    var screen = document.getElementById("app-initial-loading");
    if (!screen) return;
    var build = screen.getAttribute("data-build");
    var key = "onden.chunkReload";
    if (navigator.onLine !== false) {
      try {
        var mark = null;
        try { mark = JSON.parse(sessionStorage.getItem(key)); } catch { mark = null; }
        var known = mark && typeof mark.build === "string" && typeof mark.at === "number";
        if (!known || (mark.build !== build && Date.now() - mark.at >= 30000)) {
          sessionStorage.setItem(key, JSON.stringify({ build: build, at: Date.now() }));
          location.reload();
          return;
        }
      } catch {
        /* no storage, so nothing guards against a loop: leave the reload to the person */
      }
    }
    var chosen = null;
    try { chosen = localStorage.getItem("onden.locale"); } catch { chosen = null; }
    var zh = chosen === "zh-TW" || (chosen !== "en" && /^zh/i.test(navigator.language || ""));
    var text = document.createElement("p");
    text.setAttribute("role", "alert");
    text.textContent = zh ? "Onden 沒有載入完成，請重新整理。筆記沒有遺失。" : "Onden didn't finish loading. Reload the page. Your notes are safe.";
    var button = document.createElement("button");
    button.type = "button";
    button.textContent = zh ? "重新整理" : "Reload";
    button.onclick = function () { location.reload(); };
    screen.textContent = "";
    screen.className = "boot-failed";
    screen.append(text, button);
  });
}
