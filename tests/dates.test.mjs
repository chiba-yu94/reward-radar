import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {date, expiration, expired, freshness, listingState, matches, timestamp} from '../site/domain.mjs';
import {copy} from '../site/locales.mjs';
import {japanDeadlineLabel, japanDaysLeft} from '../site/deadlines.mjs';

const now = timestamp('2026-11-08T12:00:00Z');
const DAY = 86400000;
test('freshness at 29d23:59:59, exactly 30d, future and invalid dates', () => {
  for (const [age,state,days] of [[0,'fresh',0],[29*DAY,'fresh',29],[30*DAY-1,'fresh',29],[30*DAY,'stale',30],[31*DAY,'stale',31],[-1,'future',null]]) {
    assert.deepEqual(freshness({last_checked_at:new Date(now-age).toISOString()}, now), {state,days});
  }
  for (const value of [null,'','invalid','2026-11-05','2026-11-05T00:00:00','2026-02-30T00:00:00Z']) {
    assert.deepEqual(freshness({last_checked_at:value}, now), {state:'unknown',days:null});
  }
});

test('recent checks override inconsistent legacy stale_at and publication timestamps', () => {
  const row = {last_checked_at:'2026-11-07T00:00:00Z',stale_at:'2020-01-01T00:00:00Z',generated_at:'2020-01-01T00:00:00Z'};
  assert.equal(freshness(row, now).state,'fresh');
});

test('explicit ISO zones agree while timezone-free and rollover dates are rejected', () => {
  assert.equal(timestamp('2026-11-08T21:00:00+09:00'),now);
  assert.equal(timestamp('2026-11-08T07:00:00-05:00'),now);
  for (const value of ['2026-02-29T00:00:00Z','2026-11-31T00:00:00Z','2026-11-08T24:00:00Z','2026-11-08T00:00:00+24:00','2026-11-08T12:00:00']) assert.ok(Number.isNaN(timestamp(value)),value);
  assert.ok(Number.isFinite(timestamp('2028-02-29T00:00:00Z')));
});

test('deadline before, at and after exact cutoff is shared by both languages', () => {
  const row={deadline:'2026-11-30T14:59:00Z'};
  const end=expiration(row);
  for (const lang of ['ja','en']) {
    assert.equal(expired(row, now),false);
    assert.equal(expired(row, end-1),false);
    assert.equal(expired(row, end),true);
    assert.equal(expired(row, end+1),true);
    assert.equal(matches({...row,required_expense:{kind:'free'}},{},lang,end),false);
  }
});

test('date-only deadline remains open throughout the final local day', () => {
  const row={deadline:'2026-11-30T14:59:59Z',deadline_date_only:true,deadline_timezone:'Asia/Tokyo'};
  assert.equal(expiration(row),timestamp('2026-11-30T15:00:00Z'));
  assert.equal(expired(row,timestamp('2026-11-30T14:59:59.999Z')),false);
  assert.equal(expired(row,timestamp('2026-11-30T15:00:00Z')),true);
  assert.match(date(row.deadline,'ja',false,row.deadline_timezone),/30日/);
  assert.match(date(row.deadline,'en',false,row.deadline_timezone),/30 Nov/);
});

test('Japan cards compare calendar dates and omit clocks whose time zone is unconfirmed', () => {
  const local = {deadline_local_datetime:'2026-12-09T17:00'};
  const day = {deadline_date:'2026-12-09', deadline_calendar_timezone:'Asia/Tokyo'};
  for (const row of [local,day]) {
    assert.equal(japanDeadlineLabel(row),'2026年12月9日');
    assert.equal(japanDaysLeft(row,Date.parse('2026-12-08T14:59:00Z')),'あと1日');
    assert.equal(japanDaysLeft(row,Date.parse('2026-12-08T15:00:00Z')),'本日締切');
    assert.equal(japanDaysLeft(row,Date.parse('2026-12-09T15:00:00Z')),'');
  }
  const exact = {deadline_at:'2026-12-09T08:00:00Z', deadline_timezone:'Asia/Tokyo'};
  assert.match(japanDeadlineLabel(exact),/17:00/);
  assert.equal(japanDaysLeft(exact,Date.parse(exact.deadline_at)), '');
  assert.equal(japanDeadlineLabel({}), '');
});

test('unknown and continuous services never expire because verification is old', () => {
  for(const deadline of [null,undefined,'','bad','2026-11-30','2026-11-30T00:00:00']) {
    const row={deadline,last_checked_at:'2020-01-01T00:00:00Z'};
    assert.equal(expired(row,now),false);
    assert.equal(listingState(row,now),'unknown');
    assert.equal(listingState({...row,availability:'ongoing'},now),'ongoing');
  }
  assert.equal(listingState({deadline:null,availability:'ended'},now),'ended');
});

test('category vocabularies and bilingual labels agree without fallback reassignment', () => {
  const taxonomy=JSON.parse(readFileSync('data/taxonomy.json'));
  for(const lang of ['ja','en']) {
    assert.deepEqual(Object.keys(copy[lang].categories).sort(),taxonomy.categories.toSorted());
    assert.deepEqual(Object.keys(copy[lang].prizes).sort(),taxonomy.prizes.toSorted());
    const names = new Intl.DisplayNames(lang,{type:'region',fallback:'none'});
    assert.ok(taxonomy.countries.every(code=>names.of(code)),lang);
  }
});

test('public deadlines preserve precision and keep local wall clocks distinct from instants', async () => {
  const {publicDeadline,deadlineExpiry,deadlineLabel} = await import('../site/deadlines.mjs');
  const exact = publicDeadline({deadline:'2027-01-01T04:59:59Z',deadline_timezone:'America/New_York'});
  assert.equal(Date.parse(exact.deadline_at),Date.parse('2026-12-31T23:59:59-05:00'));
  assert.equal(exact.deadline_timezone,'America/New_York');
  assert.match(deadlineLabel(exact,'en',now),/23:59:59/);
  const dateOnly = publicDeadline({deadline_date:'2026-11-01',deadline_calendar_timezone:'America/New_York'});
  assert.equal(dateOnly.deadline_at,null);
  assert.equal(dateOnly.deadline_timezone,null);
  assert.equal(dateOnly.deadline_timezone_status,'unconfirmed');
  assert.equal(dateOnly.deadline_time_status,'unconfirmed');
  const boundary = Date.parse('2026-11-02T05:00:00Z'); // fall DST transition
  assert.equal(deadlineExpiry(dateOnly),boundary);
  assert.match(deadlineLabel(dateOnly,'ja',boundary-1),/本日締切・時刻未確認/);
  assert.doesNotMatch(deadlineLabel(dateOnly,'ja',boundary),/本日締切|23:59/);
  assert.equal(expired(dateOnly,boundary),true);

  const local = publicDeadline({deadline_local_datetime:'2027-01-04T12:00'});
  assert.equal(local.deadline_local_datetime,'2027-01-04T12:00');
  assert.equal(local.deadline_at,null);
  assert.equal(local.deadline_timezone,null);
  assert.equal(local.deadline_timezone_status,'unconfirmed');
  assert.match(deadlineLabel(local,'en',now),/2027-01-04 12:00 \(time zone unconfirmed\)/);
  assert.equal(publicDeadline({deadline:'2026-11-08T14:59:00Z'}).deadline_at,null);
  const legacy = publicDeadline({deadline:'2026-11-30T14:59:59Z',deadline_timezone:'Asia/Tokyo',deadline_date_only:true});
  assert.equal(legacy.deadline_date,'2026-11-30');
  assert.doesNotMatch(JSON.stringify(legacy),/14:59|23:59/);
});

const domestic = {category:'sweepstakes',deadline_date:'2026-12-31',eligible_countries:['JP'],eligibility_verified:true};
const midnight = Date.parse('2026-12-31T15:00:00Z');

test('Japan-only date rollover and localized labels agree at midnight JST', async () => {
  const {publicDeadline,deadlineLabel} = await import('../site/deadlines.mjs');
  for (const row of [domestic, {category:'sweepstakes',deadline_date:domestic.deadline_date,
    eligibility_conditions:{residence:{status:'verified',countries:['JP']}}}]) {
    const d = publicDeadline(row);
    assert.equal(d.deadline_calendar_timezone,'Asia/Tokyo');
    assert.equal(d.deadline_at,null);
    assert.equal(d.deadline_timezone_status,'unconfirmed');
    assert.equal(expiration(row),midnight);
    assert.equal(expired(row,midnight-1000),false);
    assert.equal(expired(row,midnight),true);
    assert.equal(japanDaysLeft(row,midnight-DAY-1),'あと1日');
    assert.equal(japanDaysLeft(row,midnight-1),'本日締切');
    assert.equal(japanDaysLeft(row,midnight),'');
    for (const [lang,phrase] of [['ja',/本日締切/],['en',/closes today/]]) {
      assert.match(deadlineLabel(row,lang,midnight-1),phrase);
      assert.doesNotMatch(deadlineLabel(row,lang,midnight),phrase);
    }
  }
});

test('other scopes retain UTC-12 and explicit zones and instants take priority', () => {
  const last = Date.parse('2027-01-01T12:00:00Z');
  for (const countries of [null,['US'],['JP','US'],'worldwide']) {
    const row = {...domestic,eligible_countries:countries,eligibility_verified:!!countries};
    assert.equal(expiration(row),last);
    assert.equal(expired(row,last-1),false);
    assert.equal(expired(row,last),true);
  }
  assert.equal(expiration({...domestic,deadline_calendar_timezone:'America/New_York'}),Date.parse('2027-01-01T05:00:00Z'));
  assert.equal(expiration({...domestic,deadline_date:null,deadline_at:'2026-12-31T08:00:00Z',deadline_timezone:'Asia/Tokyo'}),midnight-7*3600000);
});

test('reviewed domestic wall clocks retire by calendar without inventing an instant', async () => {
  const {publicDeadline} = await import('../site/deadlines.mjs');
  const row = {...domestic,deadline_date:null,deadline_local_datetime:'2026-12-31T17:00',
    required_expense:{kind:'free'},language:'ja',eligible_countries:null,eligibility_verified:false,
    verification_status:'verified',published_status:'approved',domestic_audience_ja:{organizer_country:'JP',basis:'国内向け'}};
  assert.equal(expiration(row),midnight);
  assert.equal(publicDeadline(row).deadline_at,null);
  assert.equal(publicDeadline(row).deadline_timezone,null);
  assert.equal(publicDeadline(row).deadline_local_datetime,row.deadline_local_datetime);
  assert.equal(expiration({...row,deadline_local_datetime:null,deadline_date:domestic.deadline_date}),midnight);
  for (const override of [{domestic_audience_ja:null},{excluded_countries:['JP']},{published_status:'pending'}]) {
    assert.equal(expiration({...row,...override}),Date.parse('2027-01-01T12:00:00Z'));
  }
});

test('Worker retires the domestic round at midnight even when serving a previous build', async () => {
  const {default:worker} = await import('../site/worker.mjs');
  const records = [{...domestic,id:'jp',round_id:'winter'},{...domestic,id:'us',eligible_countries:['US']}];
  for (const at of [midnight-1000,midnight]) {
    const response = await worker.fetch(new Request('http://localhost/opportunities.json'), {
      LOCAL_QA_NOW:new Date(at).toISOString(), ASSETS:{fetch:()=>Response.json({records})},
    });
    const data = await response.json();
    assert.deepEqual(data.records.map(r=>r.id),at < midnight ? ['jp','us'] : ['us']);
    assert.deepEqual(data.ended_rounds,at < midnight ? [] : [{id:'jp',round_id:'winter'}]);
  }
});
