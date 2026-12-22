import assert from 'node:assert/strict';
import { launch, startSite, openApp } from './env.mjs';
import { IDS } from './seed.mjs';

const browser = await launch(), site = await startSite();
try {
  const { page, errors } = await openApp(browser, site, { width: 1800, height: 900 });
  await page.goto(`${site.base}?view=notes&node=${IDS.parent}&lens=canvas&right=note:${IDS.parent}:canvas`);
  const pane = host => page.locator(`[data-pane-id=${host}]`);
  const cards = host => pane(host).locator('.react-flow__node');
  await cards('A').first().waitFor();
  await page.locator('.split-pane-body').waitFor();
  if (process.env.SHOTS) await page.screenshot({path:`${process.env.SHOTS}.png`});
  await cards('B').first().waitFor({timeout:5000});
  const frame = () => page.evaluate(() => new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  const camera = host=>pane(host).locator('.react-flow__viewport').evaluate(el=>el.style.transform);
  const card = (host,id)=>pane(host).locator(`.react-flow__node[data-id="${id}"]`);
  const pos = (host,id)=>card(host,id).evaluate(el=>el.style.transform);
  const ids = await cards('A').evaluateAll(els=>els.map(el=>el.dataset.id).sort());
  assert.deepEqual(await cards('B').evaluateAll(els=>els.map(el=>el.dataset.id).sort()),ids);
  const [,one,two] = ids;
  const initial = await camera('A');
  const other = await camera('B');
  const b = await pane('B').locator('.react-flow').boundingBox();
  await page.mouse.move(b.x+100,b.y+130);
  await page.mouse.wheel(0,120);
  await page.waitForFunction(previous=>document.querySelector('[data-pane-id=B] .react-flow__viewport').style.transform!==previous,other,{timeout:3000});
  await frame();
  assert.equal(await camera('A'),initial);
  const pick = async(host,id)=>{await card(host,id).click({position:{x:35,y:10}}); await frame();};
  await pick('A',one);
  await pick('B',two);
  const state = () => page.evaluate(()=>[...document.querySelectorAll('.graph-panel')].map(panel=>({
    camera:panel.querySelector('.react-flow__viewport').style.transform,
    selected:[...panel.querySelectorAll('.react-flow__node.selected')].map(el=>el.dataset.id),
  })));
  const before = await state();
  console.log('before',before);
  assert.deepEqual(before.map(s=>s.selected),[[one],[two]]);
  await page.evaluate(()=>{window.originalBoards=[...document.querySelectorAll('.react-flow')];});
  await page.locator('[data-pane-swap]').click();
  await frame();
  assert.deepEqual(await state(),before);
  assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('.react-flow')].sort((a,b)=>a.getBoundingClientRect().left-b.getBoundingClientRect().left).map(el=>window.originalBoards.indexOf(el))),[1,0]);
  const drag = async(host,id,dx)=>{
    const start = await pos(host,id);
    const area = await pane(host).locator('.react-flow').boundingBox();
    await page.mouse.click(area.x+100,area.y+130);
    await frame();
    const box = await card(host,id).boundingBox();
    const x = box.x+box.width/2, y = box.y+box.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+dx,y+26,{steps:12});
    await page.mouse.up();
    await frame();
    const end = await pos(host,id);
    console.log(host,id,start,'→',end);
    assert.notEqual(start,end);
    assert.equal(await pos(host==='A'?'B':'A',id),end);
    return end;
  };
  const movedB = await drag('B',two,45);
  const movedA = await drag('A',one,-36);
  assert.equal(await pos('B',two),movedB);
  await page.reload();
  for (const host of ['A','B']) {
    await card(host,one).waitFor();
    assert.equal(await pos(host,one),movedA);
    assert.equal(await pos(host,two),movedB);
  }
  console.log('reload: both edits present in both panes');
  assert.deepEqual(errors,[]);
} finally { await browser.close(); site.close(); }
