import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {execFileSync} from 'node:child_process';

const now = '2026-11-08T12:00:00Z';
const baseId = 'ja-wakayama-rice-2026-11';
const fixture = name => JSON.parse(readFileSync('tests/fixtures/reviewed/' + name + '.json')).find(row => row.id === baseId);
const northernIreland = {code:'GB-NIR',ja:'北アイルランド',en:'Northern Ireland'};
const florida = {code:'US-FL',ja:'フロリダ州',en:'Florida'};
const shimane = {code:'JP-32',ja:'島根県',en:'Shimane'};

test('offline publication renders reviewed UK, US and Japanese regional terms in both languages', t => {
  const directory = mkdtempSync(join(tmpdir(),'freebietrail-country-fixture-'));
  t.after(() => rmSync(directory, {recursive:true,force:true}));
  const cases = [
    {id:'northern-ireland-only', country:'GB', rule:{scope:'only',included:[northernIreland]}, text:{ja:'北アイルランドに限定',en:'Northern Ireland only'}},
    {id:'northern-ireland-excluded', country:'GB', rule:{scope:'except',excluded:[northernIreland]}, text:{ja:'北アイルランドを除く',en:'Excluding Northern Ireland'}},
    {id:'florida-excluded', country:'US', rule:{scope:'except',excluded:[florida]}, text:{ja:'フロリダ州を除く',en:'Excluding Florida'}},
    {id:'shimane-only', country:'JP', rule:{scope:'only',included:[shimane]}, text:{ja:'島根県に限定',en:'Shimane only'}},
    {id:'shipping-only', country:null},
    {id:'already-ended', country:'GB', ended:true},
  ];
  const template = fixture('opportunities');
  const sourceTemplate = fixture('sources');
  const sources = [], rows = [];
  for (const c of cases) {
    const link = 'https://example.org/' + c.id;
    sources.push({...sourceTemplate,id:c.id,official_url:link,approved_destination:link});
    rows.push({...template,id:c.id,source_id:c.id,official_url:link,source_url:link,
      geography_source_url:link,application:{...template.application,source_url:link},
      eligibility_verified:Boolean(c.country),eligible_countries:c.country ? [c.country] : null,
      eligibility_ja:'応募条件は主催者の要項に記載。',eligibility_en:'See the organizer’s entry rules.',
      regional_terms:c.rule ? {regions:{[c.country]:c.rule}} : {},
      ...(c.ended ? {availability:'ended',ended_source_url:link,ended_checked_at:now} : {}),
    });
  }
  writeFileSync(join(directory,'sources.json'), JSON.stringify(sources));
  writeFileSync(join(directory,'opportunities.json'), JSON.stringify(rows));
  // Only the temporary directory receives pipeline and build outputs.
  for (const subdir of ['site','data']) symlinkSync(resolve(subdir),join(directory,subdir),'dir');
  const env = {...process.env,PYTHONPATH:resolve('.'),QA_NOW:now,SITE_ORIGIN:'https://freebietrail.com'};
  mkdirSync(join(directory,'var'));
  execFileSync('python3',['-c',`
from pathlib import Path
from radar.pipeline import inputs, publish, stamp
rows, sources = inputs(Path('.'))
publish(rows, sources, {}, Path('var/published.json'), Path('var/operations.sqlite'), stamp('${now}'))
`],{cwd:directory, env});
  execFileSync(process.execPath,['site/build.mjs'],{cwd:directory, env});
  const read = path => readFileSync(join(directory,'dist',path),'utf8');
  const records = JSON.parse(read('opportunities.json')).records;
  const byId = new Map(records.map(row => [row.id,row]));
  assert.ok(!byId.has('already-ended'));
  assert.equal(byId.get('shipping-only').eligibility_conditions.residence.status,'unconfirmed');
  assert.deepEqual(byId.get('shipping-only').eligibility_conditions.shipping_countries,['JP']);
  for (const lang of ['ja','en']) {
    for (const country of ['JP','US','GB']) {
      const html = read(lang + '/' + country.toLowerCase() + '/index.html');
      const cards = new Map([...html.matchAll(/<article\b[^>]*data-country-record="([^"]+)"[^>]*>[\s\S]*?<\/article>/g)].map(m=>[m[1],m[0]]));
      const expected = cases.filter(c=>c.country === country && !c.ended);
      assert.deepEqual([...cards.keys()].sort(), expected.map(c=>c.id).sort());
      for (const c of expected) {
        const record = byId.get(c.id), card = cards.get(c.id);
        const region = record.eligibility_conditions.residence.regions[country];
        assert.equal(region.scope,c.rule.scope);
        for (const key of ['included','excluded']) assert.deepEqual(region[key],c.rule[key] || []);
        assert.ok(card.includes(c.text[lang]));
        assert.ok(card.includes('href="' + record.official_url + '"'));
        const detailTerm = lang === 'ja' && country === 'JP' ? '島根県限定' : c.text[lang];
        assert.ok(read(lang + '/opportunities/' + c.id + '/index.html').includes(detailTerm));
        if (country === 'US') {
          assert.equal(region.territories,'unconfirmed');
          assert.ok(card.includes(lang === 'ja' ? '米領土：条件未確認' : 'US territories: Conditions unconfirmed'));
        }
      }
    }
  }
});
