import {localDay} from './deadlines.mjs';

export const key = 'freebietrail.tracker.v1';
export const methods = ['Web','X','Instagram','LINE','はがき','レシート','その他'];
export const frequencies = ['1回のみ','毎日','毎週'];
export const results = ['未発表','当選','落選'];
export const statuses = ['未応募','応募済み','見送り'];
export const labels = {
  title:'懸賞名', organizer:'主催', prize:'賞品', method:'応募方法', url:'URL', deadline:'締切日',
  frequency:'応募頻度', status:'応募状況', last:'最終応募日', result:'結果', announcement:'発表時期',
  received:'賞品受取', amount:'賞品の目安金額（円）', memo:'メモ',
};
export const today = (time = Date.now()) => localDay(time,'Asia/Tokyo');
const day = date => Date.parse(date + 'T00:00:00Z') / 86400000;
export const daysLeft = (row, date) => row.deadline ? day(row.deadline) - day(date) : Infinity;
export function state(row, date) {
  const days = daysLeft(row,date);
  const ended = days < 0;
  const applied = row.status === '応募済み';
  // 1970-01-01 was a Thursday. Week zero starts three days earlier.
  const week = value => Math.floor((day(value) + 3) / 7);
  const done = applied && (row.frequency === '1回のみ' ||
    (row.frequency === '毎日' ? row.last === date : week(row.last) === week(date)));
  const due = !ended && !done && row.status !== '見送り' && row.result === '未発表';
  const tone = ended ? 'past' : days <= 3 ? 'urgent' : days <= 7 ? 'soon' : 'normal';
  const label = ended ? '終了' : days === Infinity ? '締切未設定' : days ? `あと${days}日` : '今日締切';
  return {days, ended, applied, done, due, tone, label};
}

export function stats(rows, date) {
  const applied = rows.filter(r => r.status === '応募済み').length;
  const won = rows.filter(r => r.result === '当選');
  const known = rows.filter(r => r.result !== '未発表').length;
  const closing = rows.filter(r => daysLeft(r,date) >= 0 && daysLeft(r,date) <= 7).length;
  return {due:rows.filter(r => state(r,date).due).length, closing, applied, wins:won.length,
    rate:known ? Number((100 * won.length / known).toFixed(1)) + '%' : '—',
    value:won.reduce((sum,r) => sum + Number(r.amount),0)};
}

function check(valid, message = 'データ形式が正しくありません。') {
  if (!valid) throw new Error(message);
}
// Both catalog identifiers are slugs. A colon cannot occur in either part.
export function trackerSource(row) {
  return row.id + ':' + (row.round_id || row.id);
}

export function hasListing(rows, listing) {
  const [,round] = listing.source.split(':');
  return rows.some(row => row.source === listing.source ||
    // Pre-release v1 backups stored only the round. Never match it alone.
    (round && row.source === round && row.url === listing.url));
}

export function entry(input) {
  check(input && typeof input === 'object' && !Array.isArray(input));
  const row = {};
  for (const field of [...Object.keys(labels),'id','source']) {
    const v = input[field] === undefined ? '' : input[field];
    check(typeof v === 'string' && !v.includes('\0'));
    const max = field === 'memo' ? 4000 : field === 'url' ? 2048 : 500;
    check(v.length <= max,`${labels[field] || '項目'}は${max}文字以内で入力してください。`);
    row[field] = v.trim();
  }
  check(/^[\w-]{1,100}$/.test(row.id) && /^(?:[\w-]+(?::[\w-]+)?)?$/.test(row.source));
  check(row.title,'懸賞名を入力してください。');
  for (const [field, choices] of Object.entries({method:['',...methods],status:statuses,frequency:frequencies,
    result:results,received:['','未受取','受取済み']})) {
    check(choices.includes(row[field]), labels[field] + 'を確認してください。');
  }
  for (const date of [row.last,row.deadline]) {
    if (date) check(/^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(day(date)) &&
      new Date(day(date)*86400000).toISOString().slice(0,10) === date,'日付を確認してください。');
  }
  if (row.url) {
    let parsed;
    try { parsed = new URL(row.url); } catch { /* Invalid input, including relative paths. */ }
    check(/^https?:\/\/[^/\s\\]/i.test(row.url) && !/[\s\\\x00-\x1f]/.test(row.url) &&
      parsed && !parsed.username && !parsed.password,
      'URLは http:// または https:// から始まるアドレスを入力してください。');
  }
  check(/^\d{0,11}$/.test(row.amount),'金額は11桁以内の整数で入力してください。');
  check(!row.last || row.last <= today(),'最終応募日に未来の日付は指定できません。');
  check(row.status === '応募済み' || (!row.last && row.result === '未発表'),'応募状況と最終応募日・結果を確認してください。');
  check(!row.received || row.result === '当選','賞品受取は当選した懸賞で設定できます。');
  check(input.unverified === undefined || typeof input.unverified === 'boolean');
  row.unverified = input.unverified === true;
  return row;
}

export function encode(rows) {
  return JSON.stringify({version:1,entries:rows});
}

export function decode(text) {
  check(typeof text === 'string' && text.length <= 5000000);
  const data = JSON.parse(text.replace(/^\uFEFF/,''));
  check(data?.version === 1 && Array.isArray(data.entries) && data.entries.length <= 3000);
  const ids = new Set(), sources = new Set();
  return data.entries.map(raw => {
    check(raw && [...Object.keys(labels),'id','source','unverified'].every(k => Object.hasOwn(raw,k)));
    const row = entry(raw);
    check(!ids.has(row.id) && (!row.source || !sources.has(row.source)),'重複する記録があります。');
    ids.add(row.id);
    if (row.source) sources.add(row.source);
    return row;
  });
}

export function load() {
  const raw = localStorage.getItem(key);
  return {raw, rows:raw === null ? [] : decode(raw)};
}

export function save(previous, rows) {
  const raw = encode(rows);
  check(new Blob([raw]).size <= 5000000,'保存容量の上限です。バックアップを取って件数を減らしてください。');
  const checked = decode(raw);
  check(localStorage.getItem(key) === previous,'別の画面で変更されました。再読み込みしてください。');
  localStorage.setItem(key,raw);
  return {raw,rows:checked};
}

export function csv(rows) {
  function cell(value) {
    let text = String(value);
    if (/^[\s\p{Cf}\p{Cc}]*[=+\-@＝＋－＠]/u.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"','""') + '"';
  }
  const lines = [Object.values(labels),...rows.map(r => Object.keys(labels).map(k => r[k]))];
  return '\uFEFF' + lines.map(line => line.map(cell).join(',')).join('\r\n') + '\r\n';
}
