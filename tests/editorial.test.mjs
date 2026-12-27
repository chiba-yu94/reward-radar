import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import test from 'node:test';
import {publicEditorial} from '../site/editorial.mjs';
import {fixtureBounty} from './fixtures/bounty-approval.mjs';
import {updateDates} from '../site/status.mjs';

const checked = '2026-11-08T12:00:00Z';
const deadline = '2026-11-08T14:59:59Z';
const cutoff = Date.parse('2026-11-08T15:00:00Z');
const source = 'https://example.invalid/rules';
const quest = {
  id:'sample', status:'approved', type:'design', deadline, deadline_date_only:true,
  last_checked_at:checked, official_url:source,
  review:{accepting:true,japan_eligible:true,no_upfront_cost:true,payment_verified:true,evidence_url:source},
  reward:{kind:'prize',amount:10000,currency:'JPY'},
  copy:{ja:{title:'検証用の作品募集',description:'作品募集のテストデータ。',task:'作品を提出',eligibility:'国内在住者',
    expenses:'応募時の費用なし',reward_terms:'審査で選ばれた1名',payment:'銀行振込',organizer:'検証用の主催者'}},
};

test('quest gates require reviewed evidence, a supported reward, and a fresh open window', () => {
  const select = (row, at = cutoff - 1) => publicEditorial({quests:[row],guides:[]},at).quests;
  assert.deepEqual(select(quest).map(row => row.id),['sample']);
  assert.deepEqual(select(quest,cutoff),[]);
  assert.deepEqual(select({...quest,deadline:'2026-12-31T14:59:59Z'},Date.parse(checked) + 30 * 86_400_000),[]);
  assert.deepEqual(select(quest,Date.parse(checked) - 1),[]);
  assert.deepEqual(select({...quest,status:'candidate',review:null}),[]);
  assert.deepEqual(select({...quest,status:'closed'}),[]);
  for (const key of ['accepting','japan_eligible','no_upfront_cost','payment_verified']) {
    assert.throws(() => select({...quest,review:{...quest.review,[key]:false}}),/Invalid editorial data/);
  }
  for (const value of [null, undefined, 'unknown']) {
    assert.throws(() => select({...quest,review:{...quest.review,japan_eligible:value}}),/Invalid editorial data/);
  }
  assert.equal(select({...quest,review:{...quest.review,japan_eligible:'not-stated'}})[0].id,'sample');
  assert.throws(() => select({...quest,deadline:null}),/open period/);
  assert.throws(() => select({...quest,official_url:'javascript:alert(1)'}),/source/);
  assert.throws(() => select({...quest,type:'user-test'}),/task or reward/);
  for (const [type, kind] of [['user-test','completion'],['writing','selection']]) {
    assert.equal(select({...quest,type,reward:{...quest.reward,kind}})[0].reward.kind,kind);
  }
});

test('skill bounty approvals require verified free and safe entry, country, conditions and payout', () => {
  const now = Date.parse(fixtureBounty.last_checked_at);
  const select = row => publicEditorial({quests:[row],guides:[]},now).quests;
  assert.equal(select(fixtureBounty).length,1);
  assert.deepEqual(select({...fixtureBounty,status:'candidate'}),[]);
  const review = fixtureBounty.review;
  for (const key of ['japan_eligible','no_upfront_cost','payment_verified','safe_non_security']) {
    assert.throws(() => select({...fixtureBounty,review:{...review,[key]:false}}),/Invalid editorial data/);
  }
  for (const [key,value] of [['ai','unknown'],['sns',null],['eligible_countries',[]],
    ['free',false],['entry_method',''],['payment_method',''],['requirements',[]]]) {
    assert.throws(() => select({...fixtureBounty,conditions:{...fixtureBounty.conditions,[key]:value}}),/skill bounty/);
  }
  assert.throws(() => select({...fixtureBounty,deadline_timezone:null}),/skill bounty/);
});

test('cached quest pages hide official actions at the cutoff', () => {
  const notice = {hidden:true};
  const ended = {hidden:true,dataset:{questEndedNotice:new Date(cutoff).toISOString()}};
  const quest = {dataset:{expiring:new Date(cutoff).toISOString(),expireWhenStale:checked},
    hasAttribute:key => ['data-expire-when-stale','data-quest-listing'].includes(key),
    nextElementSibling:notice};
  const root = {querySelectorAll:selector => selector === '[data-record], [data-expiring]' ? [quest] : [],querySelector:selector => selector === '[data-quest-ended-notice]' ? ended : null};
  updateDates(root,cutoff - 1,'en');
  assert.deepEqual([quest.hidden,notice.hidden,ended.hidden],[false,true,true]);
  updateDates(root,cutoff,'en');
  assert.deepEqual([quest.hidden,notice.hidden,ended.hidden],[true,true,false]);
});

test('build applies the closed listing and guide publication rules', () => {
  const folder = mkdtempSync(join(tmpdir(),'reward-radar-editorial-'));
  const canon = 'https://freebietrail.com';
  const read = path => readFileSync(join(folder,'dist',path),'utf8');
  const exists = path => existsSync(join(folder,'dist',path));
  const build = at => execFileSync(process.execPath,[resolve('site/build.mjs')],{cwd:folder,stdio:'pipe',
    env:{...process.env,SITE_ORIGIN:canon,QA_NOW:new Date(at).toISOString()}});
  try {
    mkdirSync(join(folder,'data'));
    mkdirSync(join(folder,'var'));
    symlinkSync(resolve('site'),join(folder,'site'));
    copyFileSync('data/taxonomy.json',join(folder,'data/taxonomy.json'));
    writeFileSync(join(folder,'data/opportunities.json'),'[]');
    copyFileSync('data/rss-publications.json',join(folder,'data/rss-publications.json'));
    execFileSync('python3',['-c',`
from pathlib import Path
from sys import argv
from radar.pipeline import inputs, publish, stamp
rows, sources = inputs(Path('tests/fixtures/reviewed'))
folder = Path(argv[1]) / 'var'
publish(rows, sources, {}, folder / 'published.json', folder / 'operations.sqlite', stamp('2026-11-08T12:00:00Z'))
`,folder]);
    const content = JSON.parse(readFileSync('data/editorial.json','utf8'));
    content.quests.push(quest);
    content.guides = content.guides.filter(entry => entry.status === 'draft');
    content.guides.push({id:'private-draft',status:'draft'});
    writeFileSync(join(folder,'data/editorial.json'),JSON.stringify(content));
    build(cutoff - 1);
    const questPath = 'ja/opportunities/sample/index.html';
    assert.match(read(questPath),/入賞者のみ賞金 · 10,000円.*銀行振込/s);
    assert.ok(!read(questPath).includes('href="/ja/guides/"'));
    assert.ok(read('ja/opportunities/index.html').includes('href="/ja/opportunities/sample/"'));
    assert.doesNotMatch(read(questPath),/rel="alternate"|hreflang="en"/);
    assert.doesNotMatch(read(questPath), /<header class="masthead">[^]*?class="language"[^]*?<\/header>/);
    assert.equal(exists('en/opportunities/sample/index.html'),false);
    assert.doesNotMatch(read('en/opportunities/index.html'),/opportunities\/sample\//);
    assert.ok(!exists('ja/quests/index.html'));
    assert.ok(!exists('ja/quests/sample/index.html'));
    const redirects = read('_redirects');
    assert.match(redirects,/\/ja\/quests\/ \/ja\/opportunities\/ 301/);
    assert.match(redirects,/\/en\/quests\/ \/en\/opportunities\/ 301/);
    assert.match(redirects,/\/ja\/quests\/sample\/ \/ja\/opportunities\/sample\/ 301/);
    assert.doesNotMatch(redirects,/\/en\/quests\/sample|korezo-yamanashi-2026/);
    const guide = 'guides/before-entering-a-creative-contest/';
    for (const lang of ['ja','en']) {
      assert.equal(exists(lang + '/' + guide + 'index.html'),false);
      assert.equal(exists(lang + '/guides/index.html'),false);
      assert.ok(!read(lang + '/index.html').includes('href="/' + lang + '/guides/"'));
      assert.ok(!read(lang + '/opportunities/index.html').includes('href="/' + lang + '/guides/"'));
    }
    assert.match(read('sitemap.xml'),/<loc>https:\/\/freebietrail\.com\/ja\/opportunities\/sample\/<\/loc><\/url>/);
    assert.doesNotMatch(read('sitemap.xml'),/\/en\/quests\/|\/guides\/|korezo-yamanashi-2026|private-draft/);
    assert.equal(exists('ja/guides/private-draft/index.html'),false);
    assert.doesNotMatch(read('ja/opportunities/index.html'),/korezo-yamanashi-2026/);
    build(cutoff);
    assert.ok(exists(questPath));
    assert.match(read(questPath),/募集終了/);
    assert.doesNotMatch(read(questPath),/data-quest-listing|deadline\.ics/);
    assert.match(read(questPath),/noindex, follow/);
    assert.match(read('_redirects'),/\/ja\/quests\/sample\/deadline\.ics \/ja\/opportunities\/sample\/ 301/);
    assert.match(read('ja/opportunities/index.html').split('data-archive-list>')[1],/opportunities\/sample\//);
    assert.doesNotMatch(read('ja/opportunities/index.html').split('data-archive')[0],/opportunities\/sample/);
    assert.doesNotMatch(read('sitemap.xml'),/\/quests\//);

    const newQuest = content.quests.find(entry => entry.id === 'hacktale-award-2027');
    const path = 'opportunities/hacktale-award-2027/';
    const liveAt = Date.parse('2026-11-23T09:00:00Z');
    build(liveAt);
    assert.match(read('ja/' + path + 'index.html'),/現物の搬入・郵送は不要.*入賞者のみ賞金.*ライセンス契約を締結.*指定した口座へ振込/s);
    assert.match(read('en/' + path + 'index.html'),/no physical delivery or mailing.*Prize for winners only.*sign a production license agreement.*Bank transfer/s);
    for (const [lang, alternate, genre] of [
      ['ja','en','ゲーム企画・制作'], ['en','ja','Game design and creation'],
    ]) {
      const localized = lang + '/' + path;
      const html = read(localized + 'index.html');
      assert.ok(html.includes('href="' + newQuest.official_url + '"'));
      assert.ok(html.includes('rel="canonical" href="' + canon + '/' + localized + '"'));
      assert.ok(html.includes('hreflang="' + alternate + '" href="' + canon + '/' + alternate + '/' + path + '"'));
      const board = read(lang + '/opportunities/index.html');
      assert.ok(board.includes('href="/' + localized + '"'));
      assert.ok(board.includes(`<option value="game-design">${genre}</option>`));
      assert.match(board,/data-editorial="[^"<>]*&quot;category&quot;:&quot;game-design&quot;/);
      assert.ok(html.includes('<dd>' + genre + '</dd>'));
      assert.ok(read('sitemap.xml').includes('<loc>' + canon + '/' + localized + '</loc>'));
      assert.ok(exists(lang + '/opportunities/life-design-art-2026/index.html'));
      assert.equal(exists(lang + '/' + guide + 'index.html'),false);
    }

    const timee = content.quests.find(entry => entry.id === 'timee-note-work-contest-2026');
    const timeePath = 'opportunities/' + timee.id + '/';
    assert.equal(exists('ja/' + timeePath + 'index.html'),false);
    build(Date.parse('2026-11-25T04:00:00Z'));
    for (const [lang, alternate, notice] of [
      ['ja','en','居住条件は未確認'],
      ['en','ja','Residency eligibility unconfirmed'],
    ]) {
      const base = lang + '/';
      const board = read(base + 'opportunities/index.html');
      const detail = read(base + timeePath + 'index.html');
      const feed = read(base + 'feed.xml');
      assert.equal(read(base + 'index.html').includes('href="/' + base + 'opportunities/"'), lang === 'en');
      assert.ok(board.includes('href="/' + base + timeePath + '"'));
      assert.equal(board.split(notice).length,2);
      assert.ok(detail.includes(notice));
      assert.ok(detail.includes('href="https://note.com/info/n/n3cd095e43966"'));
      assert.ok(detail.includes('hreflang="' + alternate + '" href="' + canon + '/' + alternate + '/' + timeePath + '"'));
      assert.ok(detail.includes('datetime="2026-12-25T23:59"'));
      assert.equal(exists(base + timeePath + 'deadline.ics'),false);
      assert.ok(read('_redirects').includes('/' + base + 'quests/' + timee.id + '/deadline.ics /' + base + timeePath + ' 301'));
      assert.ok(feed.includes('<guid isPermaLink="false">urn:freebietrail:' + lang + ':quests/' + timee.id + '</guid>'));
      assert.match(detail,/23:59(?:（タイムゾーン未確認）| \(time zone unconfirmed\))/);
      assert.ok(detail.includes('#あの日の仕事をきっかけに'));
      assert.match(detail,/Amazon\.co\.jp/);
      assert.ok(read('sitemap.xml').includes('<loc>' + canon + '/' + base + timeePath + '</loc>'));
      assert.ok(!read(base + 'sweepstakes/index.html').includes(timee.id));
      assert.match(feed,/<pubDate>Wed, 25 Nov 2026 03:35:54 GMT<\/pubDate>/);
      assert.ok(feed.includes('<link>' + canon + '/' + base + timeePath + '</link>'));
      assert.doesNotMatch(feed,/korezo-yamanashi-2026|published-result-fixture|freecash/);
    }
    // A review close to the deadline keeps the test focused on expiration.
    timee.last_checked_at = '2026-12-24T12:00:00Z';
    writeFileSync(join(folder,'data/editorial.json'),JSON.stringify(content));
    const timeeCutoff = Date.parse('2026-12-26T12:00:00Z');
    build(timeeCutoff - 1);
    assert.ok(exists('ja/' + timeePath + 'index.html'));
    assert.ok(exists('en/' + timeePath + 'index.html'));
    build(timeeCutoff);
    for (const lang of ['ja','en']) {
      assert.ok(exists(lang + '/' + timeePath + 'index.html'));
      assert.match(read(lang + '/' + timeePath + 'index.html'),/data-quest-ended-notice[^>]*>(募集終了|Entries closed)/);
      assert.doesNotMatch(read(lang + '/' + timeePath + 'index.html'),/data-quest-listing|deadline\.ics/);
      assert.ok(read(lang + '/' + timeePath + 'index.html').includes('href="https://note.com/info/n/n3cd095e43966"'));
      assert.equal(exists(lang + '/' + timeePath + 'deadline.ics'),false);
      assert.ok(!read(lang + '/opportunities/index.html').split('data-archive')[0].includes(timeePath));
      assert.ok(!read(lang + '/feed.xml').includes(timeePath));
    }
    assert.ok(!read('sitemap.xml').includes(timeePath));

    const challengePath = 'opportunities/cognizant-open-agentic-web-2027/';
    build(Date.parse('2026-12-09T01:00:00Z'));
    const challenge = JSON.parse(read('opportunities.json')).records.find(row => row.id === 'cognizant-open-agentic-web-2027');
    assert.equal(challenge.eligibility_conditions.social_media.required,true);
    assert.equal(challenge.availability,'accepting');
    assert.equal(Date.parse(challenge.deadline_at),Date.parse('2027-01-12T01:00:00+09:00'));
    for (const [lang,task,social] of [
      ['ja',/YouTubeに公開設定でアップロード/,/<dt>SNS<\/dt><dd>必要<\/dd>/],
      ['en',/YouTube as a public video/,/<dt>Social media<\/dt><dd>Required<\/dd>/],
    ]) {
      const localized = lang + '/' + challengePath;
      const html = read(localized + 'index.html');
      assert.match(html,task);
      assert.match(html,social);
      assert.match(html,/data-quest-ended-notice="[^"]+" hidden/);
      assert.match(html,/data-quest-closed hidden/);
      assert.match(html,/data-quest-listing><p><a href="https:\/\/cognizant-agenticweb\.devpost\.com\/"/);
      assert.ok(read('sitemap.xml').includes('<loc>' + canon + '/' + localized + '</loc>'));
      assert.ok(read(lang + '/opportunities/index.html').split('data-archive')[0].includes(localized));
      assert.equal(read(lang + '/recent/index.html').includes(localized),lang === 'en');
    }

    build(Date.parse('2027-01-02T00:00:00Z'));
    for (const lang of ['ja','en']) {
      const stale = read(lang + '/' + path + 'index.html');
      assert.match(stale,/noindex, follow/);
      assert.doesNotMatch(stale,/data-quest-listing|deadline\.ics/);
      assert.ok(!read(lang + '/opportunities/index.html').includes(path));
      assert.ok(read('_redirects').includes('/' + lang + '/quests/' + newQuest.id + '/ /' + lang + '/' + path + ' 301'));
    }

    const timedCutoff = Date.parse('2027-03-01T12:00:00Z');
    // Recheck in the fixture so the deadline, independent of review freshness, controls removal.
    newQuest.last_checked_at = '2027-02-27T00:00:00Z';
    writeFileSync(join(folder,'data/editorial.json'),JSON.stringify(content));
    build(timedCutoff - 1);
    assert.ok(exists('ja/' + path + 'index.html'));
    assert.ok(exists('en/' + path + 'index.html'));
    build(timedCutoff);
    for (const lang of ['ja','en']) {
      assert.ok(exists(lang + '/' + path + 'index.html'));
      assert.ok(!read(lang + '/opportunities/index.html').split('data-archive')[0].includes(path));
    }
    assert.ok(!read('sitemap.xml').includes(path));

    const guideEntry = content.guides.find(entry => entry.id === 'before-entering-a-creative-contest');
    guideEntry.status = 'approved';
    timee.status = 'closed';
    timee.review.accepting = false;
    timee.last_checked_at = '2026-11-25T03:31:13Z';
    writeFileSync(join(folder,'data/editorial.json'),JSON.stringify(content));
    build(Date.parse('2026-11-27T01:05:00Z'));
    for (const lang of ['ja','en']) {
      const main = read(lang + '/opportunities/index.html');
      assert.ok(main.includes('href="/' + lang + '/guides/"'));
      assert.ok(read(lang + '/' + guide + 'index.html').includes(lang === 'ja' ? 'href="/ja/sweepstakes/"' : 'href="/en/opportunities/"'));
      assert.ok(!main.split('data-archive')[0].includes(timeePath));
      assert.match(read(lang + '/' + timeePath + 'index.html'),/<p class="notice">(募集終了|Entries closed)<\/p>/);
      assert.doesNotMatch(read(lang + '/' + timeePath + 'index.html'),/data-quest-listing|deadline\.ics/);
    }

    const study = JSON.parse(readFileSync('data/editorial.json','utf8')).guides[0];
    assert.equal(study.id,'giveaway-social-media-review-2026-12');
    content.guides.unshift(study);
    writeFileSync(join(folder,'data/editorial.json'),JSON.stringify(content));
    build(Date.parse('2026-12-13T04:30:00Z'));
    for (const lang of ['ja','en']) {
      const studyPath = lang + '/guides/' + study.id + '/';
      const published = read(studyPath + 'index.html');
      assert.match(published,/<caption>[^<]+<\/caption>[\s\S]+<td>5<\/td><td>31<\/td><td>6<\/td><td>42<\/td>/);
      assert.ok(published.includes('href="https://www.calbee.co.jp/jagabee/hokkoricampaign/"'));
      assert.ok(published.includes('rel="canonical" href="' + canon + '/' + studyPath + '"'));
      const other = lang === 'ja' ? 'en' : 'ja';
      assert.ok(published.includes('hreflang="' + other + '" href="' + canon + '/' + other + '/guides/' + study.id + '/"'));
      assert.ok(read(lang + '/index.html').includes('href="/' + studyPath + '"'));
      assert.ok(read(lang + '/guides/index.html').includes('href="/' + studyPath + '"'));
      assert.ok(read('sitemap.xml').includes(canon + '/' + studyPath));
    }

    const sampleGuide = {...guideEntry,id:'invalid-guide'};
    const image = {file:'sample.jpg',width:1200,height:720,alt:{ja:'応募用紙',en:'An entry form'}};
    for (const [changes, message] of [
      [{image:{...image,alt:{ja:image.alt.ja}}}, /Japanese and English alt text/],
      [{image:{...image,alt:{en:image.alt.en}}}, /Japanese and English alt text/],
      [{source_url:undefined}, /source, date or sections/],
    ]) {
      const invalid = {...content,guides:[...content.guides,{...sampleGuide,...changes}]};
      writeFileSync(join(folder,'data/editorial.json'),JSON.stringify(invalid));
      assert.throws(() => build(Date.parse('2026-11-27T01:05:00Z')), error =>
        error.status !== 0 && /Invalid editorial data: invalid-guide/.test(error.stderr) && message.test(error.stderr));
    }
  } finally {
    rmSync(folder,{recursive:true,force:true});
  }
});

test('capacity-limited tournaments retain review and freshness checks without a calendar cutoff', () => {
  const row = {...fixtureBounty, deadline:null, deadline_timezone:null, registration_capacity:16,
    conditions:{...fixtureBounty.conditions, ai:null}};
  const now = Date.parse(row.last_checked_at);
  const select = (entry, at = now) => publicEditorial({quests:[entry],guides:[]},at).quests;
  assert.equal(select(row).length,1);
  assert.equal(select(row,now + 30 * 86_400_000).length,0);
  for (const registration_capacity of [undefined,0,-1,1.5,'16']) {
    assert.throws(() => select({...row,registration_capacity}),/open period/);
  }
  assert.throws(() => select({...fixtureBounty,registration_capacity:16}),/open period/);
  assert.throws(() => select({...row,review:{...row.review,accepting:false}}),/open period/);
  assert.throws(() => select({...row,review:{...row.review,safe_non_security:false}}),/skill bounty/);
  assert.throws(() => select({...row,type:'design'}),/open period/);
});
