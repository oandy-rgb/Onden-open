import assert from 'node:assert/strict';
import { launch, startSite, openApp, waitSaved } from './env.mjs';
import { IDS } from './seed.mjs';

const browser = await launch(), site = await startSite();
try {
  const boards = [IDS.taskNote, IDS.slidesNote];
  const { page, errors } = await openApp(browser, site, { width: 1800, height: 900 }, {
    extraSeed: page => page.evaluate(async ({boards, cards}) => {
      for (const [i,id] of boards.entries()) {
        const result = await fetch(`/api/boards/${id}`, { method:'PATCH', headers:{'content-type':'application/json'},
          body: JSON.stringify({ cards:{ upsert:cards[i].map((nodeId,j)=>({nodeId,x:360+j*320,y:75+j*250,width:260})) } }) });
        if (!result.ok) throw Error(await result.text());
      }
    }, {boards,cards:[[IDS.childA,IDS.childB],[IDS.childC,IDS.deepChild]]}),
  });
  await page.goto(`${site.base}?view=notes&node=${boards[0]}&lens=canvas&right=note:${boards[1]}:canvas`);
  const panel = i => page.locator(`[data-board-id="${boards[i]}"]`);
  const cards = i => panel(i).locator('.react-flow__node-card');
  const layout = i => cards(i).evaluateAll(nodes=>Object.fromEntries(nodes.map(n=>[n.dataset.id,n.style.transform])));
  const ready = async () => { for (const i of [0,1]) await cards(i).nth(1).waitFor(); };
  await ready();
  for (const i of [1,0]) {
    const untouched = await layout(1-i), initial = await layout(i);
    const area = panel(i).locator('.react-flow__pane');
    const empty = await area.evaluate(el=>{
      const box = el.getBoundingClientRect();
      for (let y=130;y<box.height-150;y+=50) for (let x=110;x<box.width-100;x+=60)
        if (document.elementFromPoint(box.left+x,box.top+y)===el) return {x,y};
      throw Error('No clear board point');
    });
    await area.click({button:'right',position:empty});
    if (process.env.SHOTS) await page.screenshot({path:`${process.env.SHOTS}-${i}.png`});
    await page.getByText('在這裡建立筆記',{exact:true}).click({timeout:4000});
    await cards(i).nth(Object.keys(initial).length).waitFor();
    const added = Object.keys(await layout(i)).find(id=>!(id in initial));
    assert.ok(added);
    await panel(i).locator(`[data-id="${added}"].react-flow__node`).click({button:'right'});
    await page.getByText('從白板移除',{exact:true}).click();
    await panel(i).locator(`[data-id="${added}"].react-flow__node`).waitFor({state:'detached'});
    assert.deepEqual(await layout(i),initial);
    assert.deepEqual(await layout(1-i),untouched);
    const tidy = async () => {
      await page.keyboard.press('Control+k');
      await page.locator('.palette-modal input').fill('整理白板');
      await page.locator('.palette-item').filter({hasText:'整理白板'}).first().click();
      await page.waitForFunction(({id,initial})=>[...document.querySelectorAll(`[data-board-id="${id}"] .react-flow__node-card`)].some(n=>initial[n.dataset.id]!==n.style.transform),{id:boards[i],initial},{timeout:4000});
      assert.deepEqual(await layout(1-i),untouched);
    };
    await tidy();
    await page.keyboard.press('Control+z');
    await page.waitForFunction(({id,initial})=>[...document.querySelectorAll(`[data-board-id="${id}"] .react-flow__node-card`)].every(n=>initial[n.dataset.id]===n.style.transform),{id:boards[i],initial},{timeout:4000});
    assert.deepEqual(await layout(i),initial);
    await tidy();
    console.log(boards[i], 'create/remove/tidy/undo/tidy OK',await layout(i));
    if (i===1) await page.locator('[data-pane-swap]').click();
  }
  await waitSaved(page);
  const saved = await Promise.all([layout(0),layout(1)]);
  const address = new URL(page.url()).searchParams;
  assert.equal(address.get('node'),boards[1]);
  assert.equal(address.get('right'),`note:${boards[0]}:canvas`);
  await page.reload();
  await ready();
  assert.deepEqual(await Promise.all([layout(0),layout(1)]),saved);
  assert.deepEqual(errors,[]);
  console.log('Reload: both independent layouts retained');
} finally { await browser.close(); site.close(); }
