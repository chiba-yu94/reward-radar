import test from 'node:test';
import assert from 'node:assert/strict';
import {createReviewStore, japanGiveawayScope} from '../site/review-state.mjs';

const day = 86400000;
const now = Date.parse('2026-12-08T05:00:00Z');
const iso = ms => new Date(ms).toISOString();
const record = (id, addedAt, extra = {}) => ({
  id, round_id:id, added_at:iso(addedAt), title_en:id, title_ja:id,
  deadline_at:iso(now + 12 * day), deadline_timezone:'UTC', eligibility_conditions:{
    residence:{status:'verified', countries:['US','JP'], regions:{US:{scope:'only', included:[{code:'US-NY',en:'New York State'}]}}},
    age:{en:'18 and over',ja:'18歳以上'},purchase:'not_required',shipping_fee:'unconfirmed',registration:'none',
    shipping_countries:['US'],social_media:{required:false,platforms:[]},newsletter:'optional',
  }, ...extra,
});
const entries = count => Array.from({length:count}, (_,i) => record('listing-'+i,now-i*3600000));
function localStorageFixture() {
  const values = new Map();
  return {
    get length() { return values.size; }, key: index => [...values.keys()][index],
    getItem: key => values.get(key) ?? null, setItem: (key,value) => values.set(key,value),
    removeItem: key => values.delete(key),
  };
}

test('initial batch is the latest five in the seven-day window; older overflow never returns', () => {
  const storage = localStorageFixture(), state = createReviewStore(storage);
  const catalog = [...entries(7),record('old',now-8*day),record('future',now+day)];
  assert.deepEqual(state.offer('all',catalog,now), {first:true,count:5,total:5});
  assert.equal(storage.length,0);
  const session = state.start('all',catalog,now);
  assert.ok(session.first);
  assert.deepEqual(session.records.map(row=>row.id),entries(5).map(row=>row.id));
  for (const row of session.records) assert.equal(state.decide(session,'skip',row),true);
  assert.equal(state.current(session),null);
  assert.equal(createReviewStore(storage).remaining('all',catalog,now+9*day),0);
});

test('Japan giveaway rounds count all recent giveaways and retain saves from older country pages', () => {
  const storage = localStorageFixture(), rows = entries(8);
  const previous = createReviewStore(storage);
  previous.decide(previous.start('JP',rows,now),'save',rows[0]);
  const current = createReviewStore(storage);
  assert.deepEqual(current.offer(japanGiveawayScope,rows,now),{first:true,count:5,total:7});
  const session = current.start(japanGiveawayScope,rows,now);
  for (const row of session.records) assert.ok(current.decide(session,'skip',row));
  assert.deepEqual(current.offer(japanGiveawayScope,rows,now),{first:false,count:2,total:2});
  assert.deepEqual(current.saved(rows,now).map(item=>item.record.id),[rows[0].id]);
});

test('opening, leaving and following an official link never decide cards; progress survives refresh', () => {
  const storage = localStorageFixture(), state = createReviewStore(storage), rows = entries(3);
  const initial = state.start('JP',rows,now);
  assert.equal(state.current(initial),rows[0]);
  assert.equal(state.current(initial),rows[0]);
  assert.equal(state.saved(rows,now).length,0);
  const reopened = createReviewStore(storage);
  assert.equal(reopened.remaining('JP',rows,now),3);
  const resumed = reopened.start('JP',rows,now);
  assert.equal(reopened.decide(resumed,'save',rows[0]),true);
  assert.equal(reopened.decide(resumed,'skip',rows[0]),false);
  assert.equal(state.current(initial).id,rows[1].id);
  assert.equal(state.saved(rows,now)[0].status,'open');
  assert.equal(reopened.remaining('JP',rows,now),2);
});

test('session membership stays fixed; later additions and revisit overflow count accurately', () => {
  const state = createReviewStore(), initial = entries(7);
  let session = state.start('JP', initial, now);
  const next = Array.from({length:7}, (_,i) => record('new-'+i,now+i+1));
  const updated = [...initial,...next];
  for (const row of session.records) state.decide(session,'skip',row);
  assert.equal(state.current(session),null);
  assert.equal(state.remaining('JP',updated,now+100),7);
  session = state.start('JP',updated,now+100);
  assert.equal(session.first,false);
  assert.equal(session.records.length,5);
  assert.ok(session.records.every(row=>row.id.startsWith('new-')));
  for (const row of session.records) state.decide(session,'skip',row);
  assert.equal(state.remaining('JP',updated,now+100),2);
  const last = state.start('JP',updated,now+100);
  for (const row of last.records) state.decide(last,'skip',row);
  assert.equal(state.remaining('JP',updated,now+100),0);
});

test('zero offers do not create baselines and older rounds newly qualifying for a country stay out', () => {
  const state = createReviewStore();
  const empty = state.start('GB',[],now);
  assert.equal(state.current(empty),null);
  assert.deepEqual(state.offer('GB',[],now),{first:true,count:0,total:0});
  const rows = [record('first',now-1000),record('on-boundary',now-7*day),record('too-old',now-7*day-1)];
  const initial = state.start('GB',rows,now);
  assert.equal(initial.records.length,2);
  const late = record('late',now-100);
  const sameInstant = record('new-at-start',now), afterStart = record('new-after-start',now+1);
  const updated = [...rows,late,record('historic-import',now-90*day),sameInstant,afterStart];
  for (const row of initial.records) state.decide(initial,'skip',row);
  assert.equal(state.remaining('GB',updated,now+1),2);
  assert.deepEqual(state.start('GB',updated,now+1).records.map(row=>row.id),[afterStart.id,sameInstant.id]);
});

test('decisions are shared across countries and languages, with distinct IDs for recurring rounds', () => {
  const storage = localStorageFixture(), us = createReviewStore(storage), ja = createReviewStore(storage);
  const [original] = entries(1), first = us.start('US',[original],now);
  us.decide(first,'save',original);
  assert.equal(ja.remaining('all',[{...original,title_ja:'Typo fixed'}],now),0);
  assert.equal(ja.remaining('JP',[original],now),0);
  const next = {...original, round_id:'december-round'};
  const other = {...original, id:'another-listing'};
  assert.equal(ja.start('JP',[original,next,other],now).records.length,2);
});

test('undo restores the previous card and save count even after the last card', () => {
  const store = createReviewStore(), [row] = entries(1), session = store.start('all',[row],now);
  assert.equal(store.decide(session,'save',row),true);
  assert.equal(store.saved([row],now).length,1);
  assert.equal(store.remaining('all',[row],now),0);
  assert.equal(store.undo(session),true);
  assert.equal(store.current(session),row);
  assert.equal(store.remaining('all',[row],now),1);
  assert.equal(store.saved([row],now).length,0);
  assert.equal(store.undo(session),false);
  store.decide(session,'skip',row);
  assert.equal(store.undo(session),true);
});

test('saved terms distinguish editorial wording, material revisions, deadlines and early closure', () => {
  const store = createReviewStore(), [row] = entries(1), session = store.start('JP',[row],now);
  store.decide(session,'save',row);
  const edited = structuredClone(row);
  edited.title_en = 'Spelling correction';
  edited.last_checked_at = iso(now + 5);
  edited.eligibility_conditions.checked_at = iso(now+5);
  edited.eligibility_conditions.eligibility_summary = {en:'Reworded conditions'};
  edited.eligibility_conditions.residence.regions.US.included[0].en = 'New York';
  const status = (rows, at=now, ended=[]) => store.saved(rows,at,ended)[0].status;
  assert.equal(status([edited]),'open');
  assert.equal(status([{...edited,terms_revision:2}]),'changed');
  const age = structuredClone(edited);
  age.eligibility_conditions.age = {en:'21 and over',ja:'21歳以上'};
  assert.equal(status([age]),'changed');
  const extended = {...edited,deadline_at:iso(now+20*day)};
  assert.equal(status([extended]),'changed');
  assert.equal(status([],now+13*day),'unavailable');
  assert.equal(status([],now+21*day),'ended');
  assert.equal(status([extended]),'changed');
  assert.equal(status([],now,[{id:row.id,round_id:'different'}]),'unavailable');
  assert.equal(status([],now,[row]),'ended');
  assert.equal(status([],now+1),'ended');
});

test('saving uses the terms actually shown for the fixed round', () => {
  const state = createReviewStore(), [original] = entries(1);
  const session = state.start('JP',[original],now);
  const revised = {...original,terms_revision:2,deadline_at:iso(now+20*day)};
  assert.equal(state.decide(session,'save',revised),true);
  assert.equal(state.saved([revised],now)[0].status,'open');
  assert.equal(state.saved([],now+13*day)[0].status,'unavailable');
});

test('date-only saved rounds close at the local date boundary', () => {
  const store = createReviewStore();
  const row = record('local-date',now,{deadline_at:null, deadline_timezone:null, deadline_date:'2026-12-08',deadline_calendar_timezone:'Asia/Tokyo'});
  store.decide(store.start('all',[row],now),'save',row);
  assert.equal(store.saved([row],Date.parse('2026-12-08T14:59:59Z'))[0].status,'open');
  assert.equal(store.saved([],Date.parse('2026-12-08T15:00:00Z'))[0].status,'ended');
});

test('blocked or full storage permits local progress; reset preserves unrelated keys and invalidates prior sessions', () => {
  const store = localStorageFixture(), rows = entries(2);
  store.setItem('another-site-feature','kept');
  const firstDevice = createReviewStore(store);
  const initial = firstDevice.start('JP',rows,now);
  firstDevice.decide(initial,'save',rows[0]);
  const quota = createReviewStore({...store,get length(){return store.length;},setItem(){throw new Error('quota');}});
  const second = quota.start('GB',[rows[1]],now);
  assert.equal(quota.persistent,false);
  quota.decide(second,'save',rows[1]);
  assert.equal(quota.saved(rows,now).length,2);
  store.setItem('freebie-trail.review.v1.scope.UNREAD', '{}');
  quota.reset();
  assert.equal(store.getItem('freebie-trail.review.v1.scope.UNREAD'),null);
  assert.equal(quota.current(second),null);
  assert.equal(quota.saved(rows,now).length,0);
  assert.equal(store.getItem('another-site-feature'),'kept');
  const disabled = createReviewStore({get length(){throw Error();}, getItem(){throw Error();},setItem(){throw Error();},removeItem(){throw Error();}});
  const ephemeral = disabled.start('all',rows,now);
  disabled.decide(ephemeral,'skip',rows[0]);
  assert.equal(disabled.remaining('all',rows,now),1);
});

test('a reset in another tab invalidates an older open session even after a new first visit', () => {
  const storage = localStorageFixture(), a = createReviewStore(storage), b = createReviewStore(storage);
  const rows = entries(2), session = a.start('JP',rows,now);
  a.decide(session,'save',rows[0]);
  b.reset();
  assert.equal(a.current(session),null);
  b.start('JP',rows,now);
  assert.equal(a.decide(session,'save',rows[1]),false);
  assert.equal(a.undo(session),false);
  assert.equal(b.saved(rows,now).length,0);
});
