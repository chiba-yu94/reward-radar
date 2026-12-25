// Optional reviewed facts supplement the residency, entry and expense fields from the publisher.
const unconfirmed = 'unconfirmed';
const countriesShown = ['JP', 'US', 'GB'];
const bilingual = value => value ? {ja: value.ja, en: value.en} : null;
const publicAreas = areas => (areas || []).map(area => ({code: area.code, ...bilingual(area)}));

// Reject contradictory scopes before they reach either HTML or the public data feed.
function validateTerms(terms, residence) {
  function expect(valid, message) {
    if (!valid) throw new Error('Invalid reviewed conditions: ' + message);
  }
  const localized = value => value && ['ja', 'en'].every(lang => typeof value[lang] === 'string' && value[lang].trim());
  if (terms.age) expect(localized(terms.age), 'age');
  for (const [key, choices] of Object.entries({
    newsletter: ['required', 'optional', 'not_required'],
    shipping_fee: ['free', 'paid'],
    registration: ['organizer', 'social', 'none'],
  })) {
    if (terms[key] !== undefined) expect(choices.includes(terms[key]), key);
  }
  for (const [country, region] of Object.entries(terms.regions || {})) {
    expect(countriesShown.includes(country) && (residence === 'worldwide' || residence?.includes(country)), country);
    const {scope, included = [], excluded = [], note} = region;
    expect(['all', 'only', 'except', 'limited'].includes(scope), 'region scope');
    expect(Array.isArray(included) && (scope === 'only') === Boolean(included.length), 'included regions');
    expect(Array.isArray(excluded) && (scope === 'except') === Boolean(excluded.length), 'excluded regions');
    if (note || scope === 'limited') expect(localized(note), 'regional note');
    const areas = [...included, ...excluded];
    expect(areas.every(area => typeof area?.code === 'string' && area.code.startsWith(country + '-') && localized(area)) &&
      new Set(areas.map(area => area.code)).size === areas.length, 'region codes and translations');
    for (const key of ['territories', 'district_of_columbia']) {
      if (region[key] !== undefined) expect(country === 'US' && ['included', 'excluded', unconfirmed].includes(region[key]), key);
    }
  }
}

export function listingConditions(row) {
  const editorial = Boolean(row.review);
  const verified = editorial ? row.status === 'approved' : row.verification_status === 'verified' && row.published_status === 'approved';
  const terms = row.regional_terms || {};
  const countries = editorial
    ? (row.review.japan_eligible === true ? row.conditions?.eligible_countries || ['JP'] : null)
    : (row.eligibility_verified ? row.eligible_countries : null);
  const residence = verified && countries ? countries : null;
  if (verified) validateTerms(terms, residence);
  const regions = {};
  for (const country of countriesShown) {
    if (residence !== 'worldwide' && !residence?.includes(country)) continue;
    const part = terms.regions?.[country] || {};
    regions[country] = {
      scope: part.scope ?? unconfirmed,
      included: publicAreas(part.included),
      excluded: publicAreas(part.excluded),
      note: bilingual(part.note),
      ...(country === 'US' ? {
        district_of_columbia: part.district_of_columbia ?? unconfirmed,
        territories: part.territories ?? unconfirmed,
      } : {}),
    };
  }
  const sns = editorial ? row.conditions?.sns : row.application?.sns_required;
  const expense = editorial ? (row.review.no_upfront_cost ? 'free' : 'unknown') : row.required_expense?.kind;
  return {
    residence: {status: residence ? 'verified' : unconfirmed, countries: residence, regions},
    shipping_countries: row.shipping_countries ?? null,
    age: bilingual(terms.age),
    purchase: ({free: 'not_required', purchase: 'required'})[expense] ?? unconfirmed,
    shipping_fee: terms.shipping_fee ?? unconfirmed,
    registration: terms.registration ?? (row.entry?.registration === 'unknown' ? unconfirmed : row.entry?.registration ?? unconfirmed),
    social_media: {required: sns ?? null, platforms: row.application?.platforms ?? []},
    newsletter: terms.newsletter ?? unconfirmed,
    eligibility_summary: editorial
      ? Object.fromEntries(Object.entries(row.copy).map(([lang, content]) => [lang, content.eligibility]))
      : {ja: row.eligibility_ja, en: row.eligibility_en},
    source_url: row.review?.evidence_url ?? row.source_url,
    geography_source_url: row.geography_source_url ?? row.review?.evidence_url ?? row.source_url,
    checked_at: row.last_checked_at,
  };
}

export function matchesResidence(conditions, country) {
  if (!countriesShown.includes(country) || conditions.residence.status !== 'verified') return false;
  const countries = conditions.residence.countries;
  return countries === 'worldwide' || countries.includes(country);
}

export const domesticAudienceLabel = '日本国内向け（居住条件未確認）';

function isFreeDraw(record) {
  return record.category === 'sweepstakes' && record.required_expense?.kind === 'free' && !record.giveaway_context;
}

function excludesJapan(record) {
  return record.excluded_countries?.includes('JP') ||
    [record.shipping_countries, record.service_countries].some(countries => countries && !countries.includes('JP'));
}

export function campaignNotice(row, lang) {
  if (row.campaign_verified !== true || row.organizer_verified !== false) return '';
  return lang === 'ja' ? '主催者未確認｜応募前に掲載元・応募条件をご確認ください。' :
    'Organizer unverified | Check the campaign source and entry terms before entering.';
}

export function campaignLinkLabel(row, lang, fallback) {
  return campaignNotice(row, lang) ? (lang === 'ja' ? '掲載元で応募条件を確認' : 'Check the campaign source') : fallback;
}

// The review identifies a Japanese organizer or platform for a Japanese-language
// campaign. Country pages continue to use the official residence terms.
export function inferredJapanAudience(record) {
  const review = record.domestic_audience_ja;
  return (review?.organizer_country === 'JP' ||
    (review?.platform_country === 'JP' && record.campaign_verified === true && record.organizer_verified === false)) &&
    review.basis && ['ja', 'multiple'].includes(record.language) &&
    !excludesJapan(record) && (!record.promotion_countries || record.promotion_countries.includes('JP')) &&
    isFreeDraw(record) &&
    record.verification_status === 'verified' && record.published_status === 'approved' &&
    record.eligibility_verified === false && record.eligible_countries === null &&
    record.eligibility_conditions.residence.status === unconfirmed
    ? review : null;
}

export function hasJapanAudience(record) {
  if (matchesResidence(record.eligibility_conditions, 'JP')) return !excludesJapan(record);
  return Boolean(inferredJapanAudience(record));
}

// Only reviewed restrictions that change what a Japan-based entrant must do.
export function japanExceptions(record, {includeAudience = true} = {}) {
  const c = record.eligibility_conditions;
  const regional = c.residence.regions.JP;
  const exceptions = [];
  if (includeAudience && inferredJapanAudience(record)) exceptions.push(domesticAudienceLabel);
  if (regional?.included.length) exceptions.push(regional.included.map(area => area.ja).join('・') + '限定');
  if (regional?.excluded.length) exceptions.push(regional.excluded.map(area => area.ja).join('・') + 'は対象外');
  if (regional?.note?.ja) exceptions.push(regional.note.ja);
  if (c.age?.ja) exceptions.push(c.age.ja);
  if (c.social_media.required || c.registration === 'social') {
    const platforms = c.social_media.platforms.map(code =>
      ({x:'X', instagram:'Instagram', facebook:'Facebook', line:'LINE', tiktok:'TikTok', youtube:'YouTube'})[code] || code);
    exceptions.push((platforms.join('・') || 'SNS') + 'アカウント必須');
  }
  if (c.purchase === 'required') exceptions.push('購入が必要');
  if (c.shipping_fee === 'paid') exceptions.push('賞品の送料は自己負担');
  if (c.registration === 'organizer') exceptions.push('会員登録が必要');
  if (c.newsletter === 'required') exceptions.push('メルマガの登録が必要');
  return [...exceptions, ...(record.giveaway_ja?.card_notes || [])];
}

export function isJapanGiveaway(record) {
  return record.locales.includes('ja') && isFreeDraw(record) && hasJapanAudience(record);
}

const copy = {
  ja: {
    unknown: '条件未確認', residence: '居住国', regions: '州・地域の条件', shipping: '配送先',
    age: '年齢', purchase: '購入', fee: '賞品の送料', registration: '登録', social: 'SNS', newsletter: 'メルマガ',
    summary: '主催者の応募条件', worldwide: '全世界', divider: '、',
    required: '必要', not_required: '不要', optional: '任意', free: '無料', paid: '自己負担',
    none: '不要', organizer: 'サービスへの登録が必要', socialAccount: 'SNSアカウントが必要',
    included: '対象', excluded: '対象外', dc: 'ワシントンD.C.', territories: '米領土',
    all: {GB: '英国全域（イングランド・スコットランド・ウェールズ・北アイルランド）', US: '全50州', JP: '全47都道府県'},
    only: names => names + 'に限定', except: names => names + 'を除く',
  },
  en: {
    unknown: 'Conditions unconfirmed', residence: 'Country of residence', regions: 'State or regional restrictions', shipping: 'Delivery destinations',
    age: 'Age', purchase: 'Purchase', fee: 'Prize shipping fee', registration: 'Registration', social: 'Social media', newsletter: 'Newsletter',
    summary: 'Organizer’s eligibility terms', worldwide: 'Worldwide', divider: ', ',
    required: 'Required', not_required: 'Not required', optional: 'Optional', free: 'Free', paid: 'Paid by recipient',
    none: 'Not required', organizer: 'A service account is required', socialAccount: 'A social media account is required',
    included: 'included', excluded: 'excluded', dc: 'Washington, DC', territories: 'US territories',
    all: {GB: 'All four UK nations (England, Scotland, Wales and Northern Ireland)', US: 'All 50 states', JP: 'All 47 prefectures'},
    only: names => names + ' only', except: names => 'Excluding ' + names,
  },
};

function regionText(country, part, lang) {
  const t = copy[lang];
  const areas = items => items.map(item => item[lang]).join(t.divider);
  const descriptions = [];
  if (part.scope === 'all') descriptions.push(t.all[country]);
  if (part.included.length) descriptions.push(t.only(areas(part.included)));
  if (part.excluded.length) descriptions.push(t.except(areas(part.excluded)));
  if (part.note) descriptions.push(part.note[lang]);
  if (!descriptions.length) descriptions.push(t.unknown);
  if (country === 'US') {
    for (const [name, status] of [[t.dc, part.district_of_columbia], [t.territories, part.territories]]) {
      descriptions.push(name + (lang === 'ja' ? '：' : ': ') + (t[status] ?? t.unknown));
    }
  }
  return descriptions.join(' / ');
}

// Callers escape the returned text once, alongside their other HTML fields.
export function conditionFields(conditions, lang, selectedCountry) {
  const t = copy[lang];
  const names = new Intl.DisplayNames(lang, {type: 'region'});
  const places = codes => codes?.length ? codes.map(code => names.of(code)).join(t.divider) : t.unknown;
  const format = value => t[value] ?? t.unknown;
  const {residence, social_media: social} = conditions;
  const regions = Object.entries(residence.regions).filter(([code]) => !selectedCountry || code === selectedCountry)
    .map(([code, part]) => names.of(code) + ' · ' + regionText(code, part, lang));
  const platforms = social.required && social.platforms.length ? ' (' + social.platforms.join(', ') + ')' : '';
  return [
    [t.residence, residence.countries === 'worldwide' ? t.worldwide : places(residence.countries)],
    [t.regions, regions.join(' / ') || t.unknown],
    [t.shipping, places(conditions.shipping_countries)],
    [t.age, conditions.age?.[lang] ?? t.unknown],
    [t.purchase, format(conditions.purchase)],
    [t.fee, format(conditions.shipping_fee)],
    [t.registration, conditions.registration === 'social' ? t.socialAccount : format(conditions.registration)],
    [t.social, (social.required === null ? t.unknown : social.required ? t.required : t.not_required) + platforms],
    [t.newsletter, format(conditions.newsletter)],
    ...(conditions.eligibility_summary[lang] ? [[t.summary, conditions.eligibility_summary[lang]]] : []),
  ];
}
