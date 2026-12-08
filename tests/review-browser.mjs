import assert from 'node:assert/strict';
import {chromium, devices, webkit} from 'playwright-core';

const origin = new URL(process.argv[2] || 'http://127.0.0.1:8787');
if (!['127.0.0.1','localhost'].includes(origin.hostname)) throw new Error('Use the local test server');
const catalog = await (await fetch(new URL('/opportunities.json',origin))).json();
const example = catalog.records.find(r => r.listing_type !== 'editorial' &&
  Array.isArray(r.eligibility_conditions.residence.countries) && r.eligibility_conditions.residence.countries.includes('JP'));
assert.ok(example,'The local fixture needs a reviewed Japan listing');
const now = Date.parse('2026-12-08T06:00:00Z');
const hour = 3_600_000;
const engine = process.env.REVIEW_BROWSER || 'chromium';
assert.ok(['chromium','webkit'].includes(engine));
const browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({channel:'chrome'});

function listing(id,added,deadline = now + 48*hour) {
  const at = new Date(deadline).toISOString();
  return {...structuredClone(example),id,round_id:id,added_at:new Date(added).toISOString(),
    title_ja:'テスト '+id,title_en:'Example '+id, official_url:'https://organizer.example/'+id,
    availability:'accepting', deadline:at,deadline_at:at,deadline_timezone:'UTC',deadline_timezone_status:'confirmed',
    deadline_date_only:false,deadline_time_status:'confirmed',deadline_date:null,deadline_local_datetime:null,
    deadline_calendar_timezone:null};
}

const country = '/ja/jp/';
const selector = key => '[data-review-'+key+']';
const ui = (page,key) => page.locator(selector(key)).filter({visible:true}).first();
const visible = async (page,key) => ui(page,key).waitFor({state:'visible'});
const hiddenPanel = async page => page.locator(selector('panel')).waitFor({state:'hidden'});
async function card(page, id, round = undefined) {
  await page.waitForFunction(({id,round}) => {
    const el = document.querySelector('[data-review-card]');
    return el?.checkVisibility() && el.dataset.id === id && (!round || el.dataset.roundId === round);
  }, {id,round});
}
async function message(page,pattern) {
  await page.waitForFunction(({source,flags}) => new RegExp(source,flags).test(
    document.querySelector('[data-review-message]')?.textContent ?? ''), {source:pattern.source,flags:pattern.flags});
}
async function open(page) {
  await ui(page,'start').click();
  await visible(page,'card');
}
async function fixture(records, {standalone=false,storage=true,locale='ja-JP',path=country} = {}) {
  const context = await browser.newContext({...devices['iPhone 13'],locale});
  context.setDefaultTimeout(5500);
  await context.addInitScript(({standalone,storage}) => {
    Object.defineProperty(navigator,'standalone',{value:standalone});
    if (!storage) Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Storage unavailable','SecurityError');}});
  },{standalone,storage});
  const live = {records,ended_rounds:[],now};
  await context.route('**/*',route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'organizer.example') return route.fulfill({contentType:'text/html',body:'<title>Organizer fixture</title>'});
    if (url.origin !== origin.origin) return route.abort();
    if (url.pathname !== '/opportunities.json') return route.continue();
    return route.fulfill({json:{...catalog, generated_at:new Date(live.now).toISOString(),
      records:live.records,ended_rounds:live.ended_rounds}});
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.clock.setFixedTime(new Date(now));
  const lang = path.split('/')[1];
  await page.goto(new URL('/'+lang+'/',origin).href);
  await page.locator('[data-residence-choice="JP"]').first().click();
  assert.equal(new URL(page.url()).pathname,path);
  return {context,page,live,async finish(){await context.close();assert.deepEqual(errors,[]);}};
}

async function savedStatus(page,id,status) {
  const saved = page.locator('[data-saved-item][data-id="'+id+'"][data-saved-status="'+status+'"]');
  await saved.waitFor({state:'visible'});
  return saved;
}

async function rounds() {
  const recent = Array.from({length:7},(_,i)=>listing('round-'+i,now-(i+1)*hour));
  const {page,context,live,finish} = await fixture([...recent,listing('older',now-8*24*hour)]);
  await page.locator('[data-review-start][data-count="5"]').waitFor();
  await hiddenPanel(page);
  assert.ok(await page.locator('main [data-country-record]').first().isVisible());
  assert.match(await ui(page,'hub').innerText(),/最近追加/);
  assert.equal(await ui(page,'start').getAttribute('data-count'),'5');

  await open(page); await card(page,'round-0');
  const popup = context.waitForEvent('page');
  await ui(page,'official').click();
  const official = await popup;
  await official.waitForURL('https://organizer.example/round-0');
  await official.close();
  await page.bringToFront();
  await card(page,'round-0');
  await ui(page,'close').click();
  await hiddenPanel(page);
  assert.doesNotMatch(await ui(page,'hub').innerText(),/すべて確認しました/);

  await open(page); await card(page,'round-0');
  await page.keyboard.press('ArrowRight'); await card(page,'round-1');
  await page.keyboard.press('ArrowLeft'); await card(page,'round-2');
  await page.keyboard.press('Control+z'); await card(page,'round-1');
  await ui(page,'skip').click(); await card(page,'round-2');
  await page.keyboard.press('Escape'); await hiddenPanel(page);
  await page.reload();
  await open(page); await card(page,'round-2');

  live.now += hour;
  await page.clock.setFixedTime(new Date(live.now));
  live.records = [listing('arrived-mid-session',live.now),...live.records];
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  for (const id of ['round-2','round-3','round-4']) {
    await card(page,id); await ui(page,'skip').click();
  }
  await hiddenPanel(page);
  await message(page,/残り\s*1|あと\s*1|未確認[^。]*1件/);
  assert.doesNotMatch(await ui(page,'hub').innerText(),/すべて確認しました/);
  await ui(page,'undo').click(); await card(page,'round-4');
  await ui(page,'skip').click(); await hiddenPanel(page);
  await open(page); await card(page,'arrived-mid-session');
  await ui(page,'skip').click(); await hiddenPanel(page);
  await message(page,/今回の新着をすべて確認しました！/);
  await page.reload();
  await visible(page,'hub');
  await page.locator('[data-review-start][data-count="0"]').waitFor();
  assert.ok(await page.locator(selector('start')).isDisabled());
  await ui(page,'saved').click();
  let item = await savedStatus(page,'round-0','open');
  assert.match(await ui(page,'panel').innerText(),/保存しても応募は完了しません/);
  assert.equal(await item.locator('[data-saved-official]').count(),1);
  await ui(page,'close').click();

  live.records[1].title_ja += '（表記訂正）';
  await ui(page,'saved').click(); await savedStatus(page,'round-0','open');
  await ui(page,'close').click();
  live.records[1].eligibility_conditions.purchase = 'required';
  await ui(page,'saved').click(); await savedStatus(page,'round-0','changed');
  await ui(page,'close').click();

  live.records = live.records.filter(r=>r.id!=='round-0');
  await ui(page,'saved').click();
  item = await savedStatus(page,'round-0','unavailable');
  assert.equal(await item.locator('[data-saved-official]').count(),0);
  await ui(page,'close').click();
  live.now += 49*hour;
  await page.clock.setFixedTime(new Date(live.now));
  await ui(page,'saved').click();
  item = await savedStatus(page,'round-0','ended');
  assert.equal(await item.locator('[data-saved-official]').count(),0);
  await ui(page,'close').click();

  live.records.push({...listing('round-0',live.now,live.now+hour),round_id:'next-month'});
  await page.reload();
  await open(page); await card(page,'round-0','next-month');
  await ui(page,'later').click(); await hiddenPanel(page);
  await page.locator('details:has([data-review-reset]) > summary').click();
  await ui(page,'reset').click();
  assert.equal(await page.evaluate(()=>localStorage.getItem('freebietrail.residence')),null);
  await page.reload();
  await open(page); await card(page,'round-0','next-month');
  await ui(page,'close').click();
  await ui(page,'saved').click();
  assert.equal(await page.locator('[data-saved-item]').count(),0);
  await finish();
}

async function returningVisitor() {
  const {page,live,finish} = await fixture([listing('original',now-hour)],{locale:'en-GB',path:'/en/jp/'});
  await open(page); await card(page,'original');
  await ui(page,'skip').click(); await hiddenPanel(page);
  live.now += 2*hour;
  await page.clock.setFixedTime(new Date(live.now));
  live.records.push(...Array.from({length:7},(_,i)=>listing('fresh-'+i,live.now-i*60_000)));
  await page.reload(); await open(page);
  for (let i=0;i<5;i++) {
    await card(page,'fresh-'+i);
    await ui(page,'skip').click();
  }
  await hiddenPanel(page);
  await message(page,/2.*(?:left|remain|unreviewed)|(?:remaining|unreviewed).*2/i);
  assert.doesNotMatch(await ui(page,'message').innerText(),/reviewed all|all (?:caught up|reviewed)/i);
  await open(page);
  for (const id of ['fresh-5','fresh-6']) {
    await card(page,id);
    await ui(page,'skip').click();
  }
  await hiddenPanel(page);
  await finish();
}

async function emptyAndUnavailable() {
  const empty = await fixture([listing('old',now-8*24*hour)]);
  await message(empty.page,/今回の新着はありません/); await hiddenPanel(empty.page);
  assert.doesNotMatch(await ui(empty.page,'hub').innerText(),/すべて確認しました/);
  assert.equal(await empty.page.locator(selector('card')).count(),0);
  await empty.finish();
  const denied = await fixture([listing('open',now-hour)],{storage:false});
  const link = denied.page.locator('[data-country-record] a[href*="/ja/opportunities/"]').first();
  await link.click();
  assert.ok(await denied.page.locator('main h1').isVisible());
  await denied.finish();
}

// Dispatch the touch sequence consumed by both listeners, preserving bubbling and cancelability.
// This checks the site's gesture arbitration independently of the iOS system gesture.
async function gesture(page,dx,dy,{edge=false}={}) {
  return page.evaluate(({dx,dy,edge}) => {
    const card = document.querySelector('[data-review-card]');
    const rect = card.getBoundingClientRect();
    const x = edge ? 5 : rect.left + rect.width/2;
    const y = Math.max(50,Math.min(innerHeight-50,rect.top+40));
    const target = edge ? document.elementFromPoint(x,y) : card;
    const dispatch = (name,clientX,clientY) => {
      const point = {identifier:42,target,clientX,clientY};
      const e = new Event(name,{bubbles:true,cancelable:true});
      Object.defineProperties(e,{
        touches:{value:name === 'touchend' ? [] : [point]}, changedTouches:{value:[point]},
      });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    dispatch('touchstart',x,y);
    const intercepted = dispatch('touchmove',x+dx,y+dy);
    dispatch('touchend',x+dx,y+dy);
    return intercepted;
  },{dx,dy,edge});
}

async function nativeTouch(page,dx,dy) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const {x,y} = await ui(page,'card').evaluate(el => {
      const rect = el.parentElement.getBoundingClientRect();
      return {x:Math.round(rect.left+rect.width/2), y:Math.round(rect.top+rect.height/2)};
    });
    const touch = (type,x,y) => cdp.send('Input.dispatchTouchEvent',{type,
      touchPoints:type === 'touchEnd' ? [] : [{x,y,radiusX:2,radiusY:2}]});
    await touch('touchStart',x,y);
    for (let step=1;step<=6;step++) await touch('touchMove',x+dx*step/6,y+dy*step/6);
    await touch('touchEnd');
  } finally {await cdp.detach();}
}

async function gestures() {
  const records = [0,1,2].map(i=>listing('gesture-'+i,now-(1+i)*hour));
  records[0].description_ja = '縦スクロールを確認するための長い応募条件です。'.repeat(140);
  const {page,finish} = await fixture(records,{standalone:true});
  await page.locator('[data-history-controls]').waitFor({state:'visible'});
  await open(page); await card(page,'gesture-0');
  assert.equal(await gesture(page,0,-100),false,'upward motion must be available for native scrolling');
  await card(page,'gesture-0');
  assert.equal(await gesture(page,0,100),false,'downward motion must be available for native scrolling');
  await card(page,'gesture-0');
  const action = await ui(page,'card').evaluate(el=>getComputedStyle(el).touchAction);
  assert.notEqual(action,'none','vertical scrolling must remain possible');
  if (engine === 'chromium') {
    await nativeTouch(page,0,-120);
    await page.waitForFunction(()=>document.querySelector('[data-review-card]').parentElement.scrollTop > 0);
    await card(page,'gesture-0');
    await nativeTouch(page,85,2);
  } else await gesture(page,85,2);
  await card(page,'gesture-1');
  await gesture(page,-85,2); await card(page,'gesture-2');
  assert.equal(await ui(page,'card').getAttribute('data-id'),'gesture-2');
  // The existing Home Screen handler recognizes rightward swipes from the edge.
  await gesture(page,135,0,{edge:true});
  await page.waitForURL(new URL('/ja/',origin).href);
  await page.goForward();
  await visible(page,'hub');
  if (!await ui(page,'card').isVisible()) await open(page);
  await card(page,'gesture-2');
  await ui(page,'skip').click();
  await hiddenPanel(page);
  await ui(page,'saved').click(); await savedStatus(page,'gesture-0','open');
  assert.equal(await page.locator('[data-saved-item]').count(),1);
  await finish();
}

try {
  await rounds();
  await returningVisitor();
  await emptyAndUnavailable();
  await gestures();
  console.log(engine + ': optional review, fixed rounds, return, keyboard, buttons, undo, saved changes, expiry, reset, touch and Home Screen history passed');
} finally {
  await browser.close();
}
