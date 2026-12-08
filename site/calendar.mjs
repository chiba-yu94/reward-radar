import {deadlineLabel, publicDeadline} from './deadlines.mjs';
import {date, expired, freshness, timestamp} from './domain.mjs';

const utc = value => new Date(value).toISOString().replace(/[-:]/g,'').replace('.000','');
const escaped = value => value.replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/[;,]/g,'\\$&');

function fold(line) {
  let result = '';
  let bytes = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (bytes + size > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += char;
    bytes += size;
  }
  return result;
}

export function calendarEvent(row, {scope, lang, title, detailUrl, now}) {
  const d = publicDeadline(row);
  const checked = timestamp(row.last_checked_at);
  if ((!d.deadline_at && !(d.deadline_date && d.deadline_calendar_timezone)) ||
      expired(row,now) || freshness(row,now).state !== 'fresh') return null;
  const description = [deadlineLabel(d,lang,now) + (d.deadline_at ? ' (' + d.deadline_timezone + ')' : '')];
  let dates;
  if (d.deadline_date) {
    const day = Date.parse(d.deadline_date + 'T00:00:00Z');
    dates = ['DTSTART;VALUE=DATE:' + d.deadline_date.replaceAll('-',''),
      'DTEND;VALUE=DATE:' + utc(day + 86_400_000).slice(0,8)];
  } else {
    dates = ['DTSTART:' + utc(timestamp(d.deadline_at))];
    if (d.deadline_timezone !== 'Asia/Tokyo') description.push(date(d.deadline_at,lang,true,'Asia/Tokyo') + ' (JST)');
  }
  description.push(detailUrl);
  return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Freebie Trail//Application deadlines//EN',
    'BEGIN:VEVENT','UID:' + scope + '-' + row.id + '@freebietrail.com','DTSTAMP:' + utc(checked),
    ...dates,'TRANSP:TRANSPARENT','SUMMARY:' + escaped(title),'DESCRIPTION:' + escaped(description.join('\n')),
    'URL:' + detailUrl,'END:VEVENT','END:VCALENDAR',''].map(fold).join('\r\n');
}
