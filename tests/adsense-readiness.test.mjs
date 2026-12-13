import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

execFileSync(process.execPath,['tests/build-fixture.mjs']);
const read = path => readFileSync('dist/' + path,'utf8');
const editorial = JSON.parse(readFileSync('data/editorial.json','utf8'));
const guides = editorial.guides.filter(guide => guide.status === 'approved');
const rows = JSON.parse(read('opportunities.json')).records;
const jsonLd = html => [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map(match => JSON.parse(match[1]));

test('guides are substantial, bilingual and cite an official HTTPS source', () => {
  assert.ok(guides.length >= 9);
  for (const guide of guides) {
    assert.match(guide.source_url,/^https:\/\//,guide.id);
    for (const lang of ['ja','en']) {
      const copy = guide.copy[lang];
      const bodies = copy.blocks
        ? copy.blocks.filter(block => block.kind === 'p').map(block => block.text)
        : copy.sections.map(([,body]) => body);
      assert.ok(bodies.length >= 5,guide.id + ' ' + lang);
      const length = bodies.reduce((sum,body) => sum + body.length,0);
      assert.ok(length >= (lang === 'ja' ? 900 : 2000),`${guide.id} ${lang} has ${length} characters`);
    }
  }
});

test('guide pages carry Article structured data and link to other guides and open giveaways', () => {
  for (const guide of guides) {
    for (const lang of ['ja','en']) {
      const html = read(`${lang}/guides/${guide.id}/index.html`);
      const [article] = jsonLd(html);
      assert.equal(article['@type'],'Article');
      assert.equal(article.headline,guide.copy[lang].title);
      assert.equal(article.inLanguage,lang);
      assert.equal(article.mainEntityOfPage,`https://freebietrail.com/${lang}/guides/${guide.id}/`);
      assert.equal(article.dateModified,Date.parse(guide.published_at) > Date.parse(guide.last_checked_at) ? guide.published_at : guide.last_checked_at);
      assert.equal(article.citation,guide.source_url);
      assert.match(html,/class="related-guides"/);
      assert.ok(html.includes(`href="/${lang}/sweepstakes/"`));
    }
  }
});

test('navigation and home page lead readers to the guides', () => {
  for (const lang of ['ja','en']) {
    const home = read(`${lang}/index.html`);
    if (lang === 'ja') {
      assert.ok(home.includes('href="/ja/guides/"'));
      assert.ok(home.indexOf('id="closing-giveaways"') < home.lastIndexOf('href="/ja/guides/"'));
      continue;
    }
    assert.match(home,new RegExp(`<nav class="desktop-nav"[^>]*>.*href="/${lang}/guides/"`,'s'));
    assert.match(home,/id="home-guides"/);
    for (const guide of guides) assert.ok(home.includes(`href="/${lang}/guides/${guide.id}/"`) || guides.indexOf(guide) >= 6,guide.id);
  }
});

test('sweepstakes details add reading notes derived from reviewed fields and link to guides', () => {
  const row = rows.find(entry => entry.category === 'sweepstakes' && entry.required_expense?.kind === 'free');
  assert.ok(row);
  for (const lang of ['ja','en']) {
    const html = read(`${lang}/opportunities/${row.id}/index.html`);
    assert.match(html,/class="reading-notes"/);
    assert.match(html,/id="related-guides"/);
    assert.ok(html.includes(`href="/${lang}/guides/how-to-read-giveaway-terms/"`));
    assert.ok(html.includes(`href="/${lang}/guides/winner-notification-scams/"`));
  }
});

test('operator, privacy and advertising pages disclose what AdSense reviewers look for', () => {
  const about = read('ja/about/index.html');
  assert.match(about,/運営者と連絡先/);
  assert.match(about,/2026年11月5日に公開/);
  assert.match(about,/support@freebietrail\.com/);
  assert.match(read('en/about/index.html'),/launched on November 5, 2026/);
  for (const lang of ['ja','en']) {
    const privacy = read(`${lang}/privacy/index.html`);
    assert.match(privacy,/adssettings\.google\.com/);
    assert.match(privacy,/optout\.aboutads\.info/);
    assert.match(privacy,lang === 'ja' ? /2026年12月2日/ : /December 2, 2026/);
    assert.match(read(`${lang}/contact/index.html`),/support@freebietrail\.com/);
  }
});
