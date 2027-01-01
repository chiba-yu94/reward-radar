import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {copy, email, verifyLocales} from '../site/locales.mjs';
import {eligible, matches, ordered, date, money, stale, expired, allowedFilters, verifiedJapanGiveaway, confirmedEmailOnly, expiration} from '../site/domain.mjs';

const origin = 'https://freebietrail.com';
const build = () => execFileSync(process.execPath,['tests/build-fixture.mjs']);
build();
const read = path => readFileSync('dist/' + path,'utf8');
const rows = JSON.parse(read('opportunities.json')).records;
const jp = rows.find(row => row.id === 'macromill');
const draw = {...jp, eligible_countries:null, eligibility_verified:false, deadline:null};
const now = Date.parse('2026-11-06T00:00:00Z');

test('root and localized pages share the pixel mark and home screen icon', () => {
  for (const path of ['index.html','ja/index.html','en/index.html','ja/sweepstakes/index.html','en/sweepstakes/index.html']) {
    const page = read(path);
    assert.match(page, /<link rel="icon" href="\/favicon-5cf2e8207d44\.ico">/);
    assert.match(page, /<link rel="icon" type="image\/svg\+xml" href="\/assets\/mark-5cf2e8207d44\.svg">/);
    assert.match(page, /<link rel="apple-touch-icon" sizes="180x180" href="\/apple-touch-icon-5cf2e8207d44\.png">/);
    assert.equal((page.match(/<img src="\/assets\/mark-5cf2e8207d44\.svg" alt="" width="32" height="32">/g) || []).length, 2);
  }
  for (const path of ['favicon.ico','assets/mark.svg','apple-touch-icon.png']) {
    const versioned = path.replace(/\.([^.]+)$/,'-5cf2e8207d44.$1');
    assert.deepEqual(readFileSync('dist/' + versioned), readFileSync('dist/' + path));
  }
  const svg = read('assets/mark.svg');
  assert.match(svg, /viewBox="0 0 48 48" shape-rendering="crispEdges"/);
  const touch = readFileSync('dist/apple-touch-icon.png');
  assert.equal(touch.readUInt32BE(0),0x89504e47);
  assert.equal(touch.readUInt32BE(16),180);
  assert.equal(touch.readUInt32BE(20),180);
  const ico = readFileSync('dist/favicon.ico');
  assert.equal(ico.readUInt16LE(2),1);
  assert.equal(ico.readUInt16LE(4),3);
  assert.deepEqual([ico[6],ico[22],ico[38]].sort((a,b)=>a-b),[16,32,48]);
});

test('locale structure, missing translation and actual HTML', () => {
  verifyLocales();
  assert.match(read('ja/index.html'), /<span>懸賞さんぽ<\/span>/);
  assert.match(read('en/index.html'), /<span>Freebie Trail<\/span>/);
  assert.equal(read('index.html'),read('ja/index.html'));
  assert.throws(() => verifyLocales(copy.ja,{...copy.en,search:''}), /localization/);
  assert.match(read('ja/index.html'), /html lang="ja".*無料で応募/s);
  assert.match(read('en/index.html'), /html lang="en".*Find free giveaways/s);
  assert.match(read('ja/opportunities/index.html'), /検索・絞り込み/);
  assert.match(read('en/opportunities/index.html'), /Search and filters/);
  for (const lang of ['ja','en']) {
    for (const page of ['contact','privacy','disclosure']) {
      assert.ok(read(`${lang}/${page}/index.html`).includes('mailto:' + email));
    }
  }
});

test('new listings live on their own page in first-seen order', () => {
  for (const lang of ['ja','en']) {
    const home = read(lang + '/index.html');
    assert.ok(home.includes(lang === 'ja' ? 'id="new-giveaways"' : 'href="/en/recent/"'));
    assert.doesNotMatch(home,/class="recent-list"/);
    const page = read(lang + '/recent/index.html');
    assert.ok(page.includes(`href="/${lang}/feed.xml"`));
    const days = lang === 'ja'
      ? [...page.matchAll(/<p class="added-date"><time datetime="([^"]+)"/g)].map(([,date]) => date)
      : [...page.match(/<ul class="recent-list"[^>]*>([\s\S]*?)<\/ul>/)[1].matchAll(/<time datetime="([^"]+)"/g)].map(([,date]) => date);
    assert.ok(days.length > 0);
    assert.deepEqual(days,[...days].sort().reverse());
  }
});

test('featured giveaways start at 72 hours and fill remaining slots with ongoing giveaways', () => {
  const dataset = JSON.parse(readFileSync('var/published.json','utf8'));
  const giveaway = dataset.records.find(row => row.category === 'sweepstakes');
  const sample = (id, deadline, availability = 'unknown') => ({...giveaway,id,deadline,availability,deadline_date_only:false});
  dataset.records = [
    sample('featured-later','2026-11-12T12:00:00Z'),
    sample('featured-sooner','2026-11-11T11:59:59Z'),
    sample('featured-ongoing',null,'ongoing'),
    sample('featured-boundary','2026-11-11T12:00:00Z'),
    sample('featured-unknown',null,'unknown'),
  ];
  try {
    writeFileSync('var/published.json',JSON.stringify(dataset));
    execFileSync(process.execPath,['site/build.mjs'],{env:{...process.env,QA_LEGACY_AFFILIATE_FIXTURES:'1',SITE_ORIGIN:origin,QA_NOW:'2026-11-08T12:00:00Z'}});
    for (const lang of ['en']) {
      const featured = read(`${lang}/index.html`).match(/<section class="section featured">.*?<\/section>/s)[0];
      const ids = [...featured.matchAll(/data-record="([^"]+)"/g)].map(([,id]) => id);
      assert.deepEqual(ids,['featured-boundary','featured-later','featured-ongoing']);
      assert.match(featured,/<p class="notice" data-expiry-empty hidden>/);
    }
  } finally {
    build();
  }
});

test('directory footers preserve the email draft and organizer pages separate both inquiries', () => {
  const expected = {
    ja:{
      link:'主催者の方へ：掲載を相談する',
      note:'掲載可否の確認は無料です。掲載を保証するものではありません。',
      subject:'案件の掲載相談',
      fields:['企画名','公式URL','応募条件','応募対象の国・地域','居住条件','締切日時とタイムゾーン','賞品','賞品の受け渡し方法'],
    },
    en:{
      link:'Organizers: Ask about a listing',
      note:'We review submissions for free. Listing is not guaranteed.',
      subject:'Opportunity listing inquiry',
      fields:['Campaign name','Official URL','Entry requirements','Eligible countries or regions','Residency requirements','Deadline date, time and time zone','Prizes','How you deliver the prizes'],
    },
  };
  const files = readdirSync('dist',{recursive:true}).filter(file => file.endsWith('.html'));
  const withDraft = files.filter(file => read(file).includes('mailto:' + email + '?'));
  assert.deepEqual(withDraft.sort(),['en/opportunities/index.html','en/organizers/index.html','ja/opportunities/index.html','ja/organizers/index.html']);
  for (const [lang, text] of Object.entries(expected)) {
    const html = read(lang + '/opportunities/index.html');
    const footer = html.match(/<footer>[\s\S]*?<\/footer>/)[0];
    const drafts = [...footer.matchAll(/<a href="(mailto:[^"]+\?[^"]+)">([^<]+)<\/a>/g)];
    assert.equal(drafts.length,1);
    const organizers = read(lang + '/organizers/index.html');
    const subjects = [...organizers.matchAll(/href="mailto:[^"]+\?subject=([^"]+)"/g)].map(match => decodeURIComponent(match[1]));
    assert.deepEqual(subjects,[text.subject,lang === 'ja' ? 'スポンサー相談' : 'Sponsorship inquiries']);
    assert.ok(html.includes(`href="/${lang}/organizers/"`));
    assert.ok(read(lang + '/index.html').includes(`href="/${lang}/organizers/"`));
    const [, href, label] = drafts[0];
    const draft = new URL(href.replaceAll('&amp;','&'));
    assert.equal(label,text.link);
    assert.ok(footer.includes(text.note));
    assert.equal(draft.protocol,'mailto:');
    assert.equal(draft.pathname,'support@freebietrail.com');
    assert.deepEqual([...draft.searchParams.keys()],['subject','body']);
    assert.equal(draft.searchParams.get('subject'),text.subject);
    assert.deepEqual(draft.searchParams.get('body').split('\r\n'),text.fields.map(field => field + ': '));
  }
});

test('canonical, hreflang, language switching and internal links', () => {
  const files = readdirSync('dist',{recursive:true}).filter(file => file.endsWith('index.html'));
  for (const file of files) {
    const html = read(file);
    const path = '/' + file.replace('index.html','');
    assert.ok(html.includes(`rel="canonical" href="${origin}${path === '/' ? '/ja/' : path}"`));
    if (/^(ja|en)\//.test(file)) {
      const alternate = file.startsWith('ja') ? 'en' : 'ja';
      const counterpart = '/' + alternate + path.slice(3);
      if (file === 'ja/sweepstakes-tracker/index.html') {
        assert.doesNotMatch(html,/hreflang="en"/);
        assert.match(html,/class="language"[^>]*href="\/en\/"/);
      } else assert.ok(html.includes(`hreflang="${alternate}" href="${origin}${counterpart}"`));
      if (file.startsWith('ja/')) assert.doesNotMatch(html.match(/<header class="masthead">.*?<\/header>/s)[0],/class="language"/);
      else assert.equal((html.match(new RegExp(`class="language"[^>]*href="${counterpart}"`,"g")) || []).length,2);
    }
    for (const [,href] of html.matchAll(/href="(\/[^"]*)"/g)) {
      const path = new URL(href,origin).pathname;
      assert.ok(existsSync('dist' + path + (path.endsWith('/') ? 'index.html' : '')),href);
    }
  }
  assert.match(read('sitemap.xml'), /xhtml:link rel="alternate" hreflang="ja"/);
  assert.ok(!read('sitemap.xml').includes('rakuten-app-draw'));
});

test('the four consumer guides publish bilingual articles, local hero images and sitemap entries', () => {
  const {guides} = JSON.parse(readFileSync('data/editorial.json','utf8'));
  const ids = ['how-to-read-giveaway-terms','invalid-entry-patterns','social-giveaway-checklist','survey-task-rewards-guide'];
  const sitemap = read('sitemap.xml');
  for (const lang of ['ja','en']) {
    const index = read(`${lang}/guides/index.html`);
    assert.doesNotMatch(index,/before-entering-a-creative-contest|guide-hero/);
    for (const id of ids) {
      const guide = guides.find(entry => entry.id === id);
      const path = `/${lang}/guides/${id}/`;
      const html = read(path.slice(1) + 'index.html');
      const image = guide.image;
      const src = `/assets/guides/${image.file}`;
      assert.ok(index.includes(`href="${path}"`),path);
      assert.ok(sitemap.includes(`<loc>${origin}${path}</loc>`),path);
      assert.equal((html.match(/class="guide-hero"/g) || []).length,1,path);
      assert.ok(html.includes(`</p>\n<img class="guide-hero" src="${src}" alt="${image.alt[lang]}" width="${image.width}" height="${image.height}">\n<section>`),path);
      assert.ok(html.includes(`href="${guide.source_url}"`),path);
      assert.ok(html.includes(`datetime="${guide.last_checked_at}"`),path);
      assert.deepEqual(readFileSync('dist' + src),readFileSync('site/guide-images/' + image.file));
    }
  }
  assert.doesNotMatch(sitemap,/before-entering-a-creative-contest/);
});

test('listing controls expose residence outside of advanced options and a collapsed Safari tip', () => {
  for (const lang of ['ja','en']) for (const path of ['opportunities','sweepstakes','rewards']) {
    const page = read(`${lang}/${path}/index.html`);
    if (lang === 'ja' && path === 'sweepstakes') {
      assert.doesNotMatch(page, /<select[^>]*name="country"/);
      assert.match(page, /id="listing-results"/);
      continue;
    }
    assert.equal((page.match(/<select[^>]*name="country"/g) || []).length, 1);
    const search = page.match(/<div class="search-row[^"]*">([\s\S]*?)<\/div>/)[1];
    assert.deepEqual(Array.from(search.matchAll(/name="([^"]+)"/g),m=>m[1]),
      path === 'sweepstakes' ? ['q','sort'] : ['q','country','sort']);
    if (path !== 'sweepstakes') {
      assert.match(search, /<select name="country"><option value="">/);
      assert.doesNotMatch(page, /<select class="masthead-residence"/);
    }
    if (path === 'sweepstakes') {
      const masthead = page.match(/<header class="masthead">([\s\S]*?)<\/header>/)[1];
      const country = masthead.match(/<select class="masthead-residence" name="country" form="filters" aria-label="([^"]+)" disabled>([\s\S]*?)<\/select>/);
      assert.equal(country[1],copy[lang].sweepstakesGuide.residence);
      assert.ok(country[2].startsWith(`<option value="">${lang === 'ja' ? '居住国' : 'Residence'}</option>`));
      assert.match(masthead, /class="language"[^>]*>[^<]+<\/a><select class="masthead-residence"/);
      assert.doesNotMatch(search,/name="country"/);
      const verified = new Set(rows.filter(row=>row.category === 'sweepstakes' && row.eligibility_verified &&
        Array.isArray(row.eligible_countries)).flatMap(row=>row.eligible_countries));
      assert.deepEqual(new Set(Array.from(country[2].matchAll(/<option value="([^"]+)">/g),m=>m[1])),verified);
      assert.ok(page.includes(`<a class="text-link" href="/${lang}/opportunities/">${copy[lang].sweepstakesGuide.allListings}</a>`));
      assert.ok(page.indexOf('id="listing-results"') < page.indexOf('id="no-sns-giveaways"'));
      assert.match(page, /id="no-sns-giveaways"[^>]*data-unfiltered-guide/);
      assert.match(page, /<h2 id="no-sns-heading">[^<]+<\/h2><p>[^<]+<\/p><p class="small">[^<]+<\/p><\/div>/);
    }
    assert.doesNotMatch(page.match(/<details class="filter-options">[\s\S]*?<\/details>/)[0], /name="country"/);
    const tipContainer = lang === 'ja' ? page.match(/<footer>.*?<\/footer>/s)[0] : page;
    assert.match(tipContainer, /<details class="home-screen-help"><summary>[^<]+<\/summary><p>(?:In Safari|Safari)/);
  }
});

test('country filtering keeps unknown out and explicitly accepts Japan', () => {
  assert.equal(eligible(jp,'JP'),true);
  assert.equal(eligible(jp,'US'),false);
  assert.equal(eligible(draw,'JP'),false);
  assert.equal(matches(draw,{country:'unknown'},'en',now),true);
  assert.equal(matches(draw,{explicitJapan:'yes'},'en',now),false);
  assert.equal(matches({...jp,eligible_countries:'worldwide'},{explicitJapan:'yes'},'en',now),false);
  assert.equal(matches(jp,{q:'ＭＡＣＲＯＭＩＬＬ',country:'JP',language:'ja',expense:'free'},'en',now),true);
  assert.equal(matches(jp,{effort:5},'en',now),false);
  const study = rows.find(row => row.id === 'prolific');
  assert.equal(matches(study,{reward_currency:'GBP'},'en',now),true);
  assert.equal(matches(study,{reward_currency:'unknown'},'en',now),false);
});

test('paid surveys and user testing follow their own categories while keeping the rewards', () => {
  const google = rows.find(row => row.id === 'google-opinion-android');
  const testing = rows.find(row => row.id === 'usertesting');
  const prolific = rows.find(row => row.id === 'prolific');
  assert.equal(google.reward_type,'gift-card');
  assert.equal(google.participation_method,'app');
  assert.equal(matches(google,{category:'survey',reward_type:'gift-card'},'en',now),true);
  assert.equal(matches(google,{category:'gift'},'en',now),false);
  assert.equal(matches(testing,{category:'user-test',participation_method:'user-test'},'en',now),true);
  assert.equal(matches(testing,{category:'research'},'en',now),false);
  assert.equal(matches(prolific,{category:'research',participation_method:'study'},'en',now),true);
  for (const [lang, survey, testLabel] of [
    ['ja','有償アンケート','ユーザーテスト'], ['en','Paid surveys','User testing'],
  ]) {
    for (const page of ['opportunities','rewards']) {
      const listing = read(`${lang}/${page}/index.html`);
      assert.ok(listing.includes(`<option value="survey">${survey}</option>`));
      assert.ok(listing.includes(`<option value="user-test">${testLabel}</option>`));
      const card = id => listing.match(new RegExp(`<article[^>]*data-record="${id}"[^>]*>[\\s\\S]*?<\/article>`))[0];
      assert.ok(card(google.id).includes(`<div class="labels"><span>${survey}</span>`));
      assert.ok(card(testing.id).includes(`<div class="labels"><span>${testLabel}</span>`));
    }
    assert.match(read(`${lang}/opportunities/${google.id}/index.html`),/Google Play/);
    assert.ok(read(`${lang}/opportunities/${testing.id}/index.html`).includes(`<div class="labels"><span>${testLabel}</span>`));
  }
});

test('detail links include the closest listed peer and omit the section without a peer', () => {
  for (const lang of ['ja','en']) {
    const google = read(`${lang}/opportunities/google-opinion-android/index.html`);
    const related = google.match(/<section[^>]+aria-labelledby="related-listings">([\s\S]+?)<\/section>/)[1];
    const peerIds = [...related.matchAll(/href="\/[^/]+\/opportunities\/([^/]+)\/"/g)].map(([,id]) => id);
    assert.ok(peerIds.length);
    assert.ok(peerIds.every(id => rows.find(row => row.id === id)?.category === 'survey'));
    const prolific = read(`${lang}/opportunities/prolific/index.html`);
    assert.doesNotMatch(prolific, /href="[^"]*\/usertesting\//);
    assert.doesNotMatch(read(`${lang}/opportunities/freecash/index.html`), /aria-labelledby="related-listings"/);
    const html = read(`${lang}/sweepstakes/index.html`);
    if (lang === 'ja') {
      assert.doesNotMatch(html,/id="other-giveaways"/);
      continue;
    }
    const guide = html.slice(html.indexOf('id="no-sns-giveaways"'),html.indexOf('rewards-cross-link'));
    assert.match(guide, /<li[^>]*data-expiring[^>]*><article class="card"[^>]*>[\s\S]*?<h4><a/);
    assert.doesNotMatch(guide, /data-record=/);
    for (const id of ['club-sunstar-november-2026','obu-city-quiz-november-2026','penguin-white-company-calendar-2026','stanley-review-november-2026']) {
      assert.ok(guide.includes(`href="/${lang}/opportunities/${id}/"`), id);
    }
    for (const id of ['ja-wakayama-rice-2026-11','calbee-jagabee-2026','rakuten-app-draw']) {
      assert.ok(!guide.includes(`href="/${lang}/opportunities/${id}/"`), id);
    }
  }
});

test('details preserve service terms and identify unconfirmed residency and shipping separately', () => {
  for (const lang of ['ja','en']) {
    const t = copy[lang];
    const detail = id => read(`${lang}/opportunities/${id}/index.html`);
    const infoq = detail('infoq');
    assert.ok(!infoq.includes(`<dt>${t.deadline}</dt>`));
    assert.ok(!infoq.includes(`<dt>${t.serviceCountries}</dt>`));
    assert.ok(infoq.includes(`<dt>${t.residency}</dt>`));
    assert.ok(detail('freecash').includes(`<dt>${t.deadline}</dt><dd>${t.ongoing}</dd>`));
    const unverified = detail('obu-city-quiz-november-2026');
    assert.ok(!unverified.includes(`<dt>${t.residency}</dt>`));
    assert.ok(!unverified.includes(`<dt>${t.shipping}</dt>`));
    const facts = unverified.match(/<dl class="facts country-facts">([\s\S]*?)<\/dl>/)[1];
    assert.ok(facts.includes(lang === 'ja' ? '<dt>配送先</dt><dd>条件未確認</dd>' : '<dt>Delivery destinations</dt><dd>Conditions unconfirmed</dd>'));
    assert.ok(!unverified.includes(t.entryUnknown));
    const commission = detail('kit-affiliate');
    assert.ok(!commission.includes(`<dt>${t.expense}</dt>`));
    assert.ok(!commission.includes(`<dt>${t.threshold}</dt>`));
    assert.ok(commission.includes(`<dt>${t.rate}</dt><dd>50%</dd>`));
    assert.ok(commission.includes(`<dt>${t.duration}</dt><dd>12</dd>`));
  }
});

test('details give non-giveaway steps their own section and list risks under reward conditions', () => {
  const freecash = rows.find(row => row.id === 'freecash');
  const usertesting = rows.find(row => row.id === 'usertesting');
  for (const lang of ['ja','en']) {
    const t = copy[lang];
    const detail = id => read(`${lang}/opportunities/${id}/index.html`);
    const steps = freecash.entry.steps[lang];
    const stepsPage = detail(freecash.id);
    assert.ok(stepsPage.includes(`<section class="detail-entry-steps" aria-labelledby="entry-steps"><h2 id="entry-steps">${t.drawEntrySteps}</h2><p>${steps}</p></section>`));
    assert.equal(stepsPage.split(steps).length,2);
    assert.ok(stepsPage.indexOf('class="entry-action') < stepsPage.indexOf('class="detail-entry-steps"'));
    const flagsPage = detail(usertesting.id);
    const conditions = `<section><h2>${t.conditions}</h2><p>${usertesting.reward_conditions[lang]}</p>`;
    assert.ok(flagsPage.includes(`${conditions}\n<ul><li>${t.risks.approval}</li><li>${t.risks.capacity}</li></ul>`));
    assert.ok(!flagsPage.includes(t.risks.variable));
  }
});

test('listing cards omit unverified fact rows and retain confirmed terms', () => {
  for (const lang of ['ja','en']) {
    const t = copy[lang];
    const card = (page,id) => read(`${lang}/${page}/index.html`).match(
      new RegExp(`<article [^>]*data-record="${id}"[^>]*>[\\s\\S]*?</article>`))[0];
    const infoq = card('opportunities','infoq');
    assert.ok(!infoq.includes(`<dt>${t.deadline}</dt>`));
    assert.ok(!infoq.includes(`<dt>${t.serviceCountries}</dt>`));
    assert.ok(infoq.includes(`<dt>${t.residency}</dt>`));
    const obucity = card('opportunities','obu-city-quiz-november-2026');
    assert.ok(!obucity.includes(`<dt>${t.residency}</dt>`));
    assert.ok(!obucity.includes(`<dt>${t.shipping}</dt>`));
    assert.ok(obucity.includes(`<dt>${t.deadline}</dt>`));
    assert.ok(!card('affiliates','kit-affiliate').includes(`<dt>${t.expense}</dt>`));
  }
});

test('Japan guide requires explicit, current residence eligibility and open free web entry', () => {
  const checked = Date.parse('2026-11-08T12:00:00Z');
  const valid = rows.find(row => row.id === 'club-sunstar-november-2026');
  assert.equal(verifiedJapanGiveaway(valid, checked), true);
  for (const changed of [
    {eligible_countries:'worldwide'},
    {eligible_countries:['GB'], shipping_countries:['JP']},
    {eligibility_verified:false},
    {availability:'ended'},
    {deadline_at:'2026-11-08T11:59:59Z', deadline_timezone:'Asia/Tokyo', deadline_date:null, deadline_date_only:false},
    {deadline:null, deadline_at:null, deadline_date:null, availability:'unknown'},
    {last_checked_at:'2026-10-09T12:00:00Z'},
    {last_checked_at:'2026-11-08T12:00:01Z'},
    {application:{...valid.application, sns_required:true}},
    {application:{...valid.application, web_only:false}},
    {required_expense:{kind:'purchase'}},
  ]) assert.equal(verifiedJapanGiveaway({...valid,...changed}, checked), false, JSON.stringify(changed));
  assert.equal(verifiedJapanGiveaway({...valid,eligible_countries:['JP','US']}, checked),true);
  assert.equal(verifiedJapanGiveaway({...valid,deadline:null,deadline_at:null,deadline_date:null,availability:'ongoing'}, checked),true);
  for (const lang of ['en']) {
    const page = read(`${lang}/sweepstakes/index.html`);
    const japan = page.match(/<section aria-labelledby="japan-giveaways">.*?<\/section>/s)[0];
    const other = page.match(/<section aria-labelledby="other-giveaways">.*?<\/section>/s)[0];
    assert.ok(page.includes(copy[lang].sweepstakesGuide.compareEntry));
    assert.match(japan,/club-sunstar/);
    assert.doesNotMatch(japan,/penguin|stanley|obu-city/);
    assert.match(other,/obu-city/);
    assert.match(other,/penguin/);
    assert.doesNotMatch(other,/club-sunstar/);
    assert.ok(japan.includes(copy[lang].checked));
    assert.ok(japan.includes(copy[lang].registration));
    assert.ok(japan.includes(`<dt>${copy[lang].shipping}</dt><dd>${copy[lang].unknown}</dd>`));
    for (const key of ['application','winner']) {
      const data = valid.entry[key];
      const value = data === null ? copy[lang].unknown : data.length
        ? data.map(item => copy[lang].personal[item]).join(lang === 'ja' ? '、' : ', ')
        : copy[lang].noPersonal;
      const label = copy[lang][key + 'Data'];
      assert.ok(japan.includes(`<dt>${label}</dt><dd>${value}</dd>`), `${lang}: ${key}`);
    }
    const escapedSource = valid.source_url.replaceAll('&','&amp;');
    const detailPath = `/${lang}/opportunities/${valid.id}/`;
    if (valid.source_url === valid.official_url) {
      assert.ok(japan.includes(`href="${detailPath}#official-sources"`));
      assert.ok(!japan.includes(`href="${escapedSource}"`));
      assert.match(read(detailPath.slice(1) + 'index.html'), /id="official-sources"/);
    } else {
      assert.ok(japan.includes(`href="${escapedSource}"`));
    }
    assert.doesNotMatch(japan,/data-event="application_click"/);
  }
});

test('cached Japan guide hides stale items and restores its empty message before deadline', async () => {
  const {updateDates} = await import('../site/status.mjs');
  const date = '2026-11-05T06:00:00Z';
  const item = {
    hidden: false, dataset: {expireWhenStale:date, expiring:'2026-12-10T15:00:00Z'},
    hasAttribute: key => key === 'data-expire-when-stale',
  };
  const empty = {hidden:true};
  const list = {
    hidden:false, dataset:{}, parentElement:{querySelector:()=>empty},
    querySelector:()=>item.hidden ? null : item,
  };
  const root = {
    querySelector:()=>null,
    querySelectorAll:selector=>selector === '[data-expiry-list]' ? [list]
      : selector === '[data-record], [data-expiring]' ? [item] : [],
  };
  updateDates(root, Date.parse('2026-12-05T05:59:59Z'),'ja');
  assert.deepEqual([item.hidden,list.hidden,empty.hidden],[false,false,true]);
  updateDates(root, Date.parse('2026-12-05T06:00:00Z'),'ja');
  assert.deepEqual([item.hidden,list.hidden,empty.hidden],[true,true,false]);
});

test('currency, null and timezone behavior', () => {
  assert.equal(money(1000,'JPY','ja','unknown'),'1,000円');
  assert.match(money(1000,'JPY','en','unknown'), /JPY\s+1,000/);
  assert.match(money(7.5,'USD','en','unknown'), /USD.*7\.50/);
  assert.equal(money(null,'JPY','ja','unknown'),'unknown');
  assert.match(date('2026-11-05T18:00:00Z','ja',true), /6日.*03:00.*JST/);
  assert.match(date('2026-11-05T18:00:00Z','en',true), /5 Nov.*18:00.*UTC/);
});

test('expiration, stale ranking, and unknown winning odds', () => {
  assert.equal(expired({...draw,deadline:'2026-11-05T18:00:00Z'},now),true);
  assert.equal(stale({...jp,last_checked_at:'2026-10-05T18:00:00Z'},now),true);
  const old = {...jp,id:'older',last_checked_at:'2026-10-05T18:00:00Z'};
  assert.equal(ordered([old,jp],now)[0].id,jp.id);
  for (const live of rows.filter(row => row.category === 'sweepstakes')) {
    assert.doesNotMatch(read(`en/opportunities/${live.id}/index.html`), /winning odds: [0-9]+%/i);
    assert.ok(!Object.hasOwn(live,'winning_probability'));
  }
});

test('consumer filters do not turn unverified requirements into promises', () => {
  const candidate = {...jp, category:'sweepstakes', prize_category:'food', organizer_verified:true,
    eligibility_conditions:{registration:'none'}, availability:'ongoing', verification_status:'verified', published_status:'approved',
    last_checked_at:'2026-11-05T00:00:00Z', entry:{registration:'none',application:['email'],
      steps:{ja:'メールアドレスのみで応募できます。',en:'Enter with your email address only.'}},
    application:{web_only:true,sns_required:false,free_registration:false,operations:['form'],
      source_url:'https://example.org/rules',checked_at:'2026-11-05T00:00:00Z'}};
  assert.equal(matches(candidate,{emailOnly:'yes',organizer:'yes',prize_category:'food'},'en',now),true);
  assert.equal(confirmedEmailOnly(candidate,now),true);
  const platform = {...candidate,campaign_verified:true,organizer_verified:false};
  assert.equal(matches(platform,{},'ja',now),true);
  assert.equal(matches(platform,{organizer:'yes'},'ja',now),false);
  assert.equal(matches(platform,{emailOnly:'yes'},'en',now),false);
  assert.equal(matches(candidate,{q:'メールアドレスのみで応募'},'ja',now),true);
  for (const rejected of [
    {...candidate, entry:{...candidate.entry,steps:{ja:'メールアドレスと都道府県を入力。',en:'Enter email and prefecture.'}}},
    {...candidate, application:{...candidate.application, operations:['quiz','form']}},
    {...candidate, application:{...candidate.application, sns_required:null}},
    {...candidate, application:{...candidate.application, checked_at:'2026-09-01T00:00:00Z'}},
    {...candidate, application:{...candidate.application, free_registration:true}},
    {...candidate, eligibility_conditions:{registration:'none',newsletter:'required'}},
    {...candidate, entry:{...candidate.entry, application:['email','address']}},
    {...candidate, deadline:'2026-11-05T00:00:00Z', availability:'ended'},
  ]) assert.equal(confirmedEmailOnly(rejected,now),false,rejected.id);
  assert.equal(matches({...candidate,entry:{registration:'none',application:null}},{emailOnly:'yes'},'en',now),false);
  assert.equal(matches({...candidate,entry:{registration:'social',application:['social-account']}},{registration:'none'},'en',now),false);
  assert.equal(matches({...candidate,organizer_verified:false},{organizer:'yes'},'en',now),false);
  assert.ok(rows.every(row => row.category === 'affiliate' || row.required_expense.kind === 'free'));
  assert.ok(!rows.some(row => row.id === 'github-student'));
});

test('email-only entry uses crawlable reviewed facts, a real empty state and machine-readable validity', async () => {
  const emptyPage = read('ja/sweepstakes/index.html');
  assert.match(emptyPage,/<h2 id="email-only-heading">メールアドレスのみで応募できる懸賞<\/h2>/);
  assert.match(emptyPage,/<p data-email-empty data-expiry-empty>現在、メールアドレスのみで応募できると確認できた受付中の掲載はありません。/);
  assert.ok(emptyPage.includes('href="/opportunities.json"'));
  const dataset = JSON.parse(readFileSync('var/published.json','utf8'));
  const record = dataset.records.find(row => row.id === 'ja-wakayama-rice-2026-11');
  const checked = '2026-11-07T12:00:00Z';
  Object.assign(record,{
    entry:{registration:'none',application:['email'],winner:['address'],
      steps:{ja:'メールアドレスのみで応募できます。',en:'Enter with your email address only.'}},
    application:{web_only:true,sns_required:false,free_registration:false,platforms:[],operations:['form'],
      source_url:record.source_url,checked_at:checked,step_count:1,difficulty:'easy'},
  });
  try {
    writeFileSync('var/published.json',JSON.stringify(dataset));
    execFileSync(process.execPath,['site/build.mjs'],{env:{...process.env,QA_LEGACY_AFFILIATE_FIXTURES:'1',SITE_ORIGIN:origin,QA_NOW:'2026-11-08T12:00:00Z'}});
    const html = read('ja/sweepstakes/index.html');
    const section = html.match(/<section class="section" id="email-only-giveaways"[\s\S]*?<\/section>/)[0];
    assert.equal((section.match(/data-email-match/g) || []).length,1);
    assert.ok(section.includes('href="/ja/opportunities/' + record.id + '/"'));
    assert.match(section,/<p data-email-empty data-expiry-empty hidden>/);
    const detail = read('ja/opportunities/' + record.id + '/index.html');
    assert.match(detail,/<h2 id="entry-facts-heading">応募に必要な情報・手続き/);
    assert.match(detail,/<dt>SNS<\/dt><dd>不要<\/dd>/);
    const saved = JSON.parse(read('opportunities.json'));
    const state = saved.records.find(row => row.id === record.id).email_only_entry;
    assert.deepEqual(state,{status:'confirmed',source_url:record.source_url,checked_at:checked,
      valid_until:new Date(expiration(record)).toISOString()});
    assert.ok(saved.records.filter(row => row.id !== record.id).every(row => row.email_only_entry.status !== 'confirmed'));
    assert.match(section,new RegExp('data-expiring="' + state.valid_until.replaceAll('.','\\.') + '"'));
    assert.doesNotMatch(read('sitemap.xml'),/email-only|emailOnly/);
    // Simulate a still-open JSON record whose evidence expires independently.
    const {default:worker} = await import('../site/worker.mjs');
    const current = {...saved.records.find(row=>row.id===record.id),deadline_at:'2026-12-31T15:00:00Z',
      deadline_date:null,deadline_local_datetime:null,email_only_entry:{...state,valid_until:'2026-11-08T12:00:00Z'}};
    const response = await worker.fetch(new Request('http://127.0.0.1:8787/opportunities.json'),
      {LOCAL_QA_NOW:'2026-11-08T12:00:01Z',ASSETS:{fetch:()=>Response.json({records:[current]})}});
    const payload = await response.json();
    assert.equal(payload.records.length,1);
    assert.deepEqual(payload.records[0].email_only_entry,{status:'unconfirmed',source_url:null,checked_at:null,valid_until:null});
  } finally {
    build();
  }
});

test('application filters require verified facts and prioritize low effort', () => {
  const basic = {...jp, category:'sweepstakes'};
  const web = {...basic,id:'web',application:{web_only:true,sns_required:false,step_count:3,difficulty:'easy'}};
  const social = {...basic,id:'social',application:{sns_required:true,step_count:2,difficulty:'easy'}};
  const hard = {...basic,id:'hard',reward_amount:100000,application:{sns_required:true,step_count:2,difficulty:'hard'}};
  assert.equal(matches(web,{noSns:'yes',webOnly:'yes',easyApply:'yes'},'en',now),true);
  assert.equal(matches(basic,{noSns:'yes'},'en',now),false);
  assert.equal(matches(social,{webOnly:'yes'},'en',now),false);
  assert.deepEqual(ordered([hard,social,web],now).map(row => row.id),['web','social','hard']);
  assert.doesNotMatch(read('ja/index.html'), /hapitas\.jp\/register/);
});

test('sponsored link attributes only after validated approval', () => {
  const original = readFileSync('var/published.json','utf8');
  try {
    const dataset = JSON.parse(original);
    assert.ok(dataset.records.every(row => row.id === 'freecash' || row.affiliate_url === null));
    const sample = dataset.records[0];
    sample.affiliate_url = 'https://example.com/approved?key=1&context=2';
    sample.affiliate_approval_status = 'approved';
    sample.affiliate_expires_at = '2026-11-09T12:00:00Z';
    // Fixture for the renderer only. Python rejects links lacking an approval record.
    const fixture = JSON.stringify(dataset);
    execFileSync(process.execPath,['-e','require("node:fs").writeFileSync("var/published.json",process.argv[1])',fixture]);
    execFileSync(process.execPath,['site/build.mjs'], {env:{...process.env,QA_LEGACY_AFFILIATE_FIXTURES:'1',SITE_ORIGIN:origin,QA_NOW:'2026-11-08T12:00:00Z'}});
    const html = read('en/opportunities/' + sample.id + '/index.html');
    assert.match(html,/context=2" target="_blank" rel="sponsored nofollow noopener noreferrer"/);
    assert.match(html,/Affiliate link/);
  } finally {
    build();
  }
});

test('Freecash uses the scoped sponsored route in both languages while current', () => {
  const freecash = rows.find(row => row.id === 'freecash');
  for (const lang of ['ja','en']) {
    const path = `${lang}/opportunities/freecash/index.html`;
    const affiliates = read(`${lang}/affiliates/index.html`);
    assert.equal(/data-record="freecash"/.test(read(`${lang}/opportunities/index.html`)),Boolean(freecash));
    assert.equal(existsSync('dist/' + path), Boolean(freecash));
    if (!freecash) continue;
    assert.doesNotMatch(affiliates, /data-record="freecash"/);
    assert.match(read(`${lang}/rewards/index.html`), /class="card sponsored-card task-card" data-record="freecash"/);
    const html = read(path);
    assert.ok(html.includes(copy[lang].affiliateDisclosure));
    assert.ok(html.includes(`href="${freecash.official_url}" target="_blank" rel="noopener noreferrer"`));
    assert.ok(html.includes(`href="${freecash.affiliate_url}" target="_blank" rel="sponsored nofollow noopener noreferrer"`));
    assert.match(html, /itemtype="https:\/\/schema.org\/BreadcrumbList"/);
    assert.equal(freecash.promotion_countries.length,15);
  }
});

test('asset configuration, security headers and no secrets in assets', () => {
  const config = JSON.parse(readFileSync('wrangler.jsonc','utf8'));
  assert.equal(config.assets.directory,'./dist');
  assert.equal(config.assets.not_found_handling,'404-page');
  assert.equal(config.main,'./site/worker.mjs');
  assert.equal(config.assets.run_worker_first,true);
  assert.equal(config.preview_urls,false);
  assert.match(read('_headers'), /script-src 'self'/);
  assert.match(read('_headers'), /frame-ancestors 'none'/);
  for (const file of readdirSync('dist',{recursive:true,withFileTypes:true}).filter(item => item.isFile())) {
    const data = readFileSync(file.parentPath + '/' + file.name,'utf8');
    assert.doesNotMatch(data, /-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[0-9a-z]{25,}|sb_secret_[\w-]{12,}|ca-pub-\d{8,}|adsbygoogle/i);
    assert.doesNotMatch(data, /\bhref\s*=\s*"\s*(?:javascript|data):/i);
  }
});

test('host migration preserves paths and queries and waits for cutover', async () => {
  const {default: worker} = await import('../site/worker.mjs');
  const legacy = 'https://reward-radar.rewardradar42.workers.dev';
  const path = '/ja/opportunities/prolific/?ref=example';
  const assets = {fetch: () => new Response('asset')};
  for (const alias of [legacy, 'https://www.freebietrail.com']) {
    const request = new Request(alias + path);
    assert.equal(await worker.fetch(request, {ASSETS:assets, SITE_ORIGIN:legacy}).text(), 'asset');
    const redirect = worker.fetch(request, {ASSETS:assets, SITE_ORIGIN:origin});
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.get('location'), origin + path);
    assert.equal(new URL(worker.fetch(new Request(alias + '//example.org/'), {
      ASSETS:assets, SITE_ORIGIN:origin,
    }).headers.get('location')).origin, origin);
  }
  assert.equal(await worker.fetch(new Request(origin + path), {ASSETS:assets, SITE_ORIGIN:origin}).text(), 'asset');
});


test('search indexes verified concepts without inventing eligibility or free entry', () => {
  const live = Date.parse('2026-11-07T00:00:00Z');
  const fixtures = JSON.parse(readFileSync('data/opportunities.json','utf8'));
  for (const [q,id] of [['懸賞','club-sunstar-november-2026'],['お米','ja-wakayama-rice-2026-11'],['米','ja-wakayama-rice-2026-11'],['rice','ja-wakayama-rice-2026-11'],['Freecash','freecash'],['タスク報酬','freecash'],['United States','stanley-review-november-2026'],['sweepstakes','penguin-white-company-calendar-2026']]) {
    assert.ok(matches(fixtures.find(row => row.id === id),{q},'ja',live),q);
  }
  assert.equal(matches(jp,{q:'United States'},'en',live),false);
  assert.equal(matches({...draw,title_en:'Example',title_ja:'例',description_en:'Survey panel',description_ja:'調査',reward_conditions:{ja:'回答',en:'Answer'}},{q:'Japan'},'en',live),false);
  assert.equal(matches(jp,{q:'SNS不要'},'ja',live),false);
  const fc = fixtures.find(row => row.id === 'freecash');
  assert.equal(matches(fc,{q:'米'},'ja',live),false);
  assert.equal(matches({...jp,title_en:'Example',title_ja:'例',description_en:'Low price',description_ja:'価格',reward_conditions:{en:'Terms',ja:'条件'}},{q:'rice'},'en',live),false);
  assert.equal(matches({...jp,description_en:'No purchase; social media entry required',application:{sns_required:true}},{q:'no social media'},'en',live),false);
  assert.equal(matches(fc,{freeEntry:'yes'},'ja',live),false);
  assert.equal(matches(fc,{q:'no social media'},'en',live),false);
  const input = new URLSearchParams('q=rice&country=US&noSns=yes&sort=deadline&unknown=secret&category=invalid');
  assert.deepEqual(allowedFilters(input,{q:[],country:['JP','US'],noSns:['yes'],sort:['','deadline'],category:['sweepstakes']}),
    {q:'rice',country:'US',noSns:'yes',sort:'deadline'});
});

test('primary action precedes secondary information and prizes omit monetary placeholders', () => {
  for (const lang of ['ja','en']) {
    const draw = rows.find(row => row.category === 'sweepstakes');
    if (draw) {
      const html = read(`${lang}/opportunities/${draw.id}/index.html`);
      assert.ok(html.indexOf('entry-action') < html.indexOf('detail-body'));
      assert.ok(!html.includes(copy[lang].varies));
      assert.ok(!html.includes(copy[lang].organizerVerified));
    }
    if (rows.some(row => row.id === 'freecash')) {
      const fc = read(`${lang}/opportunities/freecash/index.html`);
      assert.ok(fc.indexOf('sponsored-button') < fc.indexOf('detail-body'));
      assert.ok(fc.includes('class="country-details"'));
    }
    if (lang === 'en') assert.match(read('en/index.html'),/form class="home-search".*method="get"/);
    else assert.match(read('ja/index.html'),/href="\/ja\/sweepstakes\/"/);
    assert.match(read(`${lang}/index.html`),/og:image/);
  }
  assert.ok(existsSync('dist/favicon.ico'));
  assert.ok(existsSync('dist/assets/social.png'));
});

test('permanent canonical redirects and query pages are noindex', async () => {
  const {default:worker} = await import('../site/worker.mjs');
  const env = {SITE_ORIGIN:origin,ASSETS:{fetch:() => new Response('asset')}};
  const http = worker.fetch(new Request('http://freebietrail.com/ja/'),env);
  assert.equal(http.status,301);
  assert.equal(http.headers.get('location'),origin + '/ja/');
  const slash = worker.fetch(new Request(origin + '/ja?q=rice'),env);
  assert.equal(slash.status,308);
  assert.equal(slash.headers.get('location'),origin + '/ja/?q=rice');
  const query = worker.fetch(new Request(origin + '/en/opportunities/?q=rice'),env);
  assert.equal(query.headers.get('x-robots-tag'),'noindex, follow');
});


test('Freecash comparison cards lead with tasks, disclose costs and link through the approved partner', () => {
  const row = rows.find(row => row.id === 'freecash');
  if (!row) return;
  for (const lang of ['ja','en']) for (const path of ['index.html','rewards/index.html','opportunities/index.html']) {
    const html = read(`${lang}/${path}`);
    if (lang === 'ja' && path === 'index.html') {
      assert.doesNotMatch(html,/data-record="freecash"/);
      continue;
    }
    const card = html.match(/<article class="card sponsored-card task-card" data-record="freecash"[^>]*>[\s\S]*?<\/article>/)?.[0].replaceAll('&amp;','&');
    assert.ok(card,path);
    for (const key of ['freecashCardSummary','freecashCardCost','freecashCardConditions','freecashCardDetails','freecashCardDisclosure','sponsoredLabel','ongoing']) assert.ok(card.includes(copy[lang][key]),key);
    assert.ok(card.indexOf(copy[lang].freecashCardSummary) < card.indexOf(copy[lang].freecashCardDisclosure));
    assert.equal((card.match(/class="button /g) || []).length,1);
    assert.ok(card.includes(`href="${row.affiliate_url}"`));
    assert.match(card,/rel="sponsored nofollow noopener noreferrer"/);
    assert.doesNotMatch(card,/<dl|15 countries|Ad markets|広告の対象地域/);
    const detail = read(`${lang}/opportunities/freecash/index.html`);
    assert.ok(detail.includes(copy[lang].freecashPayout));
    assert.ok(detail.includes(copy[lang].freecashRestrictions));
  }
});

test('approved service cards use one sponsored link and disclose it on home and directory pages', () => {
  const ids = ['freecash','infoq','rakuten-insight'];
  const dataset = JSON.parse(readFileSync('var/published.json','utf8'));
  try {
    for (const id of ids) {
      const row = dataset.records.find(record => record.id === id);
      if (id === 'infoq') row.required_expense = {kind:'unknown',amount:null,currency:null};
      row.affiliate_approval_status = 'approved';
      row.affiliate_expires_at = '2026-12-01T00:00:00Z';
      row.affiliate_url ??= 'https://example.com/' + id;
      row.affiliate_banner = {
        src:'https://infoq.jp/test-' + id + '.png', width:300, height:250,
        href:new URL('/banner/' + id,row.affiliate_url).href,
      };
    }
    writeFileSync('var/published.json',JSON.stringify(dataset));
    execFileSync(process.execPath,['site/build.mjs'],{env:{...process.env,QA_LEGACY_AFFILIATE_FIXTURES:'1',SITE_ORIGIN:origin,QA_NOW:'2026-11-08T12:00:00Z'}});
    for (const lang of ['ja','en']) for (const path of ['index.html','rewards/index.html','opportunities/index.html']) {
      const html = read(`${lang}/${path}`);
      for (const id of ids) {
        if (lang === 'ja' && path === 'index.html') {
          assert.ok(!html.includes(`data-record="${id}"`));
          continue;
        }
        const row = dataset.records.find(record => record.id === id);
        const card = [...html.matchAll(/<article class="card sponsored-card task-card"[^>]*>[\s\S]*?<\/article>/g)]
          .find(([article]) => article.includes(`data-record="${id}"`))?.[0];
        assert.ok(card,`${lang}/${path}: ${id}`);
        assert.ok(card.includes(`class="affiliate-banner" href="${row.affiliate_banner.href}"`));
        assert.ok(card.includes(`<img src="${row.affiliate_banner.src}"`));
        assert.equal((card.match(/rel="sponsored nofollow noopener noreferrer"/g) ?? []).length,1);
        assert.ok(card.includes(`href="/${lang}/opportunities/${id}/"`));
        assert.ok(card.includes(copy[lang].sponsoredLabel));
        assert.match(card,/class="small card-disclosure"/);
        assert.match(card,/data-affiliate-expires="2026-12-01T00:00:00Z"/);
        if (id === 'infoq') {
          assert.ok(!card.includes(copy[lang].expenses.unknown));
          assert.ok(!card.includes('class="small card-conditions"><br>'));
        }
      }
    }
  } finally {
    build();
  }
});


test('Rewards adds a neutral Japan comparison and keeps the existing ad and giveaway paths distinct', () => {
  for (const lang of ['ja','en']) {
    const path = `/${lang}/rewards/`;
    const html = read(path.slice(1) + 'index.html');
    const comparison = html.match(/<section[^>]+id="rewards-comparison".*?<\/section>/s)?.[0];
    assert.ok(comparison);
    assert.ok(comparison.includes(copy[lang].rewardsGuide.costs));
    assert.ok(comparison.includes(copy[lang].expenses.free));
    assert.ok(comparison.includes(copy[lang].registrations.organizer));
    assert.match(comparison, /data-expire-when-stale=/);
    for (const id of ['research-panel','prolific']) {
      assert.ok(comparison.includes(`href="/${lang}/opportunities/${id}/"`));
      assert.ok(comparison.includes(`href="/${lang}/opportunities/${id}/#official-sources"`));
    }
    assert.doesNotMatch(comparison, /freecash|usertesting|affiliate_click|application_click|sponsored-card/i);
    const rewardAd = html.match(/data-record="freecash"/g) ?? [];
    assert.equal(rewardAd.length, rows.some(row => row.id === 'freecash') ? 1 : 0);
    const sponsor = html.match(/<aside class="rewards-sponsored-link[^>]*>.*?<\/aside>/s)?.[0];
    if (rewardAd.length) {
      assert.ok(sponsor);
      assert.ok(sponsor.includes(copy[lang].sponsoredLabel));
      assert.ok(sponsor.includes(`href="/${lang}/opportunities/freecash/"`));
      assert.match(sponsor, /data-affiliate-expires="[^"]+"/);
      assert.match(sponsor, /data-expire-when-stale="[^"]+"/);
      assert.doesNotMatch(sponsor, /https?:|affiliate_click|research-panel|prolific/);
      assert.ok(html.indexOf(sponsor) > html.indexOf(comparison) + comparison.length - 1);
      assert.ok(html.indexOf(sponsor) < html.indexOf('id="filters"'));
    } else {
      assert.equal(sponsor, undefined);
    }
    assert.ok(html.includes(`rel="canonical" href="${origin}${path}"`));
    assert.match(html, /<meta name="robots" content="index, follow">/);
    const anchor = `href="${path}#rewards-comparison"`;
    assert.equal(read(`${lang}/index.html`).includes(anchor),lang === 'en');
    const draws = read(`${lang}/sweepstakes/index.html`);
    assert.equal(draws.includes(anchor),lang === 'en');
    if (lang === 'en') assert.ok(draws.indexOf(anchor) > draws.indexOf('id="listing-results"'));
    assert.doesNotMatch(draws, /data-record="freecash"|affiliate_click/);
  }
});

test('Rewards shortcut is omitted after approval expiry or stale verification', () => {
  const original = readFileSync('var/published.json','utf8');
  const data = JSON.parse(original);
  const freecash = data.records.find(row => row.id === 'freecash');
  if (!freecash) return;
  const buildLater = () => execFileSync(process.execPath,['site/build.mjs'], {
    env:{...process.env,QA_LEGACY_AFFILIATE_FIXTURES:'1',SITE_ORIGIN:origin,QA_NOW:'2026-12-08T00:00:00Z'}
  });
  try {
    buildLater();
    assert.doesNotMatch(read('ja/rewards/index.html'), /rewards-sponsored-link|data-record="freecash"/);
    freecash.affiliate_expires_at = '2026-12-15T00:00:00Z';
    execFileSync(process.execPath,['-e','require("node:fs").writeFileSync("var/published.json",process.argv[1])',JSON.stringify(data)]);
    buildLater();
    const rewards = read('ja/rewards/index.html');
    assert.match(rewards, /data-record="freecash"/);
    assert.doesNotMatch(rewards, /rewards-sponsored-link/);
  } finally { build(); }
});

test('invalid generated data never replaces the previous built site', () => {
  const original = readFileSync('var/published.json','utf8');
  const previous = read('ja/index.html');
  try {
    const bad = JSON.parse(original);
    bad.records[0].last_checked_at = '2026-02-30T00:00:00Z';
    execFileSync(process.execPath,['-e','require("node:fs").writeFileSync("var/published.json",process.argv[1])',JSON.stringify(bad)]);
    assert.throws(()=>execFileSync(process.execPath,['site/build.mjs'],{stdio:'pipe',env:{...process.env,QA_NOW:'2026-11-08T12:00:00Z'}}),/verification dates/);
    assert.equal(read('ja/index.html'),previous);
  } finally {build();}
});


test('render failure retains the complete previous build', () => {
  const original = readFileSync('var/published.json','utf8');
  const previous = read('ja/index.html');
  try {
    const bad = JSON.parse(original);
    bad.records.find(row=>row.deadline).deadline_timezone = 'Invalid/Timezone';
    execFileSync(process.execPath,['-e','require("node:fs").writeFileSync("var/published.json",process.argv[1])',JSON.stringify(bad)]);
    assert.throws(()=>execFileSync(process.execPath,['site/build.mjs'],{stdio:'pipe',env:{...process.env,QA_NOW:'2026-11-08T12:00:00Z'}}),/time zone/i);
    assert.equal(read('ja/index.html'),previous);
  } finally {build();}
});

test('a Japan-only draw without a calendar zone emits the same cutoff on both sites and in saved rounds', () => {
  const dataset = JSON.parse(readFileSync('var/published.json','utf8'));
  const record = dataset.records.find(row => row.id === 'ja-wakayama-rice-2026-11');
  Object.assign(record,{deadline:null,deadline_timezone:null,deadline_date:'2026-12-31',deadline_calendar_timezone:null});
  const render = time => execFileSync(process.execPath,['site/build.mjs'],{env:{...process.env,
    SITE_ORIGIN:origin,QA_NOW:time,QA_LEGACY_AFFILIATE_FIXTURES:'1'}});
  try {
    writeFileSync('var/published.json',JSON.stringify(dataset));
    render('2026-12-31T14:59:59Z');
    const current = JSON.parse(read('opportunities.json')).records.find(row=>row.id===record.id);
    assert.equal(current.deadline_calendar_timezone,'Asia/Tokyo');
    for (const lang of ['ja','en']) {
      const html = read(lang+'/opportunities/'+record.id+'/index.html');
      assert.match(html,/data-deadline-zone="Asia\/Tokyo"/);
      assert.match(html,/data-closed-at="2026-12-31T15:00:00.000Z"/);
      assert.match(html,lang==='ja' ? /本日締切/ : /closes today/);
    }
    render('2026-12-31T15:00:00Z');
    const after = JSON.parse(read('opportunities.json'));
    assert.ok(!after.records.some(row=>row.id===record.id));
    assert.ok(after.ended_rounds.some(row=>row.id===record.id && row.round_id===current.round_id));
    assert.ok(!read('ja/index.html').includes(record.id));
  } finally {
    build();
  }
});
