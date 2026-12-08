import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {matchesResidence, conditionFields} from '../site/conditions.mjs';
import {deadlineLabel} from '../site/deadlines.mjs';

const origin = process.argv[2] || 'http://127.0.0.1:8787';
const canon = 'https://freebietrail.com';
const browser = await chromium.launch({channel:'chrome'});
try {
  for (const width of [390,1440]) for (const javaScriptEnabled of [false,true]) {
    const ctx = await browser.newContext({viewport:{width,height:850},javaScriptEnabled});
    // Inspect only this site's pages; visiting an official entry page is unnecessary.
    await ctx.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await ctx.newPage();
    const response = await ctx.request.get(origin + '/opportunities.json');
    assert.equal(response.status(),200);
    const {records,schema_version,generated_at} = await response.json();
    assert.equal(schema_version,'2.0');
    assert.ok(Number.isFinite(Date.parse(generated_at)));
    for (const lang of ['ja','en']) {
      const home = await ctx.request.get(origin + '/' + lang + '/');
      assert.ok((await home.text()).includes('href="/' + lang + '/organizers/"'));
      for (const code of ['JP','US','GB']) {
        const path = '/' + lang + '/' + code.toLowerCase() + '/';
        assert.equal((await page.goto(origin + path)).status(),200);
        assert.equal(page.url(),origin + path);
        assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'),canon + path);
        assert.equal(await page.locator('link[hreflang="en"]').getAttribute('href'),canon + '/en/' + code.toLowerCase() + '/');
        assert.equal(await page.locator('link[hreflang="ja"]').getAttribute('href'),canon + '/ja/' + code.toLowerCase() + '/');
        assert.equal(await page.locator('[data-residence-choice][aria-current=page]').first().getAttribute('data-residence-choice'),code);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const actual = await page.locator('[data-country-record]').evaluateAll(cards => cards.map(el => ({
          id:el.dataset.countryRecord, round:el.dataset.roundId, official:el.dataset.officialUrl,
          links:[...el.querySelectorAll('a')].map(a=>a.getAttribute('href')),
          facts:[...el.querySelectorAll('.country-facts dt')].map(dt=>[dt.textContent,dt.nextElementSibling.textContent]),
          deadline:el.querySelector('[data-country-deadline]')?.textContent,
        })));
        const expected = records.filter(row => row.locales.includes(lang) && matchesResidence(row.eligibility_conditions,code));
        assert.deepEqual(actual.map(a=>a.id).sort(),expected.map(r=>r.id).sort(),path);
        assert.equal(await page.locator('[data-country-empty]').isVisible(),!actual.length);
        for (const item of actual) {
          const record = expected.find(r => r.id === item.id);
          assert.equal(item.round,record.round_id);
          assert.equal(item.official,record.official_url);
          assert.ok(item.links.includes(record.official_url));
          const detailPath = '/' + lang + '/opportunities/' + record.id + '/';
          assert.ok(item.links.includes(detailPath));
          assert.deepEqual(item.facts,conditionFields(record.eligibility_conditions,lang));
          const deadline = deadlineLabel(record,lang,Date.now());
          if (deadline) assert.equal(item.deadline,deadline);
          if (width === 390 && !javaScriptEnabled) {
            const detail = await ctx.request.get(origin + detailPath);
            assert.equal(detail.status(),200,detailPath);
            const html = await detail.text();
            if (lang === 'ja' && record.category === 'sweepstakes' && matchesResidence(record.eligibility_conditions,'JP')) {
              assert.ok(html.includes('class="article detail giveaway-detail"'),detailPath);
              assert.ok(!html.includes('class="facts country-facts"'),detailPath);
              continue;
            }
            const values = await page.evaluate(html => {
              const doc = new DOMParser().parseFromString(html,'text/html');
              return [...doc.querySelectorAll('.country-facts dt')].map(dt=>[dt.textContent,dt.nextElementSibling.textContent]);
            }, html);
            assert.deepEqual(values,item.facts,detailPath);
          }
        }
      }
      assert.equal((await page.goto(origin + '/' + lang + '/organizers/')).status(),200);
      assert.equal(await page.locator('main a[href^="mailto:"]').count(),2);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (Date.parse(generated_at)>Date.parse('2026-12-06T14:59:00Z')) {
        for (const dest of ['ja','en']) assert.equal(await page.locator('main a[href="/'+dest+'/opportunities/twinkii-high-score-contest-3/"]').count(),1);
      }
    }
    console.log('8 routes passed at width',width,'with JavaScript',javaScriptEnabled);
    await ctx.close();
  }
} finally {await browser.close();}
