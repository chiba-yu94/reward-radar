import {deadlineExpiry} from './deadlines.mjs';

const prefix = 'freebie-trail.review.v1.';
const decisionPrefix = prefix + 'decision.';
const week = 7 * 86400000;
const limit = 5;
export const japanGiveawayScope = 'JP-GIVEAWAYS';
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const keyOf = row => row && typeof row.id === 'string' && typeof row.round_id === 'string' &&
  slug.test(row.id) && slug.test(row.round_id) ? row.id + '/' + row.round_id : null;

function scopeKey(scope) {
  const name = scope.toUpperCase();
  if (!['ALL','JP','US','GB',japanGiveawayScope].includes(name)) throw new Error('Unknown review scope');
  return prefix + 'scope.' + name;
}

// Each round has its own storage entry. Actions on different cards in separate tabs
// cannot overwrite one another as they would with a single serialized collection.
function localValues(storage) {
  const memory = new Map();
  const unsynced = new Set();
  let readable = Boolean(storage), writable = Boolean(storage);
  function keys(retryStorage = false) {
    const result = new Set(memory.keys());
    if (readable || (retryStorage && storage)) {
      try {
        for (let index = 0; index < storage.length; index++) {
          const key = storage.key(index);
          if (key?.startsWith(prefix)) result.add(key);
        }
        readable = true;
      } catch { readable = false; }
    }
    return [...result];
  }
  function read(key) {
    let value = memory.get(key);
    if (readable && !unsynced.has(key)) {
      try {
        value = storage.getItem(key);
        if (value === null) memory.delete(key);
        else memory.set(key, value);
      } catch { readable = false; }
    }
    try { return value ? JSON.parse(value) : null; } catch { return null; }
  }
  function write(key, value) {
    const text = JSON.stringify(value);
    memory.set(key, text);
    if (writable) {
      try { storage.setItem(key, text); return; } catch { writable = false; }
    }
    unsynced.add(key);
  }
  function remove(key) {
    memory.delete(key);
    // Even a store at its write quota may permit removals.
    try { storage?.removeItem(key); unsynced.delete(key); }
    catch { writable = false; unsynced.add(key); }
  }
  return {keys, read, write, remove, get persistent() { return readable && writable; }};
}

const sorted = value => Array.isArray(value) ? [...value].sort() : value ?? null;
function materialTerms(row) {
  const facts = row.eligibility_conditions || {};
  const residence = facts.residence || {};
  const regions = Object.entries(residence.regions || {}).sort(([a], [b]) => a.localeCompare(b)).map(([code, part]) => [
    code, part.scope, sorted(part.included?.map(area => area.code)), sorted(part.excluded?.map(area => area.code)),
    part.territories, part.district_of_columbia,
  ]);
  // Free-text edits retain the same round. Editors bump terms_revision for a substantive
  // change stated only in prose (for example, a new restriction on family members).
  return JSON.stringify([
    row.terms_revision ?? 1, row.deadline_at, row.deadline_date, row.deadline_local_datetime,
    row.deadline_timezone, row.deadline_calendar_timezone, residence.status, sorted(residence.countries), regions,
    sorted(facts.shipping_countries), Boolean(facts.age), sorted(facts.age?.en?.match(/\d+/g)),
    facts.purchase, facts.shipping_fee, facts.registration, facts.newsletter,
    facts.social_media?.required, sorted(facts.social_media?.platforms), sorted(row.entry?.application), sorted(row.entry?.winner),
    row.required_expense?.kind, row.required_expense?.amount, row.required_expense?.currency,
    row.reward_type, row.reward_currency, row.reward_amount,
  ]);
}

function summary(row) {
  return Object.fromEntries(['id','round_id','title_ja','title_en','added_at','deadline_at','deadline_date','deadline_local_datetime',
    'deadline_timezone','deadline_calendar_timezone','deadline_time_status','deadline_timezone_status'].map(key => [key,row[key] ?? null]));
}

function isActive(row, now) {
  return row.availability !== 'ended' && deadlineExpiry(row) > now;
}

export function createReviewStore(storage) {
  const values = localValues(storage);
  let revision = 0;
  let sequence = 0;
  const instance = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  const decision = key => {
    const value = values.read(decisionPrefix + key);
    return value?.action === 'save' || value?.action === 'skip' ? value : null;
  };

  function candidates(scope, records, now) {
    const stored = values.read(scopeKey(scope));
    const baseline = Number.isFinite(stored?.at) && typeof stored.generation === 'string' &&
      Array.isArray(stored.initial) && Array.isArray(stored.excluded) ? stored : null;
    const initial = new Set(baseline?.initial);
    const excluded = new Set(baseline?.excluded);
    const eligibilityStart = baseline?.at ?? now - week;
    const unique = new Map();
    for (const row of records) {
      const key = keyOf(row);
      if (!key || excluded.has(key) || decision(key) || !isActive(row, now)) continue;
      const added = Date.parse(row.added_at);
      if (!Number.isFinite(added) || added > now || (!initial.has(key) && added < eligibilityStart)) continue;
      unique.set(key, row);
    }
    const pending = [...unique.values()].sort((a,b) => Date.parse(b.added_at) - Date.parse(a.added_at) || keyOf(a).localeCompare(keyOf(b)));
    const rows = baseline || scope === japanGiveawayScope ? pending : pending.slice(0,limit);
    return {first: !baseline, generation: baseline?.generation, rows};
  }

  function offer(scope, records, now = Date.now()) {
    const pending = candidates(scope, records, now);
    return {first: pending.first, count: Math.min(pending.rows.length,limit), total: pending.rows.length};
  }

  function start(scope, records, now = Date.now()) {
    const pending = candidates(scope, records, now);
    const batch = pending.rows.slice(0, limit);
    let generation = pending.generation;
    if (pending.first && batch.length) {
      const initial = pending.rows.map(keyOf);
      const selected = new Set(initial);
      const excluded = [...new Set(records.map(keyOf).filter(key => key && !selected.has(key)))];
      generation = instance + '/' + (++sequence);
      values.write(scopeKey(scope), {at: now, initial, excluded, generation});
    }
    return {scope, first: pending.first, records: batch, history: [], revision, generation};
  }

  function activeSession(session) {
    return session.revision === revision && session.generation && values.read(scopeKey(session.scope))?.generation === session.generation;
  }

  function current(session) {
    if (!activeSession(session)) return null;
    return session.records.find(row => !decision(keyOf(row))) ?? null;
  }

  function decide(session, action, expectedRecord) {
    const row = current(session);
    if (!row || !['save','skip'].includes(action) || (expectedRecord && keyOf(row) !== keyOf(expectedRecord))) return false;
    const key = keyOf(row);
    const token = instance + '/' + (++sequence);
    const value = {action, token};
    if (action === 'save') {
      const presented = expectedRecord ?? row;
      Object.assign(value, {record: summary(presented), terms: materialTerms(presented)});
    }
    values.write(decisionPrefix + key, value);
    session.history.push({key, token, action});
    return true;
  }

  function undo(session) {
    if (!activeSession(session)) return false;
    const entry = session.history.at(-1);
    if (!entry || decision(entry.key)?.token !== entry.token) return false;
    values.remove(decisionPrefix + entry.key);
    values.remove(prefix + 'observed.' + entry.token);
    session.history.pop();
    return true;
  }

  function saved(records, now = Date.now(), endedRounds = []) {
    const live = new Map(records.map(row => [keyOf(row),row]));
    const ended = new Set(endedRounds.map(keyOf));
    const entries = [];
    for (const storageKey of values.keys()) {
      if (!storageKey.startsWith(decisionPrefix)) continue;
      const key = storageKey.slice(decisionPrefix.length);
      const item = decision(key);
      if (item?.action !== 'save' || keyOf(item.record) !== key) continue;
      const observedKey = prefix + 'observed.' + item.token;
      const observed = values.read(observedKey);
      const previous = keyOf(observed?.record) === key ? observed : {record:item.record,closed:false};
      const row = live.get(key);
      const record = row ?? previous.record;
      const closed = ended.has(key) || !isActive(record,now) || (!row && previous.closed === true);
      let status = 'open';
      if (closed) status = 'ended';
      else if (!row) status = 'unavailable';
      else if (materialTerms(row) !== item.terms) status = 'changed';
      // Remember the most recently published deadline, including extensions. The original
      // terms comparison is retained until the visitor removes or resets the decision.
      const latest = row ? summary(row) : previous.record;
      if (Boolean(previous.closed) !== closed || JSON.stringify(latest) !== JSON.stringify(previous.record)) {
        // An update to a saved snapshot must never recreate a decision undone in another tab.
        values.write(observedKey, {record:latest, closed});
      }
      entries.push({key, record, status});
    }
    return entries.sort((a,b) => a.key.localeCompare(b.key));
  }

  return {
    offer, start, current, decide, undo, saved,
    remaining(scope, records, now = Date.now()) { return offer(scope, records, now).total; },
    reset() {
      for (const key of values.keys(true)) values.remove(key);
      revision++;
    },
    get persistent() { return values.persistent; },
  };
}
