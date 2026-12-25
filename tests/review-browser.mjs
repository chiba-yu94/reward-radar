import assert from 'node:assert/strict';
import {chromium, devices, webkit} from 'playwright-core';

const origin = new URL(process.argv[2] || 'http://127.0.0.1:8787');
if (!['127.0.0.1','localhost'].includes(origin.hostname)) throw new Error('Use the local test server');
const catalog = await (await fetch(new URL('/opportunities.json',origin))).json();
const example = catalog.records.find(r => r.category === 'sweepstakes' && r.required_expense?.kind === 'free' &&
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

const directory = '/ja/sweepstakes/';
const selector = key => '[data-review-'+key+']';
const ui = (page,key) => page.locator(selector(key)).filter({visible:true}).first();
const visible = async (page,key) => ui(page,key).waitFor({state:'visible'});
const hiddenPanel = async page => page.locator(selector('panel')).waitFor({state:'hidden'});
async function card(page, id, round = undefined) {
  await page.waitForFunction(({id,round}) => {
    const el = document.querySelector('[data-review-card]');
    return el?.checkVisibility() && el.dataset.id === id && (!round || el.dataset.roundId === round) &&
      !document.querySelector('[data-review-skip]')?.disabled;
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
async function fixture(records, {standalone=false,storage=true,locale='ja-JP',path=directory,desktop=false,reducedMotion='no-preference'} = {}) {
  const device = desktop ? {viewport:{width:1280,height:800}} : devices['iPhone 13'];
  const context = await browser.newContext({...device,locale,reducedMotion});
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
  await page.goto(new URL(path,origin).href);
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
  Object.assign(recent[0], {campaign_verified:true,organizer_verified:false});
  recent[0].giveaway_ja = {...recent[0].giveaway_ja, prize:'テスト賞品詰め合わせ', winners:'20名'};
  const skill = {...listing('different-category',now),category:'skill-bounty'};
  const overseas = listing('overseas',now);
  overseas.eligibility_conditions.residence = {status:'verified',countries:['US'],regions:{}};
  const paid = {...listing('paid',now),required_expense:{kind:'purchase'}};
  const {page,context,live,finish} = await fixture([...recent,skill,overseas,paid,listing('older',now-8*24*hour)]);
  await page.locator('[data-review-start][data-count="5"]').waitFor();
  await hiddenPanel(page);
  assert.ok(await page.locator('main [data-record]').first().isVisible());
  assert.match(await ui(page,'hub').innerText(),/直近7日の新着は7件/);
  assert.equal(await ui(page,'start').getAttribute('data-count'),'5');

  await open(page); await card(page,'round-0');
  assert.match(await ui(page,'card').innerText(),/テスト賞品詰め合わせ/);
  assert.match(await ui(page,'card').innerText(),/20名/);
  assert.doesNotMatch(await ui(page,'card').innerText(),/居住国|条件未確認|州・地域の条件/);
  assert.match(await ui(page,'card').locator('[data-organizer-unverified] ~ [data-review-official]').innerText(),/掲載元/);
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
  for (const id of ['round-2','round-3','round-4','round-5','round-6']) {
    await card(page,id); await ui(page,'skip').click();
  }
  await hiddenPanel(page);
  await message(page,/残り1件/);
  assert.doesNotMatch(await ui(page,'hub').innerText(),/すべて確認しました/);
  await ui(page,'undo').click(); await card(page,'round-6');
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
  assert.equal(await item.locator('[data-organizer-unverified] ~ [data-saved-official]').count(),1);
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
  const {page,live,finish} = await fixture([{...listing('original',now-hour),campaign_verified:true,organizer_verified:false}],{locale:'en-GB',path:'/en/jp/'});
  await open(page); await card(page,'original');
  assert.match(await ui(page,'card').locator('[data-organizer-unverified]').innerText(),/Organizer unverified/);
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
  const link = denied.page.locator('[data-record] a[href*="/ja/opportunities/"]').first();
  await link.click();
  assert.ok(await denied.page.locator('main h1').isVisible());
  await denied.finish();
}

// Dispatch the touch sequence consumed by both listeners, preserving bubbling and cancelability.
// This checks the site's gesture arbitration independently of the iOS system gesture.
async function gesture(page,dx,dy,{edge=false,cancel=false}={}) {
  return page.evaluate(({dx,dy,edge,cancel}) => {
    const card = document.querySelector('[data-review-card]');
    const rect = card.getBoundingClientRect();
    const x = edge ? 5 : rect.left + rect.width/2;
    const y = Math.max(50,Math.min(innerHeight-50,rect.top+40));
    const target = edge ? document.elementFromPoint(x,y) : card;
    const dispatch = (name,clientX,clientY) => {
      const point = {identifier:42,target,clientX,clientY};
      const e = new Event(name,{bubbles:true,cancelable:true});
      Object.defineProperties(e,{
        touches:{value:['touchend','touchcancel'].includes(name) ? [] : [point]}, changedTouches:{value:[point]},
      });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    dispatch('touchstart',x,y);
    const intercepted = dispatch('touchmove',x+dx,y+dy);
    if (cancel) {
      const style = getComputedStyle(card);
      const pose = style.transform === 'none' ? new DOMMatrix() : new DOMMatrix(style.transform);
      const result = {x:pose.m41,rotation:Math.atan2(pose.b,pose.a)*180/Math.PI,shadow:style.boxShadow};
      dispatch('touchcancel',x+dx,y+dy);
      return result;
    }
    dispatch('touchend',x+dx,y+dy);
    return intercepted;
  },{dx,dy,edge,cancel});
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
  records[0].giveaway_ja = {...records[0].giveaway_ja,prize:'縦スクロールを確認するための長い賞品説明です。'.repeat(140)};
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

// Record the transitions the browser actually creates. The app still runs each
// animation on its own clock; the test does not shorten or finish it.
async function watchMotion(page) {
  await page.evaluate(() => {
    const native = Element.prototype.animate;
    const log = [];
    const activity = {interrupt:null,log};
    window.reviewTestMotion = activity;
    Element.prototype.animate = function (...args) {
      const anim = native.apply(this,args);
      if (!this.matches('[data-review-card]')) return anim;
      const id = this.dataset.id;
      const token = log.length;
      const translated = anim.effect.getKeyframes().map(frame => {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none';
        probe.style.width = this.offsetWidth+'px';
        probe.style.height = this.offsetHeight+'px';
        probe.style.transform = frame.transform || 'none';
        document.body.append(probe);
        const value = getComputedStyle(probe).transform;
        const matrix = value === 'none' ? new DOMMatrix() : new DOMMatrix(value);
        probe.remove();
        return {x:matrix.m41,y:matrix.m42,scale:Math.hypot(matrix.a,matrix.b),opacity:frame.opacity};
      });
      const keys = () => Object.keys(localStorage).filter(key=>key.startsWith('freebie-trail.review.v1.decision.'));
      const rect = this.getBoundingClientRect();
      log.push({phase:'start',id,token,frames:translated,duration:anim.effect.getTiming().duration,
        left:rect.left,right:rect.right,viewport:innerWidth,
        decisions:keys().length, panelOpen:document.querySelector('[data-review-panel]').open});
      anim.finished.then(()=>log.push({phase:'finish',id,token,panelOpen:document.querySelector('[data-review-panel]').open}),
        ()=>log.push({phase:'cancel',id,token}));
      if (activity.interrupt) queueMicrotask(() => {
        const panel = document.querySelector('[data-review-panel]');
        const interrupt = activity.interrupt;
        if (interrupt !== 'repeat') activity.interrupt = null;
        if (interrupt === 'close') panel.querySelector('[data-review-close]').click();
        else if (interrupt === 'escape') panel.dispatchEvent(new Event('cancel',{cancelable:true}));
        else if (interrupt === 'repeat') {
          log.push({phase:'lock',id,buttons:[...panel.querySelectorAll('[data-review-skip],[data-review-later],[data-review-undo]')].map(el=>el.disabled)});
          panel.querySelector('[data-review-skip]').click();
          panel.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));
          panel.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true,bubbles:true}));
        }
      });
      return anim;
    };
  });
}

const trace = page => page.evaluate(()=>window.reviewTestMotion.log);
const arm = (page,interrupt=null) => page.evaluate(value=>{
  window.reviewTestMotion.log.length = 0;
  window.reviewTestMotion.interrupt = value;
},interrupt);
const decisions = page => page.evaluate(()=>Object.keys(localStorage)
  .filter(key=>key.startsWith('freebie-trail.review.v1.decision.')).map(key=>JSON.parse(localStorage.getItem(key)).action));
async function waitForMotion(page) {
  await page.waitForFunction(()=>!document.querySelector('[data-review-card]')?.getAnimations().some(a=>a.playState === 'running'));
}

function direction(animation,side,returning=false) {
  assert.ok(animation,'a card transition should have been created');
  const start = animation.frames[0].x, end = animation.frames.at(-1).x;
  assert.ok(side * (returning ? start - end : end - start) > 24,
    `expected ${returning ? 'return from' : 'exit to'} ${side > 0 ? 'right' : 'left'}, got x=${start} to ${end}`);
  if (returning) assert.ok(Math.abs(end)<2,'restored card must end in the center');
}

// Exercise intermediate states that are otherwise too short to interact with via
// Playwright's actionability checks, which deliberately wait for movement to settle.
async function directionalMotion() {
  const {page,finish} = await fixture([0,1,2].map(i=>listing('motion-'+i,now-(i+1)*hour)),{desktop:true});
  await watchMotion(page);
  await open(page); await card(page,'motion-0'); await waitForMotion(page);

  const heading = await ui(page,'card').locator('h3').boundingBox();
  const x = heading.x + heading.width/2, y = heading.y+heading.height/2;
  await page.mouse.move(x,y); await page.mouse.down();
  await page.mouse.move(x+36,y+2,{steps:3});
  const displacement = await ui(page,'card').evaluate(el=>new DOMMatrix(getComputedStyle(el).transform).m41);
  assert.ok(displacement>0 && displacement<=40,'the card should follow a short uncommitted drag');
  await page.mouse.up(); await card(page,'motion-0'); await waitForMotion(page);
  assert.deepEqual(await decisions(page),[]);
  const canceled = await gesture(page,-90,1,{cancel:true});
  assert.ok(canceled.x < -60 && canceled.rotation < 0 && canceled.rotation >= -2.1);
  assert.notEqual(canceled.shadow,'none');
  await card(page,'motion-0'); await waitForMotion(page);
  assert.deepEqual(await decisions(page),[],'OS touch cancellation cannot commit a decision');
  assert.ok(Math.abs(await ui(page,'card').evaluate(el=>{
    const value=getComputedStyle(el).transform;
    return value === 'none' ? 0 : new DOMMatrix(value).m41;
  }))<2,'an incomplete drag returns to the center');

  for (const [index,side] of [[0,1],[1,-1]]) {
    await arm(page,'repeat');
    if (side > 0) await ui(page,'later').click();
    else await page.keyboard.press('ArrowLeft');
    await card(page,'motion-'+(index+1)); await waitForMotion(page);
    const events = await trace(page);
    const out = events.find(e=>e.phase === 'start' && e.id === 'motion-'+index);
    direction(out,side);
    const travel = out.frames.at(-1).x - out.frames[0].x;
    assert.ok(side > 0 ? out.left+travel>=out.viewport : out.right+travel<=0,
      'the entire outgoing card must clear the viewport');
    assert.ok(out.duration>=180 && out.duration<=240,'exit must complete in 180 to 240 ms');
    assert.equal(out.decisions,index,'the decision is committed after exit');
    const locks = events.filter(event=>event.phase==='lock');
    assert.deepEqual(locks.map(lock=>lock.id),['motion-'+index,'motion-'+(index+1)]);
    assert.ok(locks.every(lock=>lock.buttons.length===3 && lock.buttons.every(Boolean)));
    const end = events.findIndex(e=>e.phase==='finish' && e.token===out.token);
    const enter = events.findIndex(e=>e.phase==='start' && e.id==='motion-'+(index+1));
    assert.ok(end>=0 && enter>end,'the next card enters after the outgoing animation');
    assert.ok(events[enter].duration>0 && events[enter].duration<out.duration);
    assert.equal(events[enter].decisions,index+1);
    const incoming = events[enter].frames;
    assert.ok(incoming.every(frame=>Math.abs(frame.x)<2),'the next card enters from the center');
    assert.ok(incoming[0].scale<incoming.at(-1).scale && +incoming[0].opacity<+incoming.at(-1).opacity);
    assert.deepEqual((await decisions(page)).sort(),index ? ['save','skip'] : ['save']);
  }

  for (const [id,side] of [['motion-1',-1],['motion-0',1]]) {
    await arm(page);
    await ui(page,'undo').click();
    await card(page,id); await waitForMotion(page);
    direction((await trace(page)).find(e=>e.phase==='start' && e.id===id),side,true);
  }
  assert.deepEqual(await decisions(page),[]);
  for (const interrupt of ['close','escape']) {
    await arm(page,interrupt); await ui(page,'skip').click(); await hiddenPanel(page);
    assert.deepEqual(await decisions(page),[],'closing before commit must discard the pending decision');
    await open(page); await card(page,'motion-0'); await waitForMotion(page);
  }
  await arm(page);
  for (const id of ['motion-0','motion-1','motion-2']) {
    await card(page,id); await ui(page,'skip').click();
  }
  await hiddenPanel(page);
  const last = (await trace(page)).filter(e=>e.id==='motion-2').at(-1);
  assert.equal(last.phase,'finish');
  assert.equal(last.panelOpen,true,'the final card finishes moving before returning to the list');
  await message(page,/今回の新着をすべて確認しました/);
  await arm(page); await ui(page,'undo').click(); await card(page,'motion-2');
  direction((await trace(page)).find(e=>e.phase==='start' && e.id==='motion-2'),-1,true);
  await finish();
}

async function reducedMotion() {
  const {page,finish} = await fixture([0,1].map(i=>listing('reduce-'+i,now-(i+1)*hour)),{reducedMotion:'reduce'});
  await watchMotion(page);
  await open(page); await card(page,'reduce-0');
  const drag = await gesture(page,90,0,{cancel:true});
  assert.equal(drag.x,0); assert.equal(drag.rotation,0);
  await ui(page,'later').click(); await card(page,'reduce-1');
  await ui(page,'undo').click(); await card(page,'reduce-0');
  const transitions = (await trace(page)).filter(event=>event.phase==='start');
  for (const transition of transitions) {
    assert.ok(transition.frames.every(f=>Math.abs(f.x)<2 && Math.abs(f.y)<2 && Math.abs(f.scale-1)<.01),
      'reduced motion should avoid spatial animation');
    assert.ok(transition.duration<=100,'reduced motion should respond immediately');
  }
  assert.deepEqual(await decisions(page),[]);
  await finish();
}

try {
  await rounds();
  await returningVisitor();
  await emptyAndUnavailable();
  await gestures();
  await directionalMotion();
  await reducedMotion();
  console.log(engine + ': optional review, fixed rounds, return, keyboard, buttons, undo, saved changes, expiry, reset, Home Screen history, directional motion, cancellation and reduced motion passed');
} finally {
  await browser.close();
}
