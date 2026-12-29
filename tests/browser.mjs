import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
(async () => {
  const browser = await chromium.launch({channel:'chrome',executablePath:process.env.CHROME_BIN || undefined,headless:true});
  try {
    const base = process.env.TEST_ORIGIN || 'http://127.0.0.1:8787';
    const data = await (await fetch(base + '/opportunities.json')).json();
    const hasFreecash = data.records.some(row => row.id === 'freecash');
    for (const width of [375,390,768,1440]) for (const lang of ['ja','en']) {
      const page = await browser.newPage({viewport:{width,height:850},isMobile:width<400,deviceScaleFactor:1,hasTouch:width<400});
      await page.clock.install({time:new Date(data.generated_at)});
      const errors = [];
      page.on('pageerror',e=>errors.push(e.message));
      const paths = ['', 'opportunities/', 'opportunities/prolific/', 'affiliates/', 'contact/'];
      if (hasFreecash) paths.push('opportunities/freecash/');
      for (const path of paths) {
        const response = await page.goto(`${base}/${lang}/${path}`);
        assert.equal(response.status(),200);
        assert.equal(await page.locator('html').getAttribute('lang'),lang);
        assert.equal(await page.locator('h1').count(),1);
        if (path === 'opportunities/freecash/') {
          const link = page.locator('a[rel="sponsored nofollow noopener noreferrer"]');
          assert.match(await link.getAttribute('href'),/^https:\/\/freecash\.pxf\.io\//);
          assert.equal(await link.isVisible(),true);
        }
        if (path === 'contact/') assert.equal(await page.locator('main a[href="mailto:support@freebietrail.com"]').count(),1);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth), `overflow: ${width} ${lang} ${path}`);
      }
      await page.goto(`${base}/${lang}/opportunities/`);
      const country = page.locator('.search-row [name=country]');
      const keyword = page.locator('.search-row [name=q]');
      await country.waitFor({state:'visible'});
      assert.equal(await page.locator('[name=country]').count(),1);
      assert.equal(await country.inputValue(),'');
      const countryBox = await country.boundingBox();
      const keywordBox = await keyword.boundingBox();
      if (width < 768) assert.ok(countryBox.y >= keywordBox.y + keywordBox.height);
      else assert.ok(countryBox.x >= keywordBox.x + keywordBox.width && Math.abs(countryBox.y - keywordBox.y) < 2);
      const homeTip = page.locator('.home-screen-help');
      assert.equal(await homeTip.getAttribute('open'),null);
      await homeTip.locator('summary').focus();
      await page.keyboard.press('Enter');
      assert.ok(await homeTip.getAttribute('open') !== null);
      assert.ok(await homeTip.locator('p').isVisible());
      await page.keyboard.press('Enter');
      await country.selectOption('JP');
      assert.equal(new URL(page.url()).searchParams.get('country'),'JP');
      await page.reload();
      await page.locator('#filters[aria-busy=false]').waitFor({state:'visible'});
      assert.equal(await country.inputValue(),'JP');
      const shown = await page.locator('[data-record]:visible').evaluateAll(items=>items.map(el=>el.dataset.record));
      assert.ok(shown.includes('prolific'));
      assert.ok(shown.every(id=>{
        const row=data.records.find(x=>x.id===id);
        return row.eligibility_verified && (row.eligible_countries==='worldwide' || row.eligible_countries?.includes('JP'));
      }));
      await page.locator('button[type=reset]').click();
      await page.waitForFunction(() => !new URL(location.href).searchParams.has('country'));
      assert.equal(await country.inputValue(),'');
      assert.equal(new URL(page.url()).searchParams.has('country'),false);
      const email = page.locator('.quick-filters [name=emailOnly]');
      await email.check();
      assert.equal(new URL(page.url()).searchParams.get('emailOnly'),'yes');
      assert.ok(await page.locator('[data-email-hint]').isVisible());
      assert.equal(await page.locator('[data-record]:visible, [data-editorial]:visible').count(),0);
      assert.ok(await page.locator('[data-empty]').isVisible());
      await email.uncheck();
      assert.ok(await page.locator('[data-email-hint]').isHidden());
      const options = page.locator('.filter-options summary');
      if (await options.count()) {
        await options.focus();
        await page.keyboard.press('Enter');
      }
      await page.locator('[name=explicitJapan]').check();
      await page.locator('[name=q]').fill('Prolific');
      assert.deepEqual(await page.locator('[data-record]:visible').evaluateAll(items=>items.map(x=>x.dataset.record)),['prolific']);
      if (await page.locator('.active-filters').count()) {
        assert.equal(await page.locator('.active-filters li').count(),2);
        await page.locator('[name=q]').fill('this cannot match any listing');
        assert.equal(await page.locator('[data-empty]').isVisible(),true);
        await page.locator('button[type=reset]').click();
        await page.waitForFunction(() => document.activeElement.name === 'q');
        assert.equal(await page.locator('.active-filters').isVisible(),false);
        assert.equal(await page.locator('[data-empty]').isVisible(),false);
        await page.locator('[name=q]').fill('Prolific');
      }
      await page.locator('[data-record="prolific"] h3 a').click();
      if (lang === 'ja') {
        assert.equal(await page.locator('header .language').count(),0);
        await page.goto(base + '/ja/sweepstakes/');
        await page.locator('#filters[aria-busy=false]').waitFor();
        assert.equal(await page.locator('[name=country]').count(),0);
        await page.locator('[name=q]').fill('xyzzy-never-matches');
        assert.equal(await page.locator('[data-empty]').isVisible(),true);
        await page.locator('button[type=reset]').click();
        await page.locator('[data-record]:visible').first().waitFor();
      } else {
        await page.locator('header .language').click();
        assert.match(page.url(),lang==='ja'?/\/en\/opportunities\/prolific\/$/:/\/ja\/opportunities\/prolific\/$/);
        await page.goto(`${base}/${lang}/sweepstakes/`);
        const sweepCountry = page.locator('header .header-inner > select[form=filters][name=country]');
        const sweepGuide = page.locator('[data-unfiltered-guide]');
        await page.locator('#filters[aria-busy=false]').waitFor({state:'visible'});
        assert.equal(await page.locator('#filters [name=country]').count(),0);
        assert.equal(await sweepCountry.evaluate(el => el.form?.id),'filters');
        assert.equal(await sweepCountry.isEnabled(),true);
        const residenceText = () => sweepCountry.evaluate(el => el.selectedOptions[0].text);
        assert.equal(await residenceText(),lang === 'ja' ? '居住国' : 'Residence');
        const checkHeader = async viewportWidth => {
          const boxes = await Promise.all(['.header-inner .brand','.header-inner .language','.header-inner .masthead-residence']
            .map(selector => page.locator('header ' + selector).boundingBox()));
          for (const box of boxes) assert.ok(box.x >= 0 && box.x + box.width <= viewportWidth + 1);
          for (const box of boxes) assert.ok(Math.abs(box.y + box.height / 2 - boxes[0].y - boxes[0].height / 2) < 3);
          assert.ok(boxes[1].x + boxes[1].width <= boxes[2].x + 1);
          assert.ok(await sweepCountry.evaluate(el => {
            const css = getComputedStyle(el);
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            context.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
            const room = el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
            return context.measureText(el.selectedOptions[0].text).width <= room;
          }),`${lang} residence label fits ${viewportWidth}px`);
          assert.ok(await page.locator('header .header-inner .brand span')
            .evaluate(el => el.scrollWidth <= el.clientWidth + 1),`${lang} brand fits ${viewportWidth}px`);
        };
        await checkHeader(width);
        if (width === 375) {
          await page.setViewportSize({width:320,height:850});
          await checkHeader(320);
          await page.setViewportSize({width,height:850});
        }
        assert.equal(await sweepGuide.isVisible(),true);
        await sweepCountry.selectOption('JP');
        assert.equal(new URL(page.url()).searchParams.get('country'),'JP');
        assert.equal(await residenceText(),lang === 'ja' ? '日本' : 'Japan');
        assert.equal(await sweepGuide.isVisible(),false);
        assert.ok((await page.locator('[data-record]:visible').evaluateAll(items=>items.map(x=>x.dataset.record))).every(id=>{
          const row=data.records.find(x=>x.id===id);
          return row.eligibility_verified && (row.eligible_countries==='worldwide' || row.eligible_countries?.includes('JP'));
        }));
        await page.reload();
        await page.locator('#filters[aria-busy=false]').waitFor({state:'visible'});
        assert.equal(await sweepCountry.inputValue(),'JP');
        assert.equal(await sweepGuide.isVisible(),false);
        await page.locator('button[type=reset]').click();
        await page.waitForFunction(() => !new URL(location.href).searchParams.has('country'));
        assert.equal(await sweepGuide.isVisible(),true);
        const snsFree = page.locator('[name=noSns]');
        if (await snsFree.count()) {
          const records = data.records.filter(row => row.category === 'sweepstakes' &&
            (!row.deadline || Date.parse(row.deadline) > Date.parse(data.generated_at)) && row.application?.sns_required === false);
          const visibleIds = () => page.locator('[data-record]:visible')
            .evaluateAll(items => items.map(item => item.dataset.record).sort());
          const sweepstakesOptions = page.locator('.filter-options summary');
          if (await sweepstakesOptions.count()) await sweepstakesOptions.click();
          await snsFree.check();
          assert.deepEqual(await visibleIds(),records.map(row => row.id).sort());
          await page.locator('[name=webOnly]').check();
          await page.locator('[name=easyApply]').check();
          assert.deepEqual(await visibleIds(),records.filter(row => row.application.web_only === true &&
            row.application.difficulty === 'easy').map(row => row.id).sort());
        }
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      assert.deepEqual(errors,[]);
      console.log(`${lang} at ${width}px: home, directory, details, affiliates, contact, filter and language switch passed`);
      await page.close();
    }

    const app = await browser.newPage({viewport:{width:320,height:720},isMobile:true,hasTouch:true});
    const toolbar = app.locator('[data-history-controls]');
    const back = toolbar.getByRole('button',{name:'戻る'});
    const forward = toolbar.getByRole('button',{name:'進む'});
    const refresh = app.locator('[data-pull-refresh]');
    const touch = await app.context().newCDPSession(app);
    const sendTouch = (type, x, y) => touch.send('Input.dispatchTouchEvent', {
      type, touchPoints:x === undefined ? [] : [{x,y}]
    });
    const swipe = async (fromX, fromY, toX, toY) => {
      await sendTouch('touchStart',fromX,fromY);
      await sendTouch('touchMove',toX,toY);
      await sendTouch('touchEnd');
    };
    const home = base + '/ja/';
    const recent = home + 'sweepstakes/';
    await app.goto(home);
    assert.equal(await toolbar.isVisible(),false);
    await sendTouch('touchStart',35,115);
    await sendTouch('touchMove',35,225);
    assert.equal(await refresh.isVisible(),false,'the app refresh indicator stays hidden in browser mode');
    await sendTouch('touchCancel');
    await app.addInitScript(() => Object.defineProperty(navigator,'standalone',{value:true}));
    await app.reload();
    await toolbar.waitFor({state:'visible'});
    const bar = await toolbar.boundingBox();
    assert.equal(Math.round(bar.y + bar.height),720,'history toolbar touches the bottom edge');
    assert.equal(await back.isDisabled(),true);
    assert.equal(await forward.isDisabled(),true);
    await app.locator('main a[href="/ja/sweepstakes/"]:visible').first().click();
    await app.waitForURL(recent);
    await Promise.all([app.waitForURL(home),back.click()]);
    await Promise.all([app.waitForURL(recent),forward.click()]);
    await Promise.all([app.waitForURL(home),swipe(35,115,205,115)]);
    await Promise.all([app.waitForURL(recent),swipe(205,115,35,115)]);

    await app.waitForFunction(() => scrollY === 0 && document.documentElement.classList.contains('has-home-screen-gestures'));
    const timeOrigin = await app.evaluate(() => performance.timeOrigin);
    await sendTouch('touchStart',35,115);
    await sendTouch('touchMove',35,150);
    await refresh.filter({hasText:'下に引いて更新'}).waitFor({state:'visible'});
    await sendTouch('touchEnd');
    assert.equal(await refresh.isVisible(),false);
    assert.equal(await app.evaluate(() => performance.timeOrigin),timeOrigin);

    await sendTouch('touchStart',35,115);
    await sendTouch('touchMove',35,225);
    assert.equal(await refresh.textContent(),'指を離して更新');
    await Promise.all([app.waitForEvent('framenavigated'),sendTouch('touchEnd')]);
    await toolbar.waitFor({state:'visible'});
    assert.equal(app.url(),recent);
    assert.equal(await app.evaluate(() => performance.getEntriesByType('navigation')[0].type),'reload');
    assert.equal(await refresh.isVisible(),false);

    const reloadedTimeOrigin = await app.evaluate(() => performance.timeOrigin);
    const scrollStart = await app.evaluate(() => {
      window.scrollTo(0,240);
      return window.scrollY;
    });
    assert.ok(scrollStart > 0);
    await sendTouch('touchStart',35,115);
    await sendTouch('touchMove',35,225);
    assert.equal(await refresh.isVisible(),false,'pulling from a scrolled position remains ordinary scrolling');
    await sendTouch('touchEnd');
    await app.waitForFunction(start => scrollY < start,scrollStart);
    assert.equal(await app.evaluate(() => performance.timeOrigin),reloadedTimeOrigin);
    await app.close();
    console.log('Home Screen navigation: toolbar, swipe history and pull-to-refresh passed');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
