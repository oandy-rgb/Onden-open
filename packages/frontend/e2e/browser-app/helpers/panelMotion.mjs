// Simulate only visual viewport height, not IME composition or browser panning.
export function keyboard(page, open) {
  return page.evaluate(async up => {
    for (const px of up ? [60, 120, 180, 240, 300] : [240, 180, 120, 60, 0]) {
      await new Promise(requestAnimationFrame);
      if (px) Object.defineProperty(visualViewport, 'height', { configurable: true, value: innerHeight - px });
      else delete visualViewport.height;
      visualViewport.dispatchEvent(new Event('resize'));
    }
  }, open);
}

// The keyboard as Chrome on Android brings it (interactive-widget=resizes-content): the window itself gets shorter, in one step.
export async function windowKeyboard(page, open, px = 300) {
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width, height: open ? height - px : height + px });
}

// Track each original element from its first appearance. Losing it mid-action is a failure.
// `leap`: it may take its new place in one frame (it moves with the window), but never go past it and come back.
export async function measurePanelMotion(page, check, label, targets, action) {
  const tracks = Object.values(targets);
  const sampler = await page.evaluateHandle(selectors => {
    const elements = [], frames = [];
    let id;
    function sample() {
      frames.push(selectors.map((selector, i) => {
        const el = elements[i] ??= document.querySelector(selector);
        return el?.getClientRects().length ? el.getBoundingClientRect().top - visualViewport.offsetTop : null;
      }));
      id = requestAnimationFrame(sample);
    }
    sample();
    return () => { cancelAnimationFrame(id); return frames; };
  }, tracks.map(t => t.selector));
  let frames;
  try {
    await action();
    await page.waitForTimeout(450); // viewport settle + panel transition
  } finally {
    frames = await sampler.evaluate(stop => stop());
    await sampler.dispose();
  }
  for (const [i, name] of Object.keys(targets).entries()) {
    const y = frames.map(frame => frame[i]).filter(Number.isFinite);
    const steps = y.slice(1).map((pos, j) => Math.abs(pos - y[j]));
    const peak = Math.max(0, ...steps);
    const net = Math.abs(y.at(-1) - y[0]);
    const extra = steps.reduce((sum, step) => sum + step, 0) - net;
    const start = tracks[i].appears ? frames.findIndex(f => f[i] !== null) : 0;
    const complete = y.length >= 3 && frames.length - start === y.length;
    check(`${label}: ${name} stays steady or moves smoothly`, complete && extra <= 2 && (tracks[i].fixed ? net <= 2 : tracks[i].leap || peak <= 160),
      `extra ${extra.toFixed(1)}px, peak ${peak.toFixed(1)}px, net ${net.toFixed(1)}px: ${y.map(Math.round).filter((v,j,a) => v !== a[j-1]).join(' → ')}`);
  }
}
