import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {copy} from '../site/locales.mjs';
import {conditionFields} from '../site/conditions.mjs';

const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:8787';
const now = new Date('2026-11-08T12:00:00Z');
const browser = await chromium.launch({channel:'chrome', executablePath:process.env.CHROME_BIN || undefined});
let checks = 0;
try {
  const context = await browser.newContext();
  await context.route(/google-analytics|googletagmanager/, route=>route.abort());
  const data = await (await context.request.get(origin+'/opportunities.json')).json();
  // Keep the tab open across midnight in Japan. No reload or pageshow event.
  const tab = await browser.newPage({timezoneId:'America/Los_Angeles'});
  await tab.clock.install({time:new Date('2026-11-30T14:58:00Z')});
  await tab.clock.pauseAt(new Date('2026-11-30T14:59:59Z'));
  await tab.goto(origin+'/ja/sweepstakes/');
  const rice = tab.locator('[data-record="ja-wakayama-rice-2026-11"]');
  assert.equal(await rice.locator('time[data-deadline-zone="Asia/Tokyo"]').count(),1);
  assert.equal(await rice.locator('[data-remaining-day]').innerText(),'本日締切');
  assert.ok(await rice.isVisible());
  await tab.clock.runFor(1000);
  assert.ok(await rice.isHidden());
  await tab.close();
  checks += 4;
  for(const lang of ['ja','en']) {
    const page = await context.newPage();
    await page.clock.install({time:now});
    for(const id of ['freecash','ja-wakayama-rice-2026-11','stanley-review-november-2026','takaratomy-conan-card-2026','tombow-mono-2026']) {
      await page.clock.setFixedTime(now);
      const response=await page.goto(`${origin}/${lang}/opportunities/${id}/`);
      assert.equal(response.status(),200);
      assert.equal(await page.locator('[data-stale]').isVisible(),false);
      assert.equal(await page.locator('[data-ended]').isVisible(),false);
      assert.equal(await page.locator('[data-stale]').textContent(),'');
      assert.equal(await page.locator('[data-ended]').textContent(),'');
      assert.equal(await page.locator('.entry-action').isVisible(),true);
      assert.ok(!await page.locator('body').innerText().then(text=>text.includes(copy[lang].expired)));
      const raw=await response.text();
      assert.ok(!raw.includes(copy[lang].stale));
      assert.ok(!raw.includes(copy[lang].expired));
      checks++;
      if(id==='ja-wakayama-rice-2026-11') {
        for(const [time,ended] of [['2026-11-30T14:59:59.999Z',false],['2026-11-30T15:00:00Z',true],['2026-11-30T14:59:58Z',false]]) {
          await page.clock.setFixedTime(new Date(time));
          await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
          assert.equal(await page.locator('[data-ended]').isVisible(),ended);
          assert.equal(await page.locator('.entry-action').isVisible(),!ended);
          checks++;
        }
      }
      if(id==='freecash') {
        await page.clock.setFixedTime(new Date('2026-12-08T12:00:00Z'));
        await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
        assert.equal(await page.locator('[data-stale]').isVisible(),true);
        assert.equal(await page.locator('[data-ended]').isVisible(),false);
        checks++;
        await page.evaluate(async () => {
          const {updateDates}=await import('/assets/status.mjs');
          document.querySelector('[data-stale]').dataset.lastChecked='not-a-date';
          updateDates(document,Date.now(),document.documentElement.lang);
        });
        assert.equal(await page.locator('[data-stale]').isVisible(),false);
        checks++;
      }
    }
    await page.clock.setFixedTime(now);
    await page.goto(`${origin}/${lang}/`);
    const featured = page.locator(lang === 'ja' ? '[aria-labelledby="closing-giveaways"]' : '.featured');
    const home = featured.locator('[data-expiry-list]');
    const homeCards = home.locator('[data-record]');
    const homeEmpty = featured.locator('[data-expiry-empty]');
    assert.ok(await homeCards.count() > 3, 'Fixture needs a fourth giveaway');
    assert.equal(await home.locator('[data-record]:visible').count(),3);
    assert.equal(await homeEmpty.isVisible(),false);
    const firstEnd = await homeCards.first().getAttribute('data-expiring');
    await page.clock.setFixedTime(new Date(Date.parse(firstEnd)+1000));
    await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
    assert.equal(await homeCards.first().isVisible(),false);
    assert.equal(await homeCards.nth(3).isVisible(),true);
    await page.clock.setFixedTime(new Date('2028-01-01T00:00:00Z'));
    await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
    assert.equal(await home.isVisible(),false);
    assert.equal(await homeEmpty.isVisible(),true);
    assert.ok((await homeEmpty.innerText()).trim().length > 0);
    assert.ok(await featured.locator(`a[href="/${lang}/sweepstakes/"]`).first().isVisible());
    checks += 8;

    await page.clock.setFixedTime(now);
    await page.goto(`${origin}/${lang}/opportunities/calbee-jagabee-2026/`);
    assert.equal(await page.locator('#entry-steps').innerText(),lang === 'ja' ? '応募方法' : copy.en.drawEntrySteps);
    const related = page.locator('[aria-labelledby="related-listings"]');
    assert.equal(await related.isVisible(),true);
    await page.clock.setFixedTime(new Date('2026-12-01T05:00:00Z'));
    await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
    assert.equal(await related.isVisible(),false);
    checks++;

    await page.clock.setFixedTime(now);
    await page.goto(`${origin}/${lang}/sweepstakes/`);
    if (lang === 'ja') {
      const listing = page.locator('[data-record]:visible');
      assert.ok(await listing.count() > 0);
      await page.clock.setFixedTime(new Date('2028-01-01T00:00:00Z'));
      await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
      assert.equal(await listing.count(),0);
      checks++;
    } else {
      const guide = page.locator('#no-sns-giveaways');
      assert.equal(await guide.locator('li:visible').count(),4);
      const japanGuide = guide.locator('[aria-labelledby="japan-giveaways"]');
      const otherGuide = guide.locator('[aria-labelledby="other-giveaways"]');
      assert.equal(await japanGuide.locator('li:visible').count(),1);
      assert.equal(await otherGuide.locator('li:visible').count(),3);
      await page.clock.setFixedTime(new Date('2026-11-15T15:00:00Z'));
      await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
      assert.equal(await guide.locator('li:visible').count(),3);
      // Verification may become stale before the giveaway deadline on a cached page.
      await japanGuide.locator('li').evaluate(el => el.dataset.expireWhenStale = '2026-10-16T15:00:00Z');
      await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
      assert.equal(await japanGuide.locator('li:visible').count(),0);
      assert.equal(await japanGuide.locator('[data-expiry-empty]').isVisible(),true);
      await page.clock.setFixedTime(new Date('2026-12-01T05:00:00Z'));
      await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
      assert.equal(await guide.locator('ul:visible').count(),0);
      assert.equal(await guide.locator('[data-expiry-empty]:visible').count(),2);
      checks += 7;
    }

    await page.clock.setFixedTime(now);
    await page.goto(`${origin}/${lang}/opportunities/`);
    await page.waitForFunction(()=>document.querySelector('#filters').hidden===false);
    const listFacts = {};
    for (const directory of ['opportunities','affiliates']) {
      await page.goto(`${origin}/${lang}/${directory}/`);
      Object.assign(listFacts,await page.locator('[data-record]').evaluateAll(cards=>Object.fromEntries(cards.map(card=>[
        card.dataset.record,Array.from(card.querySelectorAll('dl.facts > div')).map(div=>[div.querySelector('dt').textContent,div.querySelector('dd').textContent])
      ]))));
    }
    // Cards and details agree on the geography displayed and omit missing fields.
    for (const row of data.records.filter(row=>row.id!=='freecash' && row.listing_type!=='editorial')) {
      await page.goto(`${origin}/${lang}/opportunities/${row.id}/`);
      const facts=await page.locator('.detail .facts > div').evaluateAll(divs=>Object.fromEntries(divs.map(div=>[div.querySelector('dt').textContent,div.querySelector('dd').textContent])));
      const hasReviewedFacts = await page.locator('.detail .country-facts').count() > 0;
      const draw = row.category === 'sweepstakes';
      const cardFacts = new Map(listFacts[row.id]);
      for(const [key,known] of [[copy[lang].residency,row.eligibility_verified],
        draw ? [copy[lang].shipping,row.shipping_countries?.length] : [copy[lang].serviceCountries,row.service_countries?.length]]) {
        const context = `${lang} ${row.id} ${key}`;
        if (lang === 'ja' && draw && row.eligibility_verified && (row.eligible_countries === 'worldwide' || row.eligible_countries?.includes('JP'))) {
          assert.equal(cardFacts.has(key),false,context);
          assert.ok(!(key in facts),context);
          continue;
        }
        assert.equal(cardFacts.has(key),Boolean(known),context);
        const detailed = hasReviewedFacts &&
          (key === copy[lang].residency || key === copy[lang].shipping);
        if (detailed) {
          for (const [label,value] of conditionFields(row.eligibility_conditions,lang)) {
            assert.equal(facts[label],value,context);
          }
        } else assert.equal(facts[key],cardFacts.get(key),context);
      }
      assert.equal(await page.locator('.sources time').getAttribute('datetime'),row.last_checked_at);
      checks++;
    }
    // A cached card must remain hidden if a newer dataset has withdrawn its approval.
    await page.route('**/opportunities.json', route => route.fulfill({
      json:{...data, records:data.records.filter(row=>row.id!=='freecash')},
    }));
    await page.goto(`${origin}/${lang}/opportunities/`);
    await page.waitForFunction(()=>document.querySelector('#filters').hidden===false);
    const withdrawn = page.locator('[data-record="freecash"]');
    assert.equal(await withdrawn.count(),1);
    assert.equal(await withdrawn.isVisible(),false);
    await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
    assert.equal(await withdrawn.isVisible(),false);
    checks++;
    await page.close();
  }
  console.log(`Date, cached-page and geographic consistency checks: ${checks} passed, 0 failed`);
} finally {await browser.close();}
