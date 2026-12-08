import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, readdirSync} from 'node:fs';

test('normal builds do not publish affiliate records, routes, banners, or legacy env placements', () => {
  execFileSync(process.execPath,['tests/build-fixture.mjs']);
  const fixture = JSON.parse(readFileSync('var/published.json','utf8'));
  assert.ok(fixture.records.some(row => row.id === 'freecash' && row.affiliate_url));
  assert.ok(fixture.records.some(row => row.category === 'affiliate' && row.commission));

  execFileSync(process.execPath,['site/build.mjs'], {env:{...process.env,
    SITE_ORIGIN:'https://freebietrail.com', QA_NOW:'2026-11-08T12:00:00Z', QA_LEGACY_AFFILIATE_FIXTURES:'',
    HAPITAS_REFERRAL_APPROVED:'true', HAPITAS_REFERRAL_URL:'https://hapitas.jp/register?i=qa-fixture',
    IMPACT_VERIFICATION_ID:'dddddddd-1111-2222-3333-abbbbbbbbbbb',
    GA4_PRIVACY_READY:'true',GA4_MEASUREMENT_ID:'G-RRTEST0001',
  }});
  const read = path => readFileSync('dist/' + path,'utf8');
  const retired = ['freecash','infoq','rakuten-insight','hubspot-affiliate','kit-affiliate'];
  const data = JSON.parse(read('opportunities.json')).records;
  assert.ok(data.some(row => row.category === 'sweepstakes'));
  assert.ok(data.some(row => row.id === 'prolific'));
  assert.ok(data.every(row => row.category !== 'affiliate' && !row.affiliate_url && !retired.includes(row.id)));
  for (const path of readdirSync('dist',{recursive:true}).filter(p=>/\.(html|xml)$/.test(p))) {
    assert.doesNotMatch(read(path), /impact-site-verification|data-analytics-click="affiliate_click"|rel="sponsored |class="affiliate-banner"|href="[^"]*(pxf\.io|hapitas\.jp\/register)|href="[^"]*\/(?:ja|en)\/affiliates\//i,path);
  }
  for (const lang of ['ja','en']) {
    const paths = ['affiliates',...retired.map(id=>'opportunities/' + id)];
    for (const p of paths) {
      const route = `/${lang}/${p}/`;
      assert.equal(existsSync('dist' + route + 'index.html'),false);
      assert.ok(read('_redirects').includes(`${route} /${lang}/rewards/ 301`));
    }
    assert.match(read(lang+'/disclosure/index.html'),lang==='ja' ? /成果報酬型のアフィリエイトリンクは掲載していません/ : /do not currently publish affiliate links/);
  }
});
