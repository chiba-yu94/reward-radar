import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {conditionFields, domesticAudienceLabel, inferredJapanAudience, isJapanGiveaway, japanExceptions, listingConditions, matchesResidence} from '../site/conditions.mjs';

const reviewed = JSON.parse(readFileSync(new URL('../data/opportunities.json', import.meta.url)));
const get = id => reviewed.find(row => row.id === id);
const listing = (country, terms) => listingConditions({
  ...get('visit-bath-winter-wellbeing-2026'),
  eligible_countries: [country],
  regional_terms: {regions: {[country]: terms}},
});

test('UK-wide, Northern Ireland only and Northern Ireland excluded retain distinct terms', () => {
  const northernIreland = {code:'GB-NIR', ja:'北アイルランド', en:'Northern Ireland'};
  const uk = listing('GB', {scope:'all'});
  const only = listing('GB', {scope:'only', included:[northernIreland]});
  const except = listing('GB', {scope:'except', excluded:[northernIreland]});
  for (const conditions of [uk, only, except]) {
    assert.equal(matchesResidence(conditions, 'GB'), true);
    assert.equal(matchesResidence(conditions, 'US'), false);
  }
  assert.match(conditionFields(uk,'en')[1][1], /All four UK nations/);
  assert.match(conditionFields(only,'ja')[1][1], /北アイルランドに限定/);
  assert.match(conditionFields(except,'en')[1][1], /Excluding Northern Ireland/);
});

test('state exclusions, DC and territories retain independent verification', () => {
  const florida = {code:'US-FL', ja:'フロリダ州', en:'Florida'};
  const except = listing('US', {scope:'except', excluded:[florida]});
  assert.equal(except.residence.regions.US.territories, 'unconfirmed');
  const text = conditionFields(except, 'en')[1][1];
  assert.match(text, /Excluding Florida/);
  assert.match(text, /US territories: Conditions unconfirmed/);
  const all = listingConditions(get('stanley-review-november-2026'));
  assert.match(conditionFields(all, 'ja')[1][1], /全50州/);
  assert.equal(all.residence.regions.US.district_of_columbia, 'included');
  assert.equal(all.residence.regions.US.territories, 'excluded');
  const newYork = listingConditions(get('port-tackle-golden-ticket-2026'));
  assert.deepEqual(newYork.residence.regions.US.included.map(area => area.code), ['US-NY']);
  assert.match(conditionFields(newYork,'en')[1][1], /New York State only/);
});

test('prefecture limits, shipping only, age, fees and optional subscriptions are independently represented', () => {
  const regional = listingConditions(get('chugoku-cgc-nabe-2026-12'));
  assert.equal(regional.residence.regions.JP.included.length, 5);
  assert.match(conditionFields(regional,'ja')[1][1], /鳥取県.*山口県に限定/);
  const sangaria = listingConditions(get('sangaria-cocoa-2026-12'));
  assert.equal(sangaria.residence.status, 'unconfirmed');
  assert.equal(matchesResidence(sangaria, 'JP'), false);
  assert.deepEqual(sangaria.shipping_countries, ['JP']);
  assert.equal(sangaria.shipping_fee, 'unconfirmed');
  assert.equal(sangaria.purchase, 'not_required');
  const bath = listingConditions(get('visit-bath-winter-wellbeing-2026'));
  assert.equal(bath.age.en, '18 and over');
  assert.equal(bath.newsletter, 'optional');
  assert.equal(bath.registration, 'none');
  assert.equal(bath.social_media.required, false);
});

test('unknown states and historical metadata never establish full or verified coverage', () => {
  const verified = get('ebara-dekapo-cushion-2026');
  const unknown = listingConditions({...verified, regional_terms:undefined});
  assert.equal(unknown.residence.regions.JP.scope, 'unconfirmed');
  const candidate = listingConditions({...verified, verification_status:'candidate'});
  assert.equal(matchesResidence(candidate,'JP'),false);
  assert.throws(() => listing('US', {scope:'all', excluded:[{code:'US-FL',ja:'フロリダ州',en:'Florida'}]}), /excluded/);
  assert.throws(() => listing('GB', {scope:'only', included:[{code:'US-NY',ja:'ニューヨーク州',en:'New York'}]}), /codes/);
});

test('a reviewed domestic audience is separate from verified residence', () => {
  const raw = get('sangaria-cocoa-2026-12');
  const record = {...raw, locales:['ja','en'], eligibility_conditions:listingConditions(raw)};
  const review = {basis:'日本語のフォームで応募し、発送先は国内に限られます。',
    page_url:raw.source_url, form_url:raw.official_url, checked_at:raw.last_checked_at};
  const inferred = {...record, domestic_audience_ja:review};
  assert.equal(isJapanGiveaway({...record, domestic_audience_ja:undefined}),false);
  assert.equal(isJapanGiveaway(inferred),true);
  assert.equal(inferredJapanAudience(inferred),review);
  assert.equal(matchesResidence(inferred.eligibility_conditions,'JP'),false);
  assert.deepEqual(japanExceptions(inferred).filter(x => x === domesticAudienceLabel),[domesticAudienceLabel]);
  assert.ok(!japanExceptions(inferred,{includeAudience:false}).includes(domesticAudienceLabel));
  const overseas = {...inferred, eligibility_verified:true, eligible_countries:['GB']};
  assert.equal(isJapanGiveaway({...overseas, eligibility_conditions:listingConditions(overseas)}),false);
  assert.equal(isJapanGiveaway({...inferred, verification_status:'review'}),false);
  assert.equal(isJapanGiveaway({...inferred, required_expense:{kind:'purchase'}}),false);
});

test('Japanese cards keep verified exceptions and omit routine and unknown conditions', () => {
  const exceptions = id => {
    const row = get(id);
    return japanExceptions({...row, eligibility_conditions:listingConditions(row)});
  };
  assert.deepEqual(exceptions('marin-food-fromage-brulee-2026-12'), []);
  assert.match(exceptions('chugoku-cgc-nabe-2026-12')[0], /鳥取県.*山口県限定/);
  assert.deepEqual(exceptions('toycard-winter-toys-2026'), ['16歳未満は保護者の同意が必要']);
  assert.ok(exceptions('pilkul-aginglife-monitor-2026').some(text => text.includes('乳成分アレルギー')));
  assert.deepEqual(exceptions('calbee-jagabee-2026'), ['Xアカウント必須']);
  const c = listingConditions(get('futaba-dandy-quo-2026'));
  assert.deepEqual(japanExceptions({eligibility_conditions:{...c, purchase:'required',shipping_fee:'paid'}}),
    ['購入が必要','賞品の送料は自己負担']);
});

test('editorial conditions use recorded confirmations and preserve unrelated geographic uncertainty', () => {
  const {quests} = JSON.parse(readFileSync(new URL('../data/editorial.json', import.meta.url)));
  const challenge = listingConditions(quests.find(row => row.id === 'cognizant-open-agentic-web-2027'));
  assert.equal(challenge.registration,'organizer');
  assert.equal(matchesResidence(challenge,'JP'),true);
  assert.equal(matchesResidence(challenge,'US'),false);
  const writing = listingConditions(quests.find(row => row.id === 'timee-note-work-contest-2026'));
  assert.equal(writing.social_media.required,true);
  assert.equal(writing.residence.status,'unconfirmed');
});
