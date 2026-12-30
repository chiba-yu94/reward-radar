// Run against a local production-style build. Never follow outbound links.
import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {key,entry,encode} from '../site/tracker-data.mjs';

const origin = new URL(process.argv[2] || 'http://127.0.0.1:8787');
assert.ok(['127.0.0.1','localhost'].includes(origin.hostname));
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {channel:'chrome'});
try {
  for (const width of [375,1280]) {
    const context = await browser.newContext({viewport:{width,height:width === 375 ? 812 : 940},
      isMobile:width === 375,hasTouch:width === 375,locale:'ja-JP',timezoneId:'America/Los_Angeles'});
    const external = [],errors = [];
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin.origin) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.clock.setFixedTime(new Date('2026-12-30T03:00:00Z'));
    await page.goto(origin + 'ja/');
    await page.locator('main a[href="/ja/sweepstakes-tracker/"]').first().click();
    await page.waitForSelector('#add-entry:enabled');
    const screenshot = async name => {
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
      if (process.env.TRACKER_SHOTS) {
        await mkdir(process.env.TRACKER_SHOTS,{recursive:true});
        await page.screenshot({path:`${process.env.TRACKER_SHOTS}/${width}-${name}.png`,fullPage:name !== 'editor'});
      }
    };
    const invite = page.getByRole('complementary',{name:'運営者のX'});
    const dismiss = invite.getByRole('button',{name:'このまま使う'});
    assert.ok(await invite.getByRole('link',{name:'運営者のXをフォローする'}).isVisible());
    assert.ok(await dismiss.isVisible());
    await screenshot('invite');
    assert.deepEqual(external,[]);
    await page.click('#add-entry');
    await page.keyboard.press('Escape');
    assert.ok(await dismiss.isVisible());
    if (width === 375) await dismiss.tap();
    else {
      await dismiss.focus();
      await page.keyboard.press('Enter');
    }
    assert.ok(await dismiss.isHidden());
    assert.ok(await page.locator('.tracker-storage:focus').count());
    await screenshot('empty');
    assert.equal(await page.locator('script[src*="analytics"]').count(),0);
    assert.equal(await page.locator('.tracker-follow a').getAttribute('href'),'https://x.com/intent/follow?screen_name=BehindSpecs');
    await page.evaluate(()=>localStorage.setItem('reward-radar-analytics-v1','accept'));
    await page.reload();
    assert.equal(await page.locator('script[src*="analytics"]').count(),0);
    await page.waitForLoadState('networkidle');
    assert.ok(await dismiss.isHidden());
    assert.ok(await invite.getByRole('link',{name:'フォローする'}).isVisible());
    const requests = [];
    page.on('request',r=>requests.push(r.url()));
    await page.click('#add-entry');
    await page.fill('[name=title]','名前のみ');
    await page.click('#entry-dialog [type=submit]');
    await page.locator('.tracker-row button').first().click();
    page.once('dialog',d=>d.accept());
    await page.click('#remove-entry');
    await page.click('#add-entry');
    await page.fill('[name=title]','冬の焼き菓子プレゼント');
    await page.fill('[name=deadline]','2026-12-31');
    await page.selectOption('[name=frequency]','毎日');
    await page.locator('form summary').first().click();
    await page.fill('[name=prize]','クッキー詰め合わせ');
    await page.selectOption('[name=method]','Web');
    await page.fill('[name=url]','javascript:alert(1)');
    await page.click('#entry-dialog [type=submit]');
    assert.match(await page.innerText('#entry-error'),/https/);
    await page.fill('[name=url]','https://example.org/winter');
    await page.locator('#entry-error').waitFor({state:'hidden'});
    await screenshot('editor');
    await page.click('#entry-dialog [type=submit]');
    const row = page.locator('.tracker-row').first();
    assert.match(await row.innerText(),/あと1日/);
    await row.locator('.tracker-mark').click();
    assert.match(await row.innerText(),/応募済み/);
    await row.getByText('編集').click();
    await page.locator('form summary').last().click();
    assert.equal(await page.inputValue('[name=last]'),'2026-12-30');
    await page.fill('[name=memo]','<img src=x onerror=alert(1)>');
    await page.click('#entry-dialog [type=submit]');
    assert.equal(await row.locator('img').count(),0);
    const base = {frequency:'1回のみ',status:'未応募',result:'未発表'};
    const extras = [
      {id:'tea',title:'お茶の飲み比べセット',method:'LINE',frequency:'毎週',deadline:'2027-01-04'},
      {id:'fruit',title:'旬の果物が当たるクイズ',method:'Web',deadline:'2027-01-12'},
      {id:'book',title:'読書キャンペーン',method:'はがき',status:'応募済み',result:'当選',amount:'2000',last:'2026-12-10',deadline:'2026-12-20',received:'未受取'},
    ].map(r=>entry({...base,...r}));
    const raw = () => page.evaluate(k=>localStorage.getItem(k),key);
    const original = await raw();
    const loadFile = text => page.setInputFiles('#backup-file',{name:'data.json',mimeType:'application/json',buffer:Buffer.from(text)});
    await page.click('#backup summary');
    await loadFile('{"version":1,"entries":[{"url":"javascript:alert(1)"}]}');
    await page.waitForSelector('#backup-status:not(:empty)');
    assert.equal(await raw(),original);
    page.once('dialog',d=>d.accept());
    await loadFile(encode([...JSON.parse(original).entries,...extras]));
    await page.waitForSelector('.tracker-row:nth-child(4)');
    for (const type of ['json','csv']) {
      const download = page.waitForEvent('download');
      await page.click('#'+type+'-export');
      const data = await readFile(await (await download).path(),'utf8');
      if (type === 'json') assert.equal(data,await raw());
      else assert.ok(data.startsWith('\uFEFF"懸賞名"'));
    }
    assert.deepEqual(requests,[]);
    assert.deepEqual(external,[]);
    await page.reload();
    await page.selectOption('#tracker-order','締切が遠い順');
    assert.match(await row.innerText(),/旬の果物/);
    await page.selectOption('#tracker-order','締切が近い順');
    await page.evaluate(()=>window.scrollTo(0,0));
    assert.match(await row.innerText(),/冬の焼き菓子/);
    await screenshot('list');
    await page.selectOption('#tracker-filter','今日の未応募');
    assert.equal(await page.locator('.tracker-row').count(),2);
    await row.getByText('編集').click();
    page.once('dialog',d=>d.accept());
    await page.click('#remove-entry');
    assert.equal(await page.locator('.tracker-row').count(),1);
    assert.deepEqual(errors,[]);
    await page.evaluate(k=>localStorage.setItem(k,'broken'),key);
    await page.reload();
    await page.waitForSelector('#tracker-error');
    assert.equal(await raw(),'broken');
    assert.ok(await page.isDisabled('#add-entry'));
    await page.evaluate(k=>localStorage.removeItem(k),key);
    await page.evaluate(()=>localStorage.removeItem('reward-radar-analytics-v1'));
    await page.goto(origin+'ja/sweepstakes/');
    await page.locator('main .giveaway-card:visible h3 a').first().click();
    await page.click('[data-tracker-add]');
    await page.click('[data-tracker-add]');
    const saved = JSON.parse(await raw()).entries;
    assert.equal(saved.length,1);
    const campaign = new URL(page.url()).pathname.split('/')[3];
    const catalog = await (await context.request.get(origin + 'opportunities.json')).json();
    const record = catalog.records.find(r => r.id === campaign);
    assert.equal(saved[0].source, campaign + ':' + record.round_id);
    await page.getByText('管理ツールを開く').click();
    await page.waitForSelector('.tracker-row');
    assert.deepEqual(errors,[]);
    // First view is remembered even without dismissal.
    await page.evaluate(()=>localStorage.removeItem('reward-radar-tracker-follow-seen'));
    await page.reload();
    assert.ok(await dismiss.isVisible());
    await page.reload();
    assert.ok(await dismiss.isHidden());
    await page.evaluate(()=>localStorage.removeItem('reward-radar-tracker-follow-seen'));
    const beforeFailure = await raw();
    await page.addInitScript(()=>{
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function(k,v) {
        if (k === 'reward-radar-tracker-follow-seen') throw new DOMException('blocked');
        return write.call(this,k,v);
      };
    });
    await page.reload();
    assert.ok(await dismiss.isHidden());
    assert.ok(await page.isEnabled('#add-entry'));
    assert.equal(await raw(),beforeFailure);
    assert.deepEqual(errors,[]);
    assert.deepEqual(external,[]);
    await context.close();
    console.log(width,'tracker flow passed');
  }
} finally { await browser.close(); }
