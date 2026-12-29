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

// The keyboard as Chrome on Android brings it (interactive-widget=resizes-content): the window itself gets shorter, in one step,
// or (`steps` > 1) a step per frame, as some keyboards rise.
export async function windowKeyboard(page, open, px = 300, steps = 1) {
  for (let i = 0; i < steps; i++) {
    const { width, height } = page.viewportSize();
    await page.setViewportSize({ width, height: height + (open ? -1 : 1) * (px / steps) });
    if (steps > 1) await page.evaluate(() => new Promise(requestAnimationFrame));
  }
}

/** Every frame of `action`, from before it until 450ms after (viewport settle + panel transition): when the frame was drawn and
 *  the top and bottom edge of each selector's first element (null while it is not there). An element that left is looked up again. */
export async function sampleFrames(page, selectors, action) {
  const sampler = await page.evaluateHandle(list => {
    const elements = [], frames = [];
    let id;
    // Read inside the rendering step, after style, layout and the page's own size observers, just before it is painted: what
    // was seen. A frame callback runs before those observers (it saw arrangements they replaced in the same frame), and a task
    // posted from it runs after the window may have changed again. So the callback only resizes a probe of its own, and the
    // probe's observer, newer than the page's, reads.
    const probe = document.body.appendChild(document.createElement("div"));
    probe.style.cssText = "position:fixed;left:0;top:0;height:1px;width:1px;visibility:hidden;pointer-events:none";
    let time, odd = false;
    function sample(t) {
      time = t;
      probe.style.width = (odd = !odd) ? "2px" : "1px";
      id = requestAnimationFrame(sample);
    }
    function read() {
      frames.push({ t: time ?? performance.now(), boxes: list.map((selector, i) => {
        if (!elements[i]?.isConnected) elements[i] = document.querySelector(selector);
        if (!elements[i]?.getClientRects().length) return null;
        const r = elements[i].getBoundingClientRect();
        return [r.top - visualViewport.offsetTop, r.bottom - visualViewport.offsetTop];
      }) });
    }
    read();
    const watch = new ResizeObserver(read);
    watch.observe(probe);
    id = requestAnimationFrame(sample);
    return () => { cancelAnimationFrame(id); watch.disconnect(); probe.remove(); return frames; };
  }, selectors);
  let frames;
  try {
    await action();
    await page.waitForTimeout(450);
  } finally {
    frames = await sampler.evaluate(stop => stop());
    await sampler.dispose();
  }
  return frames;
}

// Track each original element from its first appearance. Losing it mid-action is a failure.
// `leap`: it may take its new place in one frame (it moves with the window), but never go past it and come back.
export async function measurePanelMotion(page, check, label, targets, action) {
  const tracks = Object.values(targets);
  const frames = (await sampleFrames(page, tracks.map(t => t.selector), action)).map(f => f.boxes.map(box => box?.[0] ?? null));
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
