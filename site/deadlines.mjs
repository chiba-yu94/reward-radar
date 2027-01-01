import {inferredJapanAudience, listingConditions} from './conditions.mjs';

// A wall clock without an official zone is never parsed as an instant.
const dayFormatters = new Map();
const dayBoundaries = new Map();
export function localDay(at,zone) {
  if (!dayFormatters.has(zone)) dayFormatters.set(zone,new Intl.DateTimeFormat('sv-SE',{
    timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
  }));
  return dayFormatters.get(zone).format(at);
}

function japanCalendar(row) {
  if (row.category !== 'sweepstakes') return null;
  const residence = row.eligibility_conditions?.residence;
  const countries = residence ? residence.countries : row.eligible_countries;
  if (countries != null) {
    const verified = residence ? residence.status === 'verified' : row.eligibility_verified;
    return verified && Array.isArray(countries) && countries.length === 1 && countries[0] === 'JP'
      ? 'Asia/Tokyo' : null;
  }
  if (!row.domestic_audience_ja) return null;
  // The build filters raw rows before the catalog adds structured residence terms.
  const record = residence ? row : {...row, eligibility_conditions:listingConditions(row)};
  return inferredJapanAudience(record) ? 'Asia/Tokyo' : null;
}

export function publicDeadline(row) {
  const zone = row.deadline_timezone || null;
  const legacy = row.deadline;
  const at = zone && !row.deadline_date_only && !row.deadline_date && !row.deadline_local_datetime
    ? row.deadline_at || legacy || null : null;
  const local = row.deadline_local_datetime || null;
  const day = row.deadline_date || (row.deadline_date_only && legacy && zone ? localDay(Date.parse(legacy),zone) : null);
  // In older snapshots the timezone beside a date-only sentinel was used to find the publisher's day.
  const officialZone = row.deadline_date_only && legacy && !row.deadline_date ? null : zone;
  return {
    deadline_at:at, deadline_date:day, deadline_local_datetime:local, deadline_timezone:officialZone,
    deadline_calendar_timezone:day || local ? row.deadline_calendar_timezone || zone || japanCalendar(row) : null,
    deadline_time_status:at || local ? 'confirmed' : 'unconfirmed',
    deadline_timezone_status:officialZone ? 'confirmed' : 'unconfirmed',
  };
}

export function deadlineDay(row) {
  const d = publicDeadline(row);
  return d.deadline_date || d.deadline_local_datetime?.slice(0,10) ||
    (d.deadline_at && localDay(Date.parse(d.deadline_at),d.deadline_timezone));
}

// Find the first instant after the source's calendar day, including DST transitions.
// Without a rollover calendar we can establish only the day has passed everywhere (UTC-12).
export function deadlineExpiry(row) {
  const d = publicDeadline(row);
  const day = d.deadline_date || d.deadline_local_datetime?.slice(0,10);
  if (!day) {
    const exact = Date.parse(d.deadline_at);
    return Number.isFinite(exact) ? exact : Infinity;
  }
  const next = Date.parse(day + 'T00:00:00Z') + 86_400_000;
  if (!d.deadline_calendar_timezone) return next + 12 * 3_600_000;
  const key = d.deadline_calendar_timezone + '/' + day;
  if (dayBoundaries.has(key)) return dayBoundaries.get(key);
  let low = next - 15 * 3_600_000, high = next + 13 * 3_600_000;
  while (high - low > 1) {
    const mid = low + Math.floor((high-low)/2);
    if (localDay(mid,d.deadline_calendar_timezone) <= day) low = mid;
    else high = mid;
  }
  if (dayBoundaries.size >= 256) dayBoundaries.clear();
  dayBoundaries.set(key,high);
  return high;
}

export function deadlineLabel(row,lang,now) {
  const d = publicDeadline(row);
  const locale = lang === 'ja' ? 'ja-JP' : 'en-GB';
  const options = {year:'numeric',month:'short',day:'numeric'};
  if (d.deadline_at) return new Intl.DateTimeFormat(locale,{...options,timeZone:d.deadline_timezone,
    hour:'2-digit',minute:'2-digit',...(Number(d.deadline_at.slice(17,19)) ? {second:'2-digit'} : {}),
    hourCycle:'h23',timeZoneName:'short',
  }).format(Date.parse(d.deadline_at));
  if (d.deadline_local_datetime) {
    return d.deadline_local_datetime.replace('T',' ') + (lang === 'ja' ? '（タイムゾーン未確認）' : ' (time zone unconfirmed)');
  }
  if (!d.deadline_date) return '';
  const today = d.deadline_calendar_timezone && localDay(now,d.deadline_calendar_timezone) === d.deadline_date;
  const label = new Intl.DateTimeFormat(locale,{...options,timeZone:'UTC'}).format(Date.parse(d.deadline_date+'T00:00:00Z'));
  if (lang === 'ja') return label + (today ? '（本日締切・時刻未確認）' : '（時刻未確認）');
  return label + (today ? ' (closes today; time unconfirmed)' : ' (time unconfirmed)');
}

// A Japan-facing list compares calendar days. A wall clock without a zone
// stays on the detail page where its precision can be explained.
export function japanDeadlineLabel(row) {
  const d = publicDeadline(row);
  if (d.deadline_at) return deadlineLabel(d, 'ja');
  const day = deadlineDay(d);
  if (!day) return '';
  return new Intl.DateTimeFormat('ja-JP', {dateStyle:'long', timeZone:'UTC'})
    .format(Date.parse(day + 'T00:00:00Z'));
}

export function japanRemainingDays(row, now) {
  const day = deadlineDay(row);
  if (!day || Date.parse(row.deadline_at) <= now) return NaN;
  const today = localDay(now, row.deadline_calendar_timezone || row.deadline_timezone || 'Asia/Tokyo');
  return (Date.parse(day + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86_400_000;
}

export function japanDaysLeft(row, now) {
  const days = japanRemainingDays(row, now);
  if (!Number.isFinite(days) || days < 0) return '';
  return days === 0 ? '本日締切' : 'あと' + days + '日';
}
