import {readFileSync} from 'node:fs';
import {verifiedJapanGiveaway, timestamp} from '../site/domain.mjs';

// Run after a candidate build: node tools/review-inventory.mjs dist/opportunities.json
// Show current inventory and 14 end-of-day snapshots with no new listings or rechecks.
// Five is an internal editorial target, not an AdSense policy or an approval prediction.
const [file = 'dist/opportunities.json', asOf = new Date().toISOString()] = process.argv.slice(2);
const start = timestamp(asOf);
if (!Number.isFinite(start)) throw new Error('Supply a timestamp with a timezone.');
const {records} = JSON.parse(readFileSync(file, 'utf8'));
if (!Array.isArray(records)) throw new Error('Expected a generated opportunities catalog.');
const eligible = records.filter(row => row.entry.registration === 'none' && !row.affiliate_url);
const observations = when => eligible.filter(row => verifiedJapanGiveaway(row, when)).map(row => row.id).sort();
const jst = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Tokyo', year:'numeric', month:'2-digit', day:'2-digit'});
const lastSecond = Date.parse(jst.format(start) + 'T23:59:59+09:00');
const days = Array.from({length:14},(_,i) => {
  const when = lastSecond + i * 86_400_000;
  return {date:jst.format(when), time:'23:59:59 JST', listings:observations(when)};
});
const internalTarget = 5;
console.log(JSON.stringify({
  as_of:asOf, current:observations(start), internal_target:internalTarget,
  first_day_below_target:days.find(day => day.listings.length < internalTarget)?.date ?? null,
  days,
}, null, 2));
