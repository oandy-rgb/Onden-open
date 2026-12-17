import { launch, startSite, openApp, VIEWPORTS } from '../layout-audit/env.mjs';
import { SCREENS } from '../layout-audit/screens.mjs';
import { keyboard, measurePanelMotion } from './helpers/panelMotion.mjs';

const dir = process.argv.indexOf('--dir');
const site = await startSite(dir < 0 ? 'dist-browser' : process.argv[dir + 1]);
const browser = await launch();
const check = (label, ok, detail = '') => {
  console.log(ok ? 'PASS' : 'FAIL', label, detail);
  if (!ok) process.exitCode = 1;
};
try {
  const vp = { ...VIEWPORTS.find(v => v.id === 'pixel5'), motion: 'no-preference' };
  const { page, errors } = await openApp(browser, site, vp);
  for (const [id, selector, fixed] of [
    ['create-panel', '.quick-capture-textarea', false],
    ['search-palette', '.palette-input-wrap input', true],
    ['settings', 'dialog[open] .ui-search__input', true],
  ]) {
    await SCREENS.find(s => s.id === id).go({ page, site, vp, phone: true });
    const field = page.locator(selector).first();
    await field.tap({ timeout: 5000 });
    const initial = await field.boundingBox();
    for (const up of [true, false]) {
      await measurePanelMotion(page, check, `${id} keyboard ${up ? 'up' : 'down'}`, { input: { selector, fixed } }, () => keyboard(page, up));
      check(`${id}: visible and focused`, await field.evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.matches(':focus') && r.top >= visualViewport.offsetTop && r.bottom <= visualViewport.offsetTop + visualViewport.height;
      }));
    }
    check(`${id}: returns to original position`, Math.abs(initial.y - (await field.boundingBox()).y) <= 2);
  }
  check('no page errors', !errors.length, errors.join(' | '));
} finally {
  await browser.close();
  await site.close();
}
