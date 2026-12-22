import assert from 'node:assert/strict';
import { launch, startSite, openApp } from './env.mjs';
import { IDS } from './seed.mjs';

const browser = await launch(), site = await startSite();
try {
  for (const other of [IDS.parent, IDS.long]) {
    const { context, page, errors } = await openApp(browser, site, { width: 1600, height: 820 });
    await page.goto(`${site.base}?view=notes&node=${IDS.long}&lens=editor&right=note:${other}:content`);
    if (other === IDS.long) await page.locator('.split-pane .note-mode-switch button').first().click();
    const editors = page.locator('.note-document .cm-content[contenteditable=true]');
    await editors.nth(1).waitFor();
    await editors.nth(1).click({ position: { x: 8, y: 10 } });
    await page.keyboard.press('Control+Home');
    await page.keyboard.insertText('交換保留\n'.repeat(90));
    await page.evaluate(() => {
      const views = [...document.querySelectorAll('.note-document .cm-content')].map(el => el.cmTile.root.view);
      window.originalViews = views;
      views[0].dispatch({ selection: { anchor: 12, head: 23 } });
      views[1].dispatch({ selection: { anchor: 37 } });
    });
    const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await frame();
    await page.evaluate(() => window.originalViews.forEach((v,i) => { v.dom.closest('.note-document').scrollTop = 212 + i * 300; }));
    await frame();
    const read = () => page.evaluate(() => [...document.querySelectorAll('.note-document .cm-content')]
      .sort((a,b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map(el => {
        const v = el.cmTile.root.view, { anchor, head } = v.state.selection.main;
        return { instance: window.originalViews.indexOf(v), y: el.closest('.note-document').scrollTop, anchor, head, text: v.state.doc.toString() };
      }));
    const before = await read(), depth = await page.evaluate(() => history.length);
    assert.ok(before[0].y > 0 && before[1].y > before[0].y);
    if (process.env.SHOTS) await page.screenshot({path:`${process.env.SHOTS}-${other}-before.png`});
    const swap = page.locator('[data-pane-swap]');
    await swap.click();
    await frame();
    const after = await read();
    if (process.env.SHOTS) await page.screenshot({path:`${process.env.SHOTS}-${other}-after.png`});
    console.log(other, after.map(({ text, ...v }) => ({ ...v, length: text.length })), page.url());
    assert.deepEqual(after.map(v => v.instance), [1,0]);
    assert.deepEqual(after, [...before].reverse());
    assert.equal(new URL(page.url()).searchParams.get('node'), other);
    assert.equal(await page.evaluate(() => history.length), depth);
    await swap.click();
    await frame();
    assert.deepEqual(await read(), before);
    if (other === IDS.parent) {
      await swap.click();
      await page.locator('.split-pane .split-pane-name').click();
      await page.keyboard.press('Control+k');
      await page.locator('.palette-modal input').fill('任務清單');
      await page.locator('.palette-item').filter({hasText:'任務清單'}).first().click();
      for (const [key, id] of [['', IDS.taskNote], ['Alt+ArrowLeft', other], ['Alt+ArrowRight', IDS.taskNote]]) {
        if (key) await page.keyboard.press(key);
        await page.waitForURL(url => url.searchParams.get('node') === id, { timeout: 5000 });
        assert.equal(new URL(page.url()).searchParams.get('right'), `note:${IDS.long}:content`);
        await frame();
        assert.deepEqual((await read()).at(-1), before[0]);
        console.log(key || 'search', id, 'other host unchanged');
      }
      const panel = page.locator('.info-panel:visible');
      if (!await panel.count()) await page.keyboard.press('Control+.');
      for (const [host,id] of [['B',IDS.taskNote],['A',IDS.long],['B',IDS.taskNote]]) {
        await page.locator(`[data-pane-id=${host}] .obsidian-title-input`).focus();
        await page.locator(`.info-panel[data-note-id="${id}"]:visible`).waitFor({timeout:5000});
        assert.equal(await panel.count(),1);
        await panel.locator('.info-panel-tab').first().click();
        assert.equal(await panel.getAttribute('data-note-id'),id);
        console.log('inspector',host,id);
      }
      await page.keyboard.press('Control+e');
      await page.locator('[data-pane-id=B] .obsidian-preview').waitFor({timeout:5000});
      assert.equal(await page.locator('[data-pane-id=A] .note-document .cm-content:visible').count(),1);
      await page.keyboard.press('Control+e');
      await page.locator('[data-pane-id=B] .note-document .cm-content').waitFor({timeout:5000});
      console.log('Ctrl+E B preview and edit; A editor unchanged');
    } else {
      // Same note, different ranges. Navigate away on both hosts before returning.
      const choose = async (host, query) => {
        await page.locator(`[data-pane-id=${host}] .obsidian-title-input`).evaluate(el => el.focus({preventScroll:true}));
        await page.keyboard.press('Control+k');
        await page.locator('.palette-modal input').fill(query);
        await page.locator('.palette-item').filter({hasText:query}).first().click();
        await frame();
      };
      const position = ({y, anchor, head}) => ({y, anchor, head});
      const check = async (host, key, expected) => {
        await page.locator(`[data-pane-id=${host}] .obsidian-title-input`).evaluate(el => el.focus({preventScroll:true}));
        await page.keyboard.press(`Alt+Arrow${key}`);
        await page.waitForFunction(([host, length]) => document.querySelector(`[data-pane-id=${host}] .cm-content`)?.cmTile?.root.view.state.doc.length === length, [host,expected.text.length], {timeout:5000}).catch(error => { console.log(host,key,page.url(),expected.text.length); throw error; });
        await frame();
        const actual = (await read())[host === 'A' ? 1 : 0];
        console.log(host, key, position(actual), 'expected', position(expected));
        assert.deepEqual(position(actual), position(expected));
      };
      await choose('A', '任務清單');
      await choose('B', '有子筆記的父筆記');
      for (const host of ['A','B']) {
        const editor = page.locator(`[data-pane-id=${host}] .note-document .cm-content`);
        await editor.click({position:{x:8,y:10}});
        await page.keyboard.press('Control+Home');
        await page.keyboard.insertText(`${host}前進\n`.repeat(70));
        await editor.evaluate((el, anchor) => el.cmTile.root.view.dispatch({selection:{anchor,head:anchor+3}}), host === 'A' ? 18 : 31);
      }
      await frame();
      await page.evaluate(() => document.querySelectorAll('.note-document').forEach((el,i) => {el.scrollTop = 150 + i * 200;}));
      await frame();
      const next = await read();
      assert.ok(next.length === 2 && next.every(v => v.y > 0 && v.anchor !== v.head));
      console.log('away',page.url(),next.map(position));
      await swap.click();
      await check('B', 'Left', before[1]);
      await check('A', 'Left', before[0]);
      await check('A', 'Right', next[0]);
      await check('B', 'Right', next[1]);
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally { await browser.close(); site.close(); }
