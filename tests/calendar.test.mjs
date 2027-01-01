import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {calendarEvent} from '../site/calendar.mjs';

const opportunities = JSON.parse(readFileSync('data/opportunities.json','utf8'));
const rice = opportunities.find(row => row.id === 'ja-wakayama-rice-2026-11');
const now = Date.parse('2026-11-25T06:00:00Z');
const make = (row, scope, lang = 'ja', zone = row.deadline_timezone, at = now) =>
  calendarEvent(row,{scope,lang,zone,title:'締切、漢字\\テスト; a,b\n' + '長'.repeat(32),
    now:at,detailUrl:`https://freebietrail.com/${lang}/${scope}/${row.id}/`});
const unfold = body => body.replace(/\r\n /g,'');

test('a confirmed JST deadline has an exact UTC instant and one bilingual UID', () => {
  const exact = {id:'confirmed',deadline_at:'2026-12-25T23:59:00+09:00',deadline_timezone:'Asia/Tokyo',last_checked_at:'2026-11-25T03:31:13Z'};
  const ja = make(exact,'quests','ja');
  const en = make(exact,'quests','en');
  assert.match(ja,/DTSTART:20261225T145900Z\r\n/);
  assert.match(ja,/DTSTAMP:20261125T033113Z\r\n/);
  assert.equal(ja.match(/UID:.+/)[0],en.match(/UID:.+/)[0]);
  assert.match(unfold(ja),/URL:https:\/\/freebietrail\.com\/ja\/quests\/confirmed\//);
  assert.match(unfold(en),/URL:https:\/\/freebietrail\.com\/en\/quests\/confirmed\//);
  assert.match(unfold(ja),/SUMMARY:締切、漢字\\\\テスト\\; a\\,b\\n/);
  assert.ok(ja.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
  assert.doesNotMatch(ja,/VALARM|^DTEND:/m);
});

test('Wakayama date-only deadline uses an exclusive next-day end with no invented time', () => {
  const result = make(rice,'opportunities');
  assert.match(result,/DTSTART;VALUE=DATE:20261130\r\nDTEND;VALUE=DATE:20261201\r\n/);
  assert.doesNotMatch(result,/DTSTART:/);
  assert.equal(make(rice,'opportunities','ja',rice.deadline_timezone,Date.parse('2026-11-30T15:00:00Z')),null);
});

test('calendar omits unknown, expired, stale or unzoned deadlines; foreign timed displays include JST', () => {
  assert.equal(make({...rice,deadline_date:null,deadline:null},'opportunities'),null);
  assert.equal(make({...rice,availability:'ended'},'opportunities'),null);
  assert.equal(make({...rice,last_checked_at:'2026-10-01T00:00:00Z'},'opportunities'),null);
  const unzoned = {...rice,deadline_calendar_timezone:null,deadline_timezone:null};
  assert.equal(make({...unzoned,eligible_countries:['US']},'opportunities'),null);
  assert.equal(make(unzoned,'opportunities'),make(rice,'opportunities'));
  assert.equal(make({...unzoned,deadline_date:null,deadline_local_datetime:'2026-11-30T17:00'},'opportunities'),null);
  const london = opportunities.find(row => row.id === 'penguin-white-company-calendar-2026');
  const event = make(london,'opportunities','en');
  assert.match(event,/DTSTART:20261128T235900Z/);
  assert.match(unfold(event),/Europe\/London.*08:59.*\(JST\)/);
});
