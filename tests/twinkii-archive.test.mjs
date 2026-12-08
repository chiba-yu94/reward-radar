import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';

test('Twinkii keeps both original URLs as closed pages, outside active listings', () => {
  execFileSync(process.execPath,['tests/build-fixture.mjs']);
  execFileSync(process.execPath,['site/build.mjs'],{env:{...process.env,
    SITE_ORIGIN:'https://freebietrail.com',QA_NOW:'2026-12-08T00:00:00Z'}});
  const id = 'twinkii-high-score-contest-3';
  const read = file => readFileSync('dist/' + file,'utf8');
  assert.ok(!JSON.parse(read('opportunities.json')).records.some(row => row.id === id));
  for (const [lang,closed] of [['ja','受付終了'],['en','Entries closed']]) {
    const path = `${lang}/opportunities/${id}/`;
    const html = read(path + 'index.html');
    assert.ok(html.includes(`<p class="notice">${closed}</p>`));
    assert.ok(html.includes('datetime="2026-12-06T14:59:00Z"'));
    assert.ok(html.includes(`href="https://twinkiiproject.com/news/${id}"`));
    assert.match(html,/hreflang="(ja|en)"/);
    assert.doesNotMatch(html,/data-analytics-click="application_click"|deadline\.ics|class="entry-action"/);
    assert.ok(!existsSync('dist/' + path + 'deadline.ics'));
    for (const list of ['index.html','sweepstakes/index.html','opportunities/index.html']) {
      assert.ok(!read(lang + '/' + list).includes(id));
    }
  }
});
