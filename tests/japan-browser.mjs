import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {inferredJapanAudience, isJapanGiveaway} from '../site/conditions.mjs';

const origin = process.argv[2] || 'http://127.0.0.1:8787';
const response = await fetch(origin + '/opportunities.json');
assert.equal(response.status,200);
const {records, generated_at} = await response.json();
const domesticLabel = '日本国内向け（居住条件未確認）';
const eligible = records.filter(isJapanGiveaway);
const eligibleIds = eligible.map(row => row.id).sort();
const inferredIds = new Set(eligible.filter(inferredJapanAudience).map(row=>row.id));
const jaKyosai = records.find(row => row.id === 'ja-kyosai-harvest-2026');
if (jaKyosai) {
  assert.ok(eligibleIds.includes(jaKyosai.id));
  assert.ok(inferredIds.has(jaKyosai.id));
  assert.equal(jaKyosai.eligible_countries, null);
  assert.equal(jaKyosai.eligibility_verified, false);
  assert.match(jaKyosai.domestic_audience_ja.basis, /JA共済連.*日本語/);
}
const browser = await chromium.launch({channel:'chrome'});
try {
  for (const width of [390,1440]) for (const javaScriptEnabled of [false,true]) {
    const ctx = await browser.newContext({javaScriptEnabled, viewport:{width,height:844}, isMobile:width < 500, hasTouch:width < 500});
    await ctx.route('**/*',route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    const open = async path => {
      assert.equal((await page.goto(origin + path)).status(),200,path);
      assert.equal(await page.locator('html').getAttribute('lang'),'ja');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),path);
      assert.equal(await page.locator('h1').count(),1,path);
    };
    for (const path of ['/','/ja/','/ja/sweepstakes/']) {
      await open(path);
      const main = page.locator('main');
      assert.equal(await page.locator('header .language, [name=country]').count(),0,path);
      const hrefs = await page.locator('header a:visible, main a:visible, footer a:visible').evaluateAll(links => links.map(a => a.getAttribute('href')));
      assert.ok(hrefs.includes('/ja/organizers/'));
      for (const unwanted of ['/en/','/ja/us/','/ja/gb/','/ja/jp/','/ja/international/','/ja/opportunities/','/opportunities.json']) {
        assert.ok(!hrefs.includes(unwanted),path + ' → ' + unwanted);
      }
      const listed = await main.locator('[data-record]:visible').evaluateAll(cards => cards.map(card=>card.dataset.record));
      assert.ok(listed.every(id => eligibleIds.includes(id)),path);
      if (path === '/ja/sweepstakes/') {
        assert.deepEqual(listed.sort(),eligibleIds,path);
      } else {
        for (const id of ['closing-giveaways','new-giveaways']) assert.ok(await page.locator('#' + id).isVisible());
        if (eligible.length) assert.ok(listed.length > 0,path);
      }
      const cards = main.locator('[data-record]');
      for (const el of await cards.all()) {
        const text = await el.innerText();
        const expected = inferredIds.has(await el.getAttribute('data-record'));
        assert.equal(text.split(domesticLabel).length - 1,expected ? 1 : 0);
        assert.doesNotMatch(text.replace(domesticLabel,''),/居住国[：:]?日本|景品の配送対象地域|応募可能な国・地域|州・地域の条件|タイムゾーン未確認|登録不要|SNS不要|購入不要|条件未確認/);
      }
      if (javaScriptEnabled && path === '/ja/sweepstakes/' && listed.length) {
        const search = page.locator('#filters input[name=q]');
        const target = jaKyosai || eligible.find(row => inferredIds.has(row.id)) || eligible[0];
        await search.fill(target.title_ja);
        assert.deepEqual(await main.locator('[data-record]:visible').evaluateAll(cards=>cards.map(card=>card.dataset.record)),[target.id]);
        await search.fill('xyzzy-no-such-giveaway');
        assert.equal(await main.locator('[data-record]:visible').count(),0);
        await page.locator('#filters [type=reset]').click();
        await page.waitForFunction(() => !new URL(location.href).searchParams.has('q'));
        assert.equal(await main.locator('[data-record]:visible').count(),eligible.length);
      }
    }
    // Exercise every detail with scripting disabled as well as the normal browser path.
    for (const row of eligible) {
      await open('/ja/opportunities/' + row.id + '/');
      const article = page.locator('main article').first();
      assert.equal(await article.locator('h1').textContent(),row.title_ja);
      assert.equal(await article.locator('.entry-action a').getAttribute('href'),row.official_url);
      assert.ok(await article.locator('time').evaluateAll((times,checked) => times.some(t => t.dateTime === checked),row.last_checked_at));
      if (inferredIds.has(row.id)) {
        assert.equal(row.eligibility_conditions.residence.status,'unconfirmed');
        assert.equal(row.eligibility_verified,false);
        const text = await article.innerText();
        assert.equal(text.split(domesticLabel).length - 1,1);
        assert.ok(text.includes(row.domestic_audience_ja.basis));
      }
      if (row.giveaway_ja) {
        const overview = await article.locator('.detail-overview').innerText();
        assert.ok(overview.includes(row.giveaway_ja.prize));
        if (row.giveaway_ja.winners) assert.ok(overview.includes(row.giveaway_ja.winners));
        assert.deepEqual(await article.locator('.detail-entry-steps li').allTextContents(),row.giveaway_ja.steps);
        const action = await article.locator('.entry-action').boundingBox();
        const notices = article.locator('.entry-rules, .entry-cautions');
        for (const note of [...(row.giveaway_ja.rules || []), ...(row.giveaway_ja.cautions || [])]) {
          const entry = notices.getByText(note,{exact:true});
          assert.ok(await entry.isVisible(),row.id + ' ' + note);
          const box = await entry.boundingBox();
          assert.ok(box.y + box.height <= action.y,'Notice before application: ' + row.id);
        }
      }
      if (row.deadline_date && !row.deadline_at && !row.deadline_local_datetime) {
        const deadline = article.locator('.detail-overview time');
        assert.equal(await deadline.getAttribute('datetime'),row.deadline_date);
        assert.doesNotMatch(await deadline.innerText(),/\d:\d/);
      }
    }
    assert.deepEqual(errors,[]);
    await ctx.close();
    console.log(`JP home, directory and ${eligible.length} details at ${width}px, JavaScript ${javaScriptEnabled}, generated ${generated_at}`);
  }
} finally { await browser.close(); }
