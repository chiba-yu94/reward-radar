import {createHash} from 'node:crypto';
import {trackerSource} from './tracker-data.mjs';
import {trackerPage, trackerPath} from './tracker-page.mjs';
import {readFile, mkdir, writeFile, copyFile, rm, cp, readdir, mkdtemp} from 'node:fs/promises';
import {resolve, relative} from 'node:path';
import {copy, email, languages, verifyLocales} from './locales.mjs';
import {byClosingDay, date, expiration, expired, money, ordered, stale, freshness, verifiedJapanGiveaway, confirmedEmailOnly, emailOnlyEvidence} from './domain.mjs';

import {dateCopy} from './status.mjs';
import {localDay, publicDeadline, deadlineLabel, deadlineDay, japanDeadlineLabel, japanDaysLeft} from './deadlines.mjs';
import {campaignNotice, campaignLinkLabel, domesticAudienceLabel, hasJapanAudience, inferredJapanAudience, isJapanGiveaway, japanExceptions} from './conditions.mjs';
import {validatePublic} from './quality.mjs';
import {catalogRecord, catalogVersion} from './catalog.mjs';
import {countryCodes, countryNavigation, countryPage, dataLink, detailConditions, eligibilityFacts, organizerLink, organizerPage, reviewHub} from './countries.mjs';
import {publicEditorial} from './editorial.mjs';
import {calendarEvent} from './calendar.mjs';
import {feedPath, feedType, publicationDates, renderFeed} from './feed.mjs';

verifyLocales();
const configured = process.env.SITE_ORIGIN;
const origin = new URL(configured || 'http://localhost:8787');
const productionOrigin = 'https://freebietrail.com';
const legacyOrigin = 'https://reward-radar.rewardradar42.workers.dev';
if (configured && ![productionOrigin, legacyOrigin].includes(configured)) throw new Error('Unrecognized SITE_ORIGIN');
const publisher = process.env.ADSENSE_VERIFICATION_ID || '';
if (publisher && !/^ca-pub-\d{16}$/.test(publisher)) throw new Error('Invalid AdSense verification ID');
const adsenseMeta = publisher && configured === productionOrigin
  ? `<meta name="google-adsense-account" content="${publisher}">` : '';
// Archived behavior is only available to the explicitly marked, frozen QA fixtures.
const legacyAffiliates = Boolean(process.env.QA_NOW && process.env.QA_LEGACY_AFFILIATE_FIXTURES === '1');
const impactVerification = legacyAffiliates ? process.env.IMPACT_VERIFICATION_ID || '' : '';
if (impactVerification && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(impactVerification)) {
  throw new Error('Invalid Impact verification ID');
}
const impactMeta = impactVerification && configured === productionOrigin
  ? `<meta name="impact-site-verification" value="${impactVerification}">` : '';
const measurementId = process.env.GA4_MEASUREMENT_ID || '';
if (measurementId && !/^G-[A-Z0-9]{4,20}$/.test(measurementId)) throw new Error('Invalid GA4 measurement ID');
const analytics = measurementId && process.env.GA4_PRIVACY_READY === 'true' ? measurementId : '';
if (measurementId && !analytics) console.warn('GA4 is disabled pending the property privacy setup');
const hapitasDeadline = '2026-11-30T15:00:00Z';
const hapitasUrl = legacyAffiliates && process.env.HAPITAS_REFERRAL_APPROVED === 'true' && process.env.HAPITAS_REFERRAL_URL
  ? process.env.HAPITAS_REFERRAL_URL : '';
if (hapitasUrl && !/^https:\/\/(?:sp\.)?hapitas\.jp\/register\?i=[A-Za-z0-9_-]{1,128}(?:&route=[A-Za-z0-9_-]{1,40})?$/.test(hapitasUrl)) {
  throw new Error('Invalid Hapitas referral URL');
}
const dataset = JSON.parse(await readFile('var/published.json', 'utf8'));
const now = process.env.QA_NOW ? Date.parse(process.env.QA_NOW) : Date.now();
if (!Number.isFinite(now)) throw new Error('Invalid QA_NOW');
validatePublic(dataset,JSON.parse(await readFile('data/taxonomy.json','utf8')),now);
const rssDates = publicationDates(JSON.parse(await readFile('data/rss-publications.json','utf8')));
const wasPublished = id => languages.some(lang => rssDates.get(lang + '/quests/' + id) <= now);
const editorial = publicEditorial(JSON.parse(await readFile('data/editorial.json','utf8')),now,wasPublished);
const guideLocales = languages.filter(lang => editorial.guides.some(entry => entry.locales.includes(lang)));
const editorialEntries = [...editorial.quests,...editorial.endedQuests,...editorial.staleQuests];
const redirects = [];
function redirectPage(from, to) {
  redirects.push(from + ' ' + to + ' 301',from.slice(0,-1) + ' ' + to + ' 301');
}
const taskService = row => row.category === 'affiliate' && !row.commission;
const sponsoredLink = row => row.affiliate_approval_status === 'approved' && row.affiliate_url &&
  Date.parse(row.affiliate_expires_at) > now;
const affiliatePlacement = row => row.category === 'affiliate' || Boolean(row.affiliate_url);
const retiredAffiliateIds = ['freecash','infoq','rakuten-insight','hubspot-affiliate','kit-affiliate'];
const accepted = dataset.records.filter(row => !expired(row, now) &&
  (legacyAffiliates
    ? (!(taskService(row) || row.affiliate_url) || sponsoredLink(row))
    : !affiliatePlacement(row) && !retiredAffiliateIds.includes(row.id)));
// Interpret historical precision once before rendering any public surface.
const rows = ordered(accepted.map(row => {
  const precision = publicDeadline(row);
  return {...row, ...precision, deadline:precision.deadline_at};
}), now);
// Keep the originally shared Twinkii URLs after closing, without recycling
// expired or unreviewed opportunities into the public dataset or directories.
const twinkiiId = 'twinkii-high-score-contest-3';
const reviewedOpportunities = JSON.parse(await readFile('data/opportunities.json','utf8'));
const twinkii = reviewedOpportunities.find(row => row.id === twinkiiId &&
  row.category === 'sweepstakes' && row.published_status === 'approved' &&
  row.verification_status === 'verified' && row.deadline && expired(row,now));
const regularIds = new Set(dataset.records.map(row => row.id));
for (const entry of editorialEntries) {
  if (regularIds.has(entry.id)) throw new Error('Duplicate opportunity detail: ' + entry.id);
}
const destination = resolve('dist');
await mkdir('var', {recursive:true});
const dist = await mkdtemp(resolve('var/site-build-'));
await mkdir(dist + '/assets', {recursive:true});
const write = (file, data) => writeFile(dist + '/' + file, data);
const iconVersion = '5cf2e8207d44';
const versionedIcon = path => path.replace(/\.([^.]+)$/, `-${iconVersion}.$1`);
const iconAssets = ['favicon.ico', 'apple-touch-icon.png', 'assets/mark.svg'];

for (const asset of ['style.css', 'tracker.css', 'tracker-data.mjs', 'tracker.mjs', 'client.mjs', 'review.mjs', 'review-motion.mjs', 'review-state.mjs', 'conditions.mjs', 'gestures.mjs', 'domain.mjs', 'deadlines.mjs', 'status.mjs', 'mark.svg', 'social.png', 'chevron.svg']) {
  await copyFile('site/' + asset, dist + '/assets/' + asset);
}
for (const asset of ['favicon.ico', 'apple-touch-icon.png']) {
  await copyFile('site/' + asset, dist + '/' + asset);
}
for (const icon of iconAssets) await copyFile(dist + '/' + icon, dist + '/' + versionedIcon(icon));
if (analytics) await copyFile('site/analytics.mjs', dist + '/assets/analytics.mjs');
const guideImages = new Set(editorial.guides.map(guide => guide.image?.file).filter(Boolean));
if (guideImages.size) {
  await mkdir(dist + '/assets/guides');
  for (const file of guideImages) await copyFile('site/guide-images/' + file, dist + '/assets/guides/' + file);
}
const headers = await readFile('site/_headers', 'utf8');
const collection = 'https://www.google-analytics.com https://region1.google-analytics.com https://analytics.google.com';
const imageOrigins = new Set(rows.filter(row=>row.affiliate_banner).map(row=>new URL(row.affiliate_banner.src).origin));
if (imageOrigins.has('https://hbb.afl.rakuten.co.jp')) imageOrigins.add('https://ba.afl.rakuten.co.jp');
if (analytics) imageOrigins.add(collection);
const withImages = headers.replace("img-src 'self';", `img-src 'self'${imageOrigins.size ? ' ' + [...imageOrigins].join(' ') : ''};`);
await write('_headers', analytics ? withImages
  .replace("script-src 'self';", "script-src 'self' https://www.googletagmanager.com/gtag/;")
  .replace("connect-src 'self';", `connect-src 'self' ${collection} https://www.googletagmanager.com;`) : withImages);
const catalogRecords = [...rows,...editorial.quests].map(row => catalogRecord(row,rssDates,now));
const catalogById = new Map(catalogRecords.map(row => [row.id,row]));
const endedRounds = [
  ...dataset.records.filter(row => row.category === 'sweepstakes' && expired(row,now))
    .map(row => ({id:row.id, round_id:row.round_id || row.id})),
  ...(dataset.ended_rounds || []).filter(row => !retiredAffiliateIds.includes(row.id)),
  ...editorial.endedQuests.map(row => ({id:row.id, round_id:row.round_id || row.id})),
];
await write('opportunities.json', JSON.stringify({schema_version:catalogVersion, generated_at:dataset.generated_at, records:catalogRecords, ended_rounds:endedRounds}));

export const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
}[char]));
const e = escape;

// Derive a shared key from reviewed public organizations only, never from a destination or visitor.
function analyticsAttributes(row, scope) {
  if (!analytics) return '';
  const attributes = ` data-analytics-${scope}="${e(row.id)}" data-analytics-category="${e(row.category)}"`;
  if (row.organizer_verified !== true || !row.provider?.trim()) return attributes;
  const organization = row.provider.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
  const key = createHash('sha256').update(organization).digest('hex').slice(0,20);
  return attributes + ` data-analytics-organizer="org_${key}"`;
}
const url = (lang, page = '') => '/' + lang + '/' + (page ? page + '/' : '');
for (const lang of languages) {
  redirectPage(url(lang,'quests'),url(lang,'opportunities'));
  if (!legacyAffiliates) {
    redirectPage(url(lang,'affiliates'),url(lang,'rewards'));
    for (const id of new Set([...retiredAffiliateIds,...dataset.records.filter(affiliatePlacement).map(row => row.id)])) {
      redirectPage(url(lang,'opportunities/' + id),url(lang,'rewards'));
    }
  }
}
const alternates = (page, locales = languages) => locales.length < 2 ? [] : [
  ...locales.map(lang => [lang, url(lang,page)]), ['x-default', page ? url('en',page) : '/'],
];
const detail = (lang, row) => url(lang, 'opportunities/' + row.id);
const guidesFor = lang => editorial.guides.filter(entry => entry.locales.includes(lang));
const guideLink = (lang, id) => {
  const guide = guidesFor(lang).find(entry => entry.id === id);
  return guide ? `<a href="${url(lang,'guides/' + id)}">${escape(guide.copy[lang].title)}</a>` : '';
};
const jsonLd = data => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g,'\\u003c')}</script>`;
function eligibilityTranslation(lang,key) {
  const other = lang === 'ja' ? 'en' : 'ja';
  return `<a href="${url(other,key)}" hreflang="${other}">${e(copy[lang].eligibilityTranslation)}</a>`;
}
const time = (value, lang, full = false, zone) => `<time datetime="${e(value)}">${e(date(value, lang, full, zone))}</time>`;
const address = `<a href="mailto:${email}">${email}</a>`;
const iconLinks = `<link rel="icon" href="${versionedIcon('/favicon.ico')}"><link rel="icon" type="image/svg+xml" href="${versionedIcon('/assets/mark.svg')}"><link rel="apple-touch-icon" sizes="180x180" href="${versionedIcon('/apple-touch-icon.png')}">`;
const brand = name => `<img src="${versionedIcon('/assets/mark.svg')}" alt="" width="32" height="32"><span>${e(name)}</span>`;
const primary = ['opportunities', 'recent', 'sweepstakes', 'rewards', 'international'];
const secondary = ['guaranteed', ...(legacyAffiliates ? ['affiliates'] : []), 'ranking', 'about', 'contact', 'privacy', 'disclosure'];
const maps = [];
const localeFor = lang => lang === 'ja' ? 'ja-JP' : 'en';
const name = (lang, country) => new Intl.DisplayNames(localeFor(lang), {type:'region'}).of(country);
const format = (value, currency, lang) => money(value, currency, lang, copy[lang].varies);
const countryText = (row, lang) => {
  if (!row.eligibility_verified) return '';
  if (row.eligible_countries === 'worldwide') return copy[lang].worldwide;
  return row.eligible_countries.map(country => name(lang, country)).join(lang === 'ja' ? '、' : ', ');
};
const amount = (row, lang) => {
  const value = format(row.reward_amount, row.reward_currency, lang);
  return row.reward_amount !== null && row.reward_type === 'points' && !row.reward_currency
    ? value + ' ' + copy[lang].rewards.points : value;
};
const fields = pairs => {
  const items = pairs.filter(([,value]) => value).map(([label,value]) =>
    `<div><dt>${e(label)}</dt><dd>${value}</dd></div>`);
  return items.length ? `<dl class="facts">${items.join('')}</dl>` : '';
};
const knownLabel = (labels,key) => key !== 'unknown' && labels[key] ? e(labels[key]) : '';

function external(destination, label, event = null, context = '', banner = null) {
  const sponsored = event === 'affiliate_click';
  // Keep the listing open while GA4 dispatches a consented outbound click.
  const target = ' target="_blank"';
  const parsed = new URL(destination);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('Unsafe destination');
  const classes = banner ? 'affiliate-banner' : `button ${sponsored ? 'sponsored-button' : ''}`;
  const content = banner ? `<img src="${e(banner.src)}" width="${banner.width}" height="${banner.height}" alt="${e(label)}" loading="lazy" decoding="async">` : e(label);
  return `<a class="${classes}" href="${e(destination)}"${context ? ` aria-label="${e(label + ' · ' + context)}"` : ''}${target} rel="${sponsored ? 'sponsored nofollow ' : ''}noopener noreferrer"${event && analytics ? ` data-analytics-click="${event}"` : ''}>${content}</a>`;
}

function consentControls(t, lang) {
  const c = t.analytics;
  const settings = `<button type="button" data-analytics-settings>${c.settings}</button>`;
  const choices = `<button type="button" data-analytics-choice="accept">${c.accept}</button>
<button type="button" data-analytics-choice="reject">${c.reject}</button>`;
  return {
    settings,
    panel: `<section class="analytics-notice wrap" data-analytics-id="${analytics}" aria-labelledby="analytics-title" hidden>
<h2 id="analytics-title" class="sr-only">${c.title}</h2><p>${c.summary} <a href="${url(lang,'privacy')}">${t.pages.privacy[0]}</a></p>
<div class="actions">${choices}${settings}</div></section>
<dialog id="analytics-dialog" aria-labelledby="analytics-settings-title">
<h2 id="analytics-settings-title">${c.settings}</h2><p>${c.details}</p>
<p data-analytics-status="accept" hidden>${c.allowed}</p><p data-analytics-status="reject" hidden>${c.denied}</p>
<p data-analytics-status="unset" hidden>${c.undecided}</p>
<div class="actions">${choices}<button type="button" data-analytics-close>${c.close}</button></div></dialog>`,
  };
}

function breadcrumbs(lang, section, title) {
  const t = copy[lang];
  const items = [[t.home, url(lang)], [t.pages[section][0], url(lang, section)]];
  return `<nav class="breadcrumbs" aria-label="${e(t.breadcrumbs)}">
<ol itemscope itemtype="https://schema.org/BreadcrumbList">${items.map(([label, href], index) => {
    const text = `<span itemprop="name">${e(label)}</span>`;
    return `<li itemprop="itemListElement" itemscope itemtype="https://schema.org/ListItem">
${href ? `<a itemprop="item" href="${href}">${text}</a>` : `<span aria-current="page">${text}</span>`}
<meta itemprop="position" content="${index + 1}"></li>`;
  }).join('')}</ol></nav>`;
}

function layout(lang, page, title, description, content, indexable, mastheadControl, locales) {
  const t = copy[lang];
  const other = lang === 'ja' ? 'en' : 'ja';
  const current = url(lang, page);
  const consent = analytics && page !== trackerPath ? consentControls(t,lang) : null;
  const contact = t.quest.organizerContact;
  const organizerContact = page === 'opportunities'
    ? `<p class="muted"><a href="mailto:${email}?subject=${encodeURIComponent(contact.subject)}&amp;body=${encodeURIComponent(contact.fields.map(field => field + ': ').join('\r\n'))}">${e(contact.link)}</a><br>${e(contact.note)}</p>`
    : '';
  const hasTranslation = locales.includes(other);
  const switcher = `<a class="language" aria-label="${e(hasTranslation ? t.switchLanguage : t.otherHome)}" href="${url(other, hasTranslation ? page : '')}" lang="${other}"${hasTranslation ? ` hreflang="${other}"` : ''}>${t.otherLanguage}</a>`;
  const links = keys => keys.map(key => `<a href="${url(lang, key)}"${key === page ? ' aria-current="page"' : ''}>${e(key === 'opportunities' ? t.allListings : key === 'sweepstakes' && lang === 'en' ? 'Giveaways' : key === 'international' && lang === 'en' ? 'International' : t.pages[key][0])}</a>`).join('');
  const mainNav = lang === 'ja'
    ? `<a href="/ja/sweepstakes/"${page === 'sweepstakes' ? ' aria-current="page"' : ''}>懸賞一覧</a><a href="/ja/recent/"${page === 'recent' ? ' aria-current="page"' : ''}>新着</a>${organizerLink('ja')}`
    : links(guideLocales.includes(lang) ? [...primary,'guides'] : primary);
  const showReview = page === 'opportunities' || countryCodes.includes(page.toUpperCase()) ||
    (lang === 'ja' && (page === '' || page === 'sweepstakes'));
  const name = e(t.copyright);
  const fullTitle = e(page ? title + ' | ' + t.copyright : t.copyright + ' · ' + title);
  if (indexable) maps.push({path:current, page, locales});
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${fullTitle}</title><meta name="description" content="${e(description)}">
${adsenseMeta}${impactMeta}
<meta name="author" content="${name}"><meta name="contact" content="${email}">
<meta name="robots" content="${configured && indexable ? 'index, follow' : 'noindex, follow'}">
<link rel="canonical" href="${origin.origin}${current}">
${alternates(page,locales).map(([locale,href]) => `<link rel="alternate" hreflang="${locale}" href="${origin.origin}${href}">`).join('\n')}${page === '' ? `\n<link rel="alternate" type="${feedType}" title="${e(t.rss.title)}" href="${feedPath(lang)}">` : ''}
${page === 'sweepstakes' || page === 'opportunities' ? '<link rel="alternate" type="application/json" href="/opportunities.json">' : ''}
<meta property="og:type" content="website"><meta property="og:site_name" content="${name}">
<meta property="og:title" content="${fullTitle}"><meta property="og:description" content="${e(description)}">
<meta property="og:locale" content="${lang === 'ja' ? 'ja_JP' : 'en_US'}">${hasTranslation ? `<meta property="og:locale:alternate" content="${other === 'ja' ? 'ja_JP' : 'en_US'}">` : ''}
<meta property="og:url" content="${origin.origin}${current}">
<meta property="og:image" content="${origin.origin}/assets/social.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
${iconLinks}<link rel="stylesheet" href="/assets/style.css">
<script type="module" src="/assets/client.mjs"></script>
${page === trackerPath ? '<link rel="stylesheet" href="/assets/tracker.css">' : ''}
${page === trackerPath || content.includes('data-tracker-add=') ? '<script type="module" src="/assets/tracker.mjs"></script>' : ''}
${showReview ? '<script type="module" src="/assets/review.mjs"></script>' : ''}
${consent ? '<script type="module" src="/assets/analytics.mjs"></script>' : ''}</head>
<body><a class="skip" href="#main">${t.skip}</a><header class="masthead"><div class="wrap header-inner${mastheadControl ? ' header-inner--residence' : ''}">
<a href="${url(lang)}" class="brand">${brand(t.copyright)}</a>${lang === 'en' ? switcher : ''}${mastheadControl}
<nav class="desktop-nav" aria-label="${e(t.navigation)}">${mainNav}</nav><details class="site-menu"><summary>${t.menu}</summary><nav aria-label="${e(t.navigation)}">${mainNav}</nav></details></div></header>
${consent?.panel || ''}
<main id="main" class="wrap"${page === '' ? ' itemscope itemtype="https://schema.org/WebSite"' : ''}>
${page === '' ? `<meta itemprop="name" content="${name}"><meta itemprop="url" content="${origin.origin}${current}"><meta itemprop="inLanguage" content="${lang}">
<div itemprop="publisher" itemscope itemtype="https://schema.org/Organization"><meta itemprop="name" content="${name}"><meta itemprop="email" content="${email}"></div>` : ''}
${content}</main>
<footer><div class="wrap foot-inner"><a href="${url(lang)}" class="brand">${brand(t.copyright)}</a>${organizerContact}
<nav aria-label="${e(t.footerNavigation)}">${organizerLink(lang)}${links(['contact','privacy','disclosure'])}</nav>
<details class="footer-more"><summary>${e(t.footerMore)}</summary><nav aria-label="${e(t.footerMore)}">${links([...(guideLocales.includes(lang) ? ['guides'] : []),'guaranteed',...(legacyAffiliates ? ['affiliates'] : []),'ranking','about'])}${switcher}</nav></details>
${lang === 'ja' ? homeScreenHelp(t) : ''}
${consent?.settings || ''}<p class="muted">© ${t.copyright}</p></div></footer>
<div class="history-controls" data-history-controls hidden><div class="wrap" role="group" aria-label="${e(t.pageHistory.label)}">
<button type="button" aria-label="${e(t.pageHistory.back)}" title="${e(t.pageHistory.back)}">◀</button>
<button type="button" aria-label="${e(t.pageHistory.forward)}" title="${e(t.pageHistory.forward)}">▶</button>
</div></div>
<div class="pull-refresh" data-pull-refresh data-pull="${e(t.pullRefresh.pull)}" data-release="${e(t.pullRefresh.release)}" aria-hidden="true" hidden></div>
</body></html>`;
}

const expiryValue = row => Number.isFinite(expiration(row)) ? new Date(expiration(row)).toISOString() : '';
const listingExpiry = row => `data-expiring="${e(expiryValue(row))}"${sponsoredLink(row) ? ` data-affiliate-expires="${e(row.affiliate_expires_at)}"` : ''}`;
const freshnessNotice = (row, lang) => `<p class="notice" data-stale="${e(row.stale_at)}" data-last-checked="${e(row.last_checked_at)}"${stale(row,now) ? '' : ' hidden'}>${stale(row,now) ? copy[lang].stale : ''}</p>`;
const elapsed = (row, lang) => `<span data-age data-last-checked="${e(row.last_checked_at)}">${freshness(row,now).days === null ? '' : dateCopy[lang].age(freshness(row,now).days)}</span>`;
const hasDeadline = row => Boolean(row.deadline || row.deadline_at || row.deadline_date || row.deadline_local_datetime);
const deadlineText = (row,lang,fallback = '') => {
  if (row.registration_capacity) return lang === 'ja'
    ? '定員' + row.registration_capacity + '人まで'
    : 'Until all ' + row.registration_capacity + ' places fill';
  const d = publicDeadline(row);
  const value = d.deadline_at || d.deadline_local_datetime || d.deadline_date;
  if (!value) return row.availability === 'ongoing' ? copy[lang].ongoing : fallback;
  const attrs = d.deadline_date ? ` data-deadline-date="${e(d.deadline_date)}" data-deadline-zone="${e(d.deadline_calendar_timezone || '')}"` : '';
  return `<time datetime="${e(value)}"${attrs}>${e(deadlineLabel(d,lang,now))}</time>`;
};
async function calendarLink(scope,row,lang,title,zone,uidScope = scope) {
  const path = url(lang,scope + '/' + row.id);
  const body = calendarEvent(row,{scope:uidScope,lang,title,zone,detailUrl:origin.origin + path,now});
  if (!body) return '';
  await mkdir(dist + path,{recursive:true});
  await write(path.slice(1) + 'deadline.ics',body);
  const jst = publicDeadline(row).deadline_at && zone !== 'Asia/Tokyo'
    ? ` · ${time(publicDeadline(row).deadline_at,lang,true,'Asia/Tokyo')}` : '';
  return `<p class="small" data-expiring="${expiryValue(row)}" data-expire-when-stale="${e(row.last_checked_at)}">${jst ? copy[lang].calendarJst + jst + '<br>' : ''}<a href="${path}deadline.ics" download>${copy[lang].calendarAdd}</a></p>`;
}
const promotionText = (row, lang) => (row.promotion_countries || []).map(code => name(lang,code)).join(lang === 'ja' ? '、' : ', ');
function geoText(countries, lang) {
  if (!countries?.length) return '';
  if (countries.length > 4) return lang === 'ja'
    ? countries.length + 'の国・地域（詳細を確認）' : countries.length + ' countries / regions — see details';
  return countries.map(code => name(lang,code)).join(lang === 'ja' ? '、' : ', ');
}
const compactCountries = (row, lang) => row.eligibility_verified && Array.isArray(row.eligible_countries)
  ? geoText(row.eligible_countries,lang) : countryText(row,lang);
function geography(row, lang, fallback) {
  const t = copy[lang];
  const isDraw = row.category === 'sweepstakes';
  return [
    [t.residency,e(compactCountries(row,lang) || fallback)],
    [isDraw ? t.shipping : t.serviceCountries,e(geoText(isDraw ? row.shipping_countries : row.service_countries,lang) || fallback)],
  ];
}
const sourceLabel = (link, row, t) => /withdrawal|cash.?out/.test(link) ? t.sourcePayout : /privacy/.test(link) ? t.sourcePrivacy : /partner-advertiser/.test(link) ? t.sourcePolicy : /terms|rules|kiyaku|about-site|iframeView/.test(link) ? t.sourceTerms : link === row.source_url ? row.provider + (row.category === 'sweepstakes' ? ' · ' + t.sourceTerms : '') : t.sourceGuide + ' · ' + new URL(link).hostname;


function sponsoredServiceCard(row, lang) {
  const t = copy[lang];
  const freecash = row.id === 'freecash';
  const title = freecash ? 'Freecash' : row['title_' + lang];
  const summary = freecash ? t.freecashCardSummary : row['description_' + lang];
  const conditions = [
    freecash ? e(t.freecashCardCost) : knownLabel(t.expenses,row.required_expense.kind),
    e(freecash ? t.freecashCardConditions : row['eligibility_' + lang]),
    deadlineText(row,lang),
  ].filter(Boolean).join('<br>');
  const details = freecash ? t.freecashCardDetails : t.details;
  const disclosure = freecash ? t.freecashCardDisclosure : t.affiliateDisclosure;
  const visit = freecash ? t.sponsoredVisit : t.visitOfficial;
  const banner = row.affiliate_banner;
  return `<article class="card sponsored-card task-card" data-record="${e(row.id)}" data-expiring="${e(expiryValue(row))}" data-affiliate-expires="${e(row.affiliate_expires_at)}"${analyticsAttributes(row,'entry')}>
<div class="labels"><span>${e(taskService(row) ? t.taskRewards : t.categories[row.category])}</span><span class="sponsored-label">${t.sponsoredLabel}</span></div>
<h3>${e(title)}</h3><p class="card-summary">${e(summary)}</p>
<p class="small card-conditions">${conditions}</p>
${freshnessNotice(row,lang)}
<div class="card-footer"><div class="actions">${external(banner?.href ?? row.affiliate_url,visit,'affiliate_click',title,banner)}<a class="card-details" href="${detail(lang,row)}" aria-label="${e(details + ' · ' + title)}">${e(details)}</a></div>
<p class="stamp">${t.checked} · ${time(row.last_checked_at,lang)} · ${elapsed(row,lang)}</p><p class="small card-disclosure">${e(disclosure)}</p></div></article>`;
}

function personalFields(values, lang) {
  const t = copy[lang];
  return e(values === null ? t.unknown
    : values.length ? values.map(value => t.personal[value]).join(lang === 'ja' ? '、' : ', ')
    : t.noPersonal);
}

function japanDraw(row, lang) {
  const record = catalogById.get(row.id);
  return lang === 'ja' && row.category === 'sweepstakes' && record && hasJapanAudience(record) ? record : null;
}

function japanDeadline(row, detailPage = false) {
  const day = deadlineDay(row);
  if (!day) return row.availability === 'ongoing' ? '随時受付' : '公式ページをご確認ください';
  const d = publicDeadline(row);
  const local = detailPage && d.deadline_local_datetime;
  const value = d.deadline_at || local || day;
  const label = japanDeadlineLabel(row) + (local ? ' ' + local.slice(11) : '');
  const days = japanDaysLeft(row,now);
  const zone = d.deadline_calendar_timezone || d.deadline_timezone || 'Asia/Tokyo';
  let precision = '';
  if (detailPage && !d.deadline_at) {
    precision = local ? '公式記載の時刻です。タイムゾーンは未確認です。' : '公式要項で確認できたのは日付までです。';
  }
  const calendar = d.deadline_calendar_timezone ? ` data-deadline-zone="${e(d.deadline_calendar_timezone)}"` : '';
  return `<time datetime="${e(value)}"${calendar}>${e(label)}</time> <span class="days-left" data-remaining-day="${e(day)}" data-remaining-zone="${e(zone)}"${d.deadline_at ? ` data-remaining-at="${e(d.deadline_at)}"` : ''}${days ? '' : ' hidden'}>${e(days)}</span>${precision ? `<small class="deadline-precision">${e(precision)}</small>` : ''}`;
}

function organizerWarning(row, lang) {
  const text = campaignNotice(row, lang);
  return text ? `<p class="notice" data-organizer-unverified>${e(text)}</p>` : '';
}

function trackerControl(row) {
  const deadline = publicDeadline(row);
  const data = {
    title:row.title_ja, source:trackerSource(row), url:row.official_url,
    prize:row.giveaway_ja?.prize || '', organizer:row.organizer_verified ? row.provider : '',
    unverified:row.organizer_verified === false,
    deadline:deadline.deadline_at ? localDay(Date.parse(deadline.deadline_at),'Asia/Tokyo') : deadlineDay(row) || '',
  };
  return `<div class="actions" data-expiring="${e(expiryValue(row))}"><button type="button" data-tracker-add="${e(JSON.stringify(data))}" hidden>締切管理に追加</button>
<a href="/ja/${trackerPath}/">管理ツールを開く</a><span role="status"></span></div>`;
}

function japanCard(row, initiallyHidden) {
  const info = row.giveaway_ja;
  const exceptions = japanExceptions(row);
  const link = detail('ja', row);
  return `<article class="card giveaway-card" data-record="${e(row.id)}" ${listingExpiry(row)}${initiallyHidden ? ' hidden' : ''}${analyticsAttributes(row,'entry')}>
<h3><a href="${link}">${e(row.title_ja)}</a></h3><p class="card-summary">${e(info?.prize || row.description_ja)}</p>
${organizerWarning(row,'ja')}
${fields([['当選人数', info?.winners && e(info.winners)], ['締切', japanDeadline(row)]])}
${confirmedEmailOnly(row,now) ? `<p class="small" data-expiring="${e(emailOnlyUntil(row))}">メールアドレスのみで応募</p>` : ''}
${exceptions.length ? `<ul class="entry-exceptions" aria-label="応募前に確認する条件">${exceptions.map(item => `<li>${e(item)}</li>`).join('')}</ul>` : ''}
<div class="card-footer"><a class="text-link" href="${link}" aria-label="${e(row.title_ja + 'の詳細を見る')}">詳細を見る <span aria-hidden="true">→</span></a></div></article>`;
}

function card(row, lang, guideSource = '', initiallyHidden = false) {
  const jp = !guideSource && japanDraw(row,lang);
  if (jp) return japanCard(jp, initiallyHidden);
  const affiliate = sponsoredLink(row);
  if (affiliate && !guideSource && !row.commission) return sponsoredServiceCard(row,lang);
  const t = copy[lang];
  const title = row['title_' + lang];
  const sponsored = taskService(row);
  const isDraw = row.category === 'sweepstakes';
  const group = sponsored ? t.taskRewards : row.prize_category ? t.prizes[row.prize_category] : t.categories[row.category];
  const heading = guideSource ? 'h4' : 'h3';
  const summary = guideSource
    ? [row['eligibility_' + lang],row.entry.steps?.[lang]].filter(Boolean).join(' ')
    : row['description_' + lang];
  const directoryRecord = guideSource ? '' : ` data-record="${e(row.id)}" data-expiring="${e(expiryValue(row))}"`;
  const registration = guideSource ? t.registration : lang === 'ja' ? '登録' : 'Account';
  const entryFact = isDraw ? [registration,e(t.registrations[row.entry.registration])]
    : [t.expense,sponsored ? e(t.freecashCost) : knownLabel(t.expenses,row.required_expense.kind)];
  return `<article class="card${sponsored ? ' sponsored-card' : ''}"${directoryRecord}${initiallyHidden ? ' hidden' : ''}${affiliate ? ` data-affiliate-expires="${e(row.affiliate_expires_at)}"` : ''}${analyticsAttributes(row,'entry')}>
<div class="labels"><span>${e(group)}</span>${affiliate ? `<span class="sponsored-label">${t.sponsoredLabel}</span>` : ''}</div>
<${heading}><a href="${detail(lang,row)}">${e(title)}</a></${heading}>
<p class="provider">${e(row.provider)}</p><p class="card-summary">${e(summary)}</p>
${organizerWarning(row,lang)}
${fields([
  ...geography(row,lang,guideSource ? t.unknown : ''),
  [t.deadline,deadlineText(row,lang,guideSource ? t.noDeadline : '')],
  ...(!isDraw || guideSource || row.entry.registration !== 'unknown' ? [entryFact] : []),
  ...(isDraw && guideSource ? [
    [t.applicationData,personalFields(row.entry.application,lang)],
    [t.winnerData,personalFields(row.entry.winner,lang)],
  ] : []),
])}
${isDraw && row.application?.sns_required === false ? `<p class="small">${t.application.noSns}${row.application.difficulty === 'easy' ? ' · ' + t.application.easyApply : ''}</p>` : ''}
${freshnessNotice(row,lang)}
${affiliate ? `<p class="small">${t.affiliateDisclosure}</p>` : ''}
<div class="card-footer"><p class="stamp">${t.checked} · ${time(row.last_checked_at,lang)} · ${elapsed(row,lang)}${guideSource ? ' · ' + guideSource : ''}</p>
${guideSource ? '' : affiliate ? `<a class="text-link" href="${detail(lang,row)}">${t.details} →</a>` : external(row.official_url,campaignLinkLabel(row,lang,isDraw ? t.officialNewTab : t.visitOfficial),row.commission ? null : 'application_click',title)}</div></article>`;
}

function residenceCountries(lang, available, onlyVerified = false) {
  const countries = new Set(available.flatMap(row => (!onlyVerified || row.eligibility_verified) &&
    Array.isArray(row.eligible_countries) ? row.eligible_countries : []));
  return [...countries].sort((a,b) => name(lang,a).localeCompare(name(lang,b),lang));
}

function mastheadResidence(lang, available) {
  const guide = copy[lang].sweepstakesGuide;
  const countries = residenceCountries(lang,available,true);
  const shortNames = lang === 'ja' ? {GB:'英国',US:'米国'} : {GB:'UK',US:'US'};
  return `<select class="masthead-residence" name="country" form="filters" aria-label="${e(guide.residence)}" disabled><option value="">${e(guide.anyResidence)}</option>${countries.map(code =>
    `<option value="${e(code)}">${e(shortNames[code] ?? name(lang,code))}</option>`).join('')}</select>`;
}

function filters(lang, available, sweepstakes, merged, count) {
  const t = copy[lang];
  const countries = sweepstakes ? [] : residenceCountries(lang,available);
  const options = (id,label,values,empty = true) => `<label>${e(label)}<select name="${id}">${empty ? `<option value="">${e(t.all)}</option>` : ''}${Object.entries(values).map(([value,text]) => `<option value="${e(value)}">${e(text)}</option>`).join('')}</select></label>`;
  const browse = t.quest.browse;
  const keyword = `<label class="search">${t.search}<input type="search" name="q" placeholder="${e(t.placeholder)}" maxlength="150"></label>`;
  const country = sweepstakes ? '' :
    options('country',t.country,{...Object.fromEntries(countries.map(c => [c,name(lang,c)])),unknown:t.unknown});
  const categories = Object.fromEntries([...new Set(available.map(row => row.category))]
    .map(key => [key,key === 'affiliate' && available.some(taskService) ? t.taskRewards : t.categories[key] ?? t.quest.types[key]]));
  return `<form class="filter" id="filters" role="search" aria-labelledby="filter-title" aria-busy="true"><fieldset disabled>
<h2 id="filter-title" class="sr-only">${t.filters}</h2>
<div class="search-row${sweepstakes ? ' search-row--no-residence' : ''}">${keyword}${country}

${options('sort',t.sort,{'':t.recommended,deadline:t.deadlineSort,newest:t.newest},false)}</div>
<div class="quick-filters">${[...(merged || sweepstakes ? [['emailOnly',t.emailOnly]] : []),['noSns',t.application.noSns],['freeEntry',t.freeEntry],['closingSoon',t.closingSoon],['easyApply',t.application.easyApply]].map(([key,label]) => `<label class="filter-chip"><input type="checkbox" name="${key}" value="yes"><span>${label}</span></label>`).join('')}</div>
<div class="filter-toolbar"><p class="result-status" role="status" aria-live="polite" aria-atomic="true"><span id="result-count">${count}</span>${t.count}</p><button type="reset" disabled>${t.reset}</button></div>
<details class="filter-options"><summary>${t.advanced}</summary><div class="advanced-scroll"><div class="filter-grid">
${options('category',t.category,categories)}${options('prize_category',t.prizeCategory,t.prizes)}
${options('registration',t.registration,t.registrations)}${options('language',t.sourceLanguage,t.languages)}
${options('reward_type',t.reward,t.rewards)}${options('expense',t.expense,t.expenses)}
${options('participation_method',t.method,t.methods)}${options('deadline',t.deadline,{any:t.hasDeadline,7:t.within7,30:t.within30})}
</div><div class="filter-checks">
<label class="checkbox"><input type="checkbox" name="explicitJapan" value="yes">${t.japan}</label>
${merged || sweepstakes ? '' : `<label class="checkbox"><input type="checkbox" name="emailOnly" value="yes">${t.emailOnly}</label>`}
<label class="checkbox"><input type="checkbox" name="webOnly" value="yes">${t.application.webOnly}</label>
</div>${merged ? `<div class="filter-grid">
${options('status',browse.status,{open:t.quest.open,ended:t.quest.ended,all:browse.any},false)}
${options('sns',browse.sns,{false:browse.optional,true:browse.required})}
${options('ai',browse.ai,{allowed:browse.allowed,required:browse.required,prohibited:browse.prohibited})}
<label>${e(browse.deadline)}<input type="date" name="by"></label></div>` : ''}</div><button type="button" data-show-results>${t.showResults} <span data-result-count>${count}</span></button></details>
<div class="active-filters sr-only" hidden><span>${t.activeFilters}</span><ul></ul></div></fieldset></form>
${lang === 'en' ? homeScreenHelp(t) : ''}
<noscript><p class="notice">${t.javascript}</p></noscript><p class="notice" data-filter-error hidden>${t.failure}</p>`;
}

function homeScreenHelp(t) {
  return `<details class="home-screen-help"><summary>${e(t.addToHome)}</summary><p>${e(t.addToHomeSafari)}</p></details>`;
}

function emailHint(lang) {
  return `<p class="small" data-email-hint hidden>${lang === 'ja'
    ? '応募時にメールアドレス以外の必須入力、会員登録、SNS操作、クイズなどがないと確認できた無料懸賞だけを表示します。当選後に住所などが必要な場合があります。条件を広げるにはメールの条件を外して「SNS不要」を選んでください。'
    : 'Only verified free draws that require just an email address to enter are shown. Winners may need to provide a delivery address. For more options, clear the email-only filter and select “No social account needed”.'}</p>`;
}

// The static list is the initial and fallback view. Search enhances these same records.
function japanDirectory(available) {
  return `<form class="filter japan-filter" id="filters" role="search" aria-label="懸賞を絞り込む" aria-busy="true" data-japan-filter hidden><fieldset disabled>
<div class="search-row search-row--no-residence"><label class="search">賞品名・主催者名<input type="search" name="q" placeholder="例：食品" maxlength="150"></label>
<label>並び順<select name="sort"><option value="">締切順</option><option value="newest">新着順</option></select></label></div>
<div class="filter-toolbar"><div class="quick-filters"><label class="filter-chip"><input type="checkbox" name="closingSoon" value="yes"><span>7日以内に締切</span></label>
<label class="filter-chip" id="no-sns-giveaways"><input type="checkbox" name="noSns" value="yes"><span>SNS不要</span></label><label class="filter-chip"><input type="checkbox" name="emailOnly" value="yes"><span>メールアドレスのみ</span></label></div><button type="reset" disabled>条件をクリア</button></div>
<p class="result-status" role="status" aria-live="polite" aria-atomic="true"><span id="result-count">${available.length}</span>件</p>
<div class="active-filters sr-only" hidden><span>選択中の条件</span><ul></ul></div></fieldset></form>
<p class="notice" data-filter-error hidden>検索を読み込めませんでした。下の一覧から選べます。</p>
${emailHint('ja')}
<p class="notice" data-empty${available.length ? ' hidden' : ''}>${available.length ? '条件に合う懸賞がありません。' : '現在、受付中の懸賞はありません。'}</p>
<section class="cards" aria-labelledby="listing-results"><h2 class="sr-only" id="listing-results" tabindex="-1">懸賞の検索結果</h2>${available.map(row => card(row,'ja')).join('')}</section>`;
}

// This compact section answers a high-intent query without introducing
// another partially filtered indexable URL. The same strict predicate
// powers both the server-rendered list and interactive directory filter.
const emailOnlyUntil = row => emailOnlyEvidence(row,now).valid_until;
function japanEmailOnlyGuide(available) {
  const matches = available.filter(row => confirmedEmailOnly(row,now));
  return `<section class="section" id="email-only-giveaways" aria-labelledby="email-only-heading" data-unfiltered-guide>
<div class="section-heading"><h2 id="email-only-heading">メールアドレスのみで応募できる懸賞</h2>
<p>応募時にメールアドレス以外の必須入力やクイズ・アンケート・SNS操作・会員登録がないと確認できた無料懸賞です。条件が未確認の案件は含めません。当選後に配送先などの情報が必要な場合があります。</p></div>
<ul class="source-links" data-expiry-list${matches.length ? '' : ' hidden'}>${matches.map(row => `<li data-email-match data-expiring="${e(emailOnlyUntil(row))}"><a href="${detail('ja',row)}">${e(row.title_ja)}</a> · ${japanDeadline(row,true)}<br><span class="small">${e(inferredJapanAudience(row) ? domesticAudienceLabel : row.eligibility_ja)} · 応募条件確認日 ${time(row.application.checked_at,'ja')} · <a href="${e(row.application.source_url)}" rel="noopener noreferrer">公式の条件</a></span></li>`).join('')}</ul>
<p data-email-empty data-expiry-empty${matches.length ? ' hidden' : ''}>現在、メールアドレスのみで応募できると確認できた受付中の掲載はありません。</p>
<p>SNS不要でも、氏名、住所、クイズの回答などが必要な場合があります。<a href="/ja/sweepstakes/?noSns=yes">SNS不要の懸賞を探す</a></p>
</section>`;
}

function directory(lang, available, sweepstakes, merged = false) {
  const t = copy[lang];
  const entries = merged ? editorial.quests.filter(entry => entry.locales.includes(lang)) : [];
  const archive = merged ? editorial.endedQuests.filter(entry => entry.locales.includes(lang)) : [];
  const all = [...available,...[...entries,...archive].map(entry => editorialRecord(entry,lang))];
  const count = available.length + entries.length;
  const filtered = all.length ? filters(lang,all,sweepstakes,merged,count) : '';
  return `${filtered}${all.length ? '' : `<p class="stamp" role="status"><span id="result-count">0</span>${t.count}</p>`}
${merged || sweepstakes ? emailHint(lang) : ''}
<p class="notice" data-empty ${count ? 'hidden' : ''}>${t.empty} <a href="${url(lang,'rewards')}">${t.relatedRewards}</a></p>
<section class="cards" aria-labelledby="listing-results"><h2 class="sr-only" id="listing-results" tabindex="-1">${e(t.results)}</h2>${available.map(row => card(row,lang)).join('')}${entries.map(entry => editorialCard(entry,lang,false)).join('')}</section>
${merged ? `<details data-archive${archive.length ? '' : ' hidden'}><summary>${e(t.quest.ended)}</summary><div class="cards" data-archive-list>${archive.map(entry => editorialCard(entry,lang,true)).join('')}</div></details>` : ''}`;
}

function genreHref(lang, field, value) {
  return `${url(lang, field === 'prize_category' ? 'sweepstakes' : 'opportunities')}?${new URLSearchParams({[field]:value})}`;
}

function genreLinks(lang, available, prizes = false) {
  const t = copy[lang];
  const field = prizes ? 'prize_category' : 'category';
  const title = prizes ? t.prizeGenres : t.listingGenres;
  const labels = prizes ? t.prizes : {...t.categories,...t.quest.types,affiliate:t.taskRewards};
  const present = new Set(available.map(row => row[field]));
  const links = Object.entries(labels).filter(([genre]) => present.has(genre))
    .map(([genre,label]) => `<a href="${e(genreHref(lang,field,genre))}" data-genre-field="${field}" data-genre-value="${e(genre)}">${e(label)}</a>`);
  return links.length ? `<nav class="genre-links" aria-label="${e(title)}"><strong>${e(title)}</strong>${links.join('')}</nav>` : '';
}

function relatedListings(row) {
  return rows.filter(candidate => candidate.id !== row.id && candidate.category === row.category &&
      Boolean(candidate.commission) === Boolean(row.commission))
    .map(candidate => {
      const sameRegion = row.eligibility_verified && candidate.eligibility_verified &&
        (row.eligible_countries === 'worldwide' || candidate.eligible_countries === 'worldwide' ||
          row.eligible_countries.some(country => candidate.eligible_countries.includes(country)));
      if (row.eligibility_verified && candidate.eligibility_verified && !sameRegion) return {candidate, score:0};
      const sameFlag = key => typeof row.application?.[key] === 'boolean' && row.application[key] === candidate.application?.[key];
      const score = 3 * Number(row.participation_method === candidate.participation_method) +
        2 * Number(sameRegion) + Number(sameFlag('sns_required')) + Number(sameFlag('web_only')) +
        Number(row.required_expense.kind !== 'unknown' && row.required_expense.kind === candidate.required_expense.kind);
      return {candidate, score};
    })
    .filter(({score}) => score > 0)
    .sort((a,b) => b.score - a.score).slice(0,3).map(({candidate}) => candidate);
}

function sweepstakesGuide(lang, available) {
  const t = copy[lang];
  const guide = t.sweepstakesGuide;
  const matches = available.filter(row => row.required_expense.kind === 'free' &&
    row.application?.sns_required === false && row.application.web_only === true);
  const source = row => row.source_url === row.official_url
    ? `<a href="${detail(lang,row)}#official-sources">${e(guide.source)}</a>`
    : `<a href="${e(row.source_url)}" rel="noopener noreferrer" target="_blank">${e(guide.source)}</a>`;
  const list = (entries, fresh = false) => `<ul class="cards sweepstakes-guide-cards" data-expiry-list${entries.length ? '' : ' hidden'}>${entries.map(row => `<li ${listingExpiry(row)}${fresh ? ` data-expire-when-stale="${e(row.last_checked_at)}"` : ''}>${card(row,lang,source(row))}</li>`).join('')}</ul>`;
  const japan = matches.filter(row => verifiedJapanGiveaway(row, now));
  const others = matches.filter(row => !japan.includes(row));
  return `<section class="section" id="no-sns-giveaways" aria-labelledby="no-sns-heading" data-unfiltered-guide>
<div class="section-heading"><h2 id="no-sns-heading">${e(guide.title)}</h2><p>${e(guide.excerpt)}</p><p class="small">${e(guide.compareEntry)}</p></div>
<section aria-labelledby="japan-giveaways"><h3 id="japan-giveaways">${e(guide.japan)}</h3>
${list(japan, true)}<p data-expiry-empty${japan.length ? ' hidden' : ''}>${e(guide.japanEmpty)}</p></section>
${others.length ? `<section aria-labelledby="other-giveaways"><h3 id="other-giveaways">${e(guide.other)}</h3>
${list(others)}<p data-expiry-empty hidden>${e(guide.empty)}</p></section>` : ''}
</section>`;
}

function rewardsGuide(lang, available) {
  const t = copy[lang];
  const guide = t.rewardsGuide;
  // This comparison is editorial. Ads and unverified service markets never qualify.
  const organic = available.filter(row => ['survey','research'].includes(row.category) &&
    !taskService(row) && !row.affiliate_url && row.eligibility_verified &&
    Array.isArray(row.eligible_countries) && row.eligible_countries.includes('JP') &&
    row.required_expense.kind === 'free' && freshness(row,now).state === 'fresh');
  // Keep the comparison short and cover both formats when verified listings exist.
  const example = (category, preferredId) => organic.find(row => row.id === preferredId) ??
    organic.find(row => row.category === category);
  const examples = [example('survey','research-panel'), example('research','prolific')].filter(Boolean);
  return `<section class="section" id="rewards-comparison" aria-labelledby="rewards-comparison-heading">
<div class="section-heading"><h2 id="rewards-comparison-heading">${e(guide.title)}</h2><p>${e(guide.entry)}</p></div>
<ul class="giveaway-list rewards-comparison" data-expiry-list${examples.length ? '' : ' hidden'}>${examples.map(row => `<li ${listingExpiry(row)} data-expire-when-stale="${e(row.last_checked_at)}">
<h3><a href="${detail(lang,row)}">${e(row['title_' + lang])}</a></h3>
<p class="small">${e(t.categories[row.category])} · ${e(t.expenses.free)}${row.entry.registration !== 'unknown' ? ` · ${e(t.registrations[row.entry.registration])}` : ''} · ${e(t.checked)} ${time(row.last_checked_at,lang)}</p>
<p>${e(row.reward_conditions[lang])}</p>
<p class="small"><a href="${detail(lang,row)}#official-sources">${e(t.officialSources)}</a></p>
</li>`).join('')}</ul>
<p data-expiry-empty${examples.length ? ' hidden' : ''}>${e(guide.empty)}</p>
<p class="small">${e(guide.costs)}</p></section>`;
}

function rewardsSponsorLink(lang, available) {
  const row = available.find(row => row.id === 'freecash' && sponsoredLink(row) &&
    freshness(row,now).state === 'fresh');
  if (!row) return '';
  const t = copy[lang];
  return `<aside class="rewards-sponsored-link small" ${listingExpiry(row)} data-expire-when-stale="${e(row.last_checked_at)}">
<span class="sponsored-label">${e(t.sponsoredLabel)}</span> <a href="${detail(lang,row)}">${e(t.rewardsGuide.sponsoredLink)}</a></aside>`;
}

function rewardsGuideLink(lang) {
  return `<p class="small rewards-cross-link"><a href="${url(lang,'rewards')}#rewards-comparison">${e(copy[lang].rewardsGuide.link)}</a></p>`;
}

const platformName = code => ({x:'X', instagram:'Instagram', facebook:'Facebook', line:'LINE', tiktok:'TikTok', youtube:'YouTube'})[code] || code;

// Reading aids are derived only from the reviewed fields of the listing, so they never add unverified claims.
function readingNotes(lang, row) {
  if (row.category !== 'sweepstakes' || taskService(row) || row.commission) return '';
  const t = copy[lang];
  const r = t.reading;
  const app = row.application;
  const items = [];
  if (row.required_expense.kind === 'free') items.push(e(r.free));
  if (app?.operations?.length) {
    const names = app.operations.map(item => t.application.names[item]).filter(Boolean);
    if (names.length) items.push(e(r.operations.replace('{count}', app.step_count ?? names.length).replace('{operations}', names.join(' → '))));
  }
  if (typeof app?.sns_required === 'boolean') {
    const platforms = (app.platforms || []).map(platformName).join(lang === 'ja' ? '、' : ', ') || 'SNS';
    items.push(e(app.sns_required ? r.snsRequired.replace('{platforms}', platforms) : r.snsNone));
  }
  if (hasDeadline(row)) {
    const spec = publicDeadline(row);
    if (spec.deadline_date) items.push(e(r.deadlineDate));
    if (spec.deadline_at) items.push(r.deadlineTime.split('{deadline}').map(e).join(deadlineText(row,lang)));
  }
  if (row.certainty === 'chance' && Array.isArray(row.entry.winner)) {
    items.push(row.entry.winner.length
      ? r.winner.split('{fields}').map(e).join(personalFields(row.entry.winner,lang))
      : e(r.winnerNone));
  }
  if (['easy','standard','hard'].includes(app?.difficulty)) {
    const ranking = `<a href="${url(lang,'ranking')}">${e(t.pages.ranking[0])}</a>`;
    items.push(r.difficulty.replace('{level}',t.application[app.difficulty]).split('{ranking}').map(e).join(ranking));
  }
  if (!items.length) return '';
  return `<section class="reading-notes" aria-labelledby="reading-notes"><h2 id="reading-notes">${e(r.title)}</h2>
<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul><p class="small">${e(r.source)}</p></section>`;
}

function relatedGuides(lang, row) {
  if (taskService(row) || row.commission) return '';
  const ids = row.category === 'sweepstakes'
    ? ['how-to-read-giveaway-terms','invalid-entry-patterns',
      ...(row.application?.sns_required === true ? ['social-giveaway-checklist','social-entry-posts-and-ad-disclosure'] : ['open-vs-closed-sweepstakes']),
      'personal-data-in-sweepstakes-entries','winner-notification-scams',
      ...(row.prize_category === 'cash-gift' ? ['sweepstakes-prize-tax-basics'] : [])]
    : ['survey-task-rewards-guide','personal-data-in-sweepstakes-entries','winner-notification-scams'];
  const links = ids.map(id => guideLink(lang,id)).filter(Boolean);
  return links.length ? `<section class="sources" aria-labelledby="related-guides"><h2 id="related-guides">${e(copy[lang].guideExtras.related)}</h2>
<ul class="source-links">${links.map(link => `<li>${link}</li>`).join('')}</ul></section>` : '';
}

function japanDetail(row, calendar) {
  const t = copy.ja;
  const info = row.giveaway_ja;
  const audience = inferredJapanAudience(row);
  const rules = [...japanExceptions(row, {includeAudience:false}), ...(info?.rules || [])];
  if (!info && row.eligibility_ja) rules.push(row.eligibility_ja);
  const steps = info?.steps || [row.entry.steps?.ja].filter(Boolean);
  const notes = info?.cautions || [];
  const sources = [...new Set([row.source_url,...row.supporting_urls,row.application?.source_url,
    audience?.page_url,audience?.form_url].filter(Boolean))];
  const items = lines => lines.map(line => `<li>${e(line)}</li>`).join('');
  const related = relatedListings(row).filter(candidate => isJapanGiveaway(catalogById.get(candidate.id)));
  const delivery = info?.fulfillment || row.reward_conditions.ja;
  return `<article class="article detail giveaway-detail"${analyticsAttributes(row,'opportunity')}>
${breadcrumbs('ja','sweepstakes',row.title_ja)}
<header class="detail-heading"><h1>${e(row.title_ja)}</h1><p class="provider">${row.campaign_verified === true && row.organizer_verified === false ? '掲載元' : '主催'} · ${e(row.provider)}</p></header>
${organizerWarning(row,'ja')}
${freshnessNotice(row,'ja')}<p class="notice" data-ended data-closed-at="${e(expiryValue(row))}" hidden></p>
<section class="detail-overview" aria-label="賞品と締切">${fields([
    ['賞品内容',e(info?.prize || row.description_ja)],
    ['当選人数',info?.winners && e(info.winners)],
    ['応募締切',japanDeadline(row,true)],
  ])}${calendar}</section>
${audience ? `<p class="domestic-audience"><strong>${e(domesticAudienceLabel)}</strong> ${e(audience.basis)}</p>` : ''}
${notes.length ? `<section class="entry-cautions" aria-labelledby="entry-cautions"><h2 id="entry-cautions">応募前の注意点</h2><ul>${items(notes)}</ul></section>` : ''}
${rules.length ? `<section class="entry-rules"><h2>応募条件</h2><ul>${items(rules)}</ul></section>` : ''}
<div class="entry-action" data-expiring="${e(expiryValue(row))}"><div class="actions">${external(row.official_url,campaignLinkLabel(row,'ja','公式の応募先を開く'),'application_click',row.title_ja)}</div></div>
${trackerControl(row)}
${steps.length ? `<section class="detail-entry-steps" aria-labelledby="entry-steps"><h2 id="entry-steps">応募方法</h2><ol>${items(steps)}</ol></section>` : ''}
<section class="catalog-conditions" aria-labelledby="entry-facts-heading"><h2 id="entry-facts-heading">応募に必要な情報・手続き</h2>
${fields([
  ['SNS',e(row.application?.sns_required === false ? '不要' : row.application?.sns_required === true ? '必要' : '未確認')],
  ['会員登録',e(t.registrations[row.eligibility_conditions.registration === 'unconfirmed' ? 'unknown' : row.eligibility_conditions.registration])],
  ['応募時に確認された個人情報',personalFields(row.entry.application,'ja')],
  ['当選後に確認された個人情報',personalFields(row.entry.winner,'ja')],
])}
<p class="small">個人情報以外の必須入力・手順は応募方法もご確認ください。未確認は不要という意味ではありません。</p>
${row.application?.source_url ? `<p class="stamp">手続き確認日 · ${time(row.application.checked_at,'ja')} · <a href="${e(row.application.source_url)}" rel="noopener noreferrer">確認元の公式情報</a></p>` : ''}
</section>
${delivery ? `<section><h2>当選発表・賞品の受け取り</h2><p>${e(delivery)}</p></section>` : ''}
<section class="sources" id="official-sources"><h2>公式情報</h2><p class="stamp">最終確認日 · ${time(row.last_checked_at,'ja')}</p>
<ul class="source-links">${sources.map(link => `<li><a href="${e(link)}" target="_blank" rel="noopener noreferrer">${e(link === audience?.form_url ? '公式応募フォーム' : sourceLabel(link,row,t))}</a></li>`).join('')}</ul></section>
${related.length ? `<section class="sources" aria-labelledby="related-listings"><h2 id="related-listings">ほかの懸賞</h2><ul class="source-links" data-expiry-list>${related.map(candidate => `<li ${listingExpiry(candidate)}><a href="${detail('ja',candidate)}">${e(candidate.title_ja)}</a></li>`).join('')}</ul></section>` : ''}
<p><a class="text-link" href="/ja/sweepstakes/">懸賞一覧へ戻る</a></p>
${relatedGuides('ja',row)}<template id="adsense-slot"></template></article>`;
}

function details(lang, row, calendar) {
  const jp = japanDraw(row,lang);
  if (jp) return japanDetail(jp,calendar);
  const t = copy[lang];
  const sponsored = taskService(row);
  const section = row.commission ? 'affiliates' : row.category === 'sweepstakes' ? 'sweepstakes' :
    row.certainty === 'guaranteed' ? 'guaranteed' : 'rewards';
  const related = relatedListings(row);
  const affiliate = sponsoredLink(row);
  const banner = row.affiliate_banner;
  const title = row['title_' + lang];
  const catalogEntry = affiliatePlacement(row) || retiredAffiliateIds.includes(row.id) ? null : catalogById.get(row.id);
  const requirements = [
    ...geography(row,lang,'').filter(([key]) => !catalogEntry || key === t.serviceCountries),
    [t.deadline,!hasDeadline(row) && row.availability === 'ongoing' ? deadlineText(row,lang) : ''],
    [lang === 'ja' ? '登録' : 'Account',catalogEntry ? '' : knownLabel(t.registrations,row.entry.registration)],
    [t.sourceLanguage,knownLabel(t.languages,row.language)],
    ...(row.entry.application !== null ? [[t.applicationData,personalFields(row.entry.application,lang)]] : []),
    ...(row.certainty === 'chance' && row.entry.winner !== null ? [[t.winnerData,personalFields(row.entry.winner,lang)]] : []),
    ...(row.estimated_effort_minutes !== null ? [[t.effort,e(row.estimated_effort_minutes + t.minutes)]] : []),
  ];
  const app = row.application;
  if (!catalogEntry && typeof app?.sns_required === 'boolean') requirements.push([t.application.sns,e(app.sns_required ? t.application.yes : t.application.no)]);
  if (app?.operations.length && !row.entry.steps) requirements.push([t.application.operations,e(app.operations.map(item => t.application.names[item]).join(' → '))]);
  const c = row.commission;
  const terms = c ? fields([
    [t.rate,c.percent != null ? e(c.percent + '%') : ''],
    [t.structure,knownLabel(t.structures,c.structure)],
    [t.duration,c.months != null ? e(c.months) : ''],
    [t.threshold,c.threshold != null ? e(format(c.threshold,c.threshold_currency,lang)) : ''],
  ]) : '';
  const links = [...new Set([row.source_url,...row.supporting_urls,app?.source_url].filter(Boolean))];
  const entrySteps = row.entry.steps
    ? `<section class="detail-entry-steps" aria-labelledby="entry-steps"><h2 id="entry-steps">${e(t.drawEntrySteps)}</h2><p>${e(row.entry.steps[lang])}</p></section>` : '';
  const stepsBeforeAction = row.category === 'sweepstakes';
  const risks = sponsored ? [] : row.risk_flags.filter(flag => !['account','variable'].includes(flag));
  return `<article class="article detail"${analyticsAttributes(row,'opportunity')}>
${breadcrumbs(lang,section,title)}
<header class="detail-heading"><div class="labels"><span>${e(sponsored ? t.taskRewards : t.categories[row.category])}</span>${affiliate ? `<span class="sponsored-label">${t.sponsoredLabel}</span>` : ''}</div>
<h1>${e(title)}</h1><p class="provider">${e(row.provider)}</p><p class="lead">${e(row['description_' + lang])}</p></header>
${organizerWarning(row,lang)}
${freshnessNotice(row,lang)}<p class="notice" data-ended data-closed-at="${e(expiryValue(row))}" hidden></p>
<section class="detail-overview" aria-label="${t.rewardSummary}">${fields([
    [t.expense,sponsored ? e(t.freecashCost) : knownLabel(t.expenses,row.required_expense.kind)],
    [t.eligibility,e(row['eligibility_' + lang])],
    ...(hasDeadline(row) ? [[t.deadline,deadlineText(row,lang)]] : []),
    ...(row.reward_amount !== null ? [[t.amount,e(amount(row,lang))]] : []),
])}${calendar}</section>
${stepsBeforeAction ? entrySteps : ''}
<div class="entry-action${affiliate ? ' ad-action' : ''}" data-expiring="${e(expiryValue(row))}"${affiliate ? ` data-affiliate-expires="${e(row.affiliate_expires_at)}"` : ''}>
${affiliate ? `<p class="ad-disclosure"><strong>${t.sponsoredLabel}</strong> · ${t.affiliateDisclosure}</p><div class="actions">${external(banner?.href ?? row.affiliate_url,banner ? title : sponsored ? t.sponsoredVisit : t.sponsored,'affiliate_click','',banner)}</div><p class="secondary-official"><a href="${e(row.official_url)}" target="_blank" rel="noopener noreferrer">${t.official}</a></p>` : `<div class="actions">${external(row.official_url,campaignLinkLabel(row,lang,row.category === 'sweepstakes' ? t.officialNewTab : t.visitOfficial),row.commission ? null : 'application_click')}</div>`}
</div>
${stepsBeforeAction ? '' : entrySteps}
<div class="detail-body"><section><h2>${t.entryRequirements}</h2>
${eligibilityFacts(catalogEntry,lang)}${fields(requirements)}
${row.service_countries?.length > 4 ? `<details class="country-details"><summary>${t.serviceCountries}</summary><p>${e(row.service_countries.map(code => name(lang,code)).join(lang === 'ja' ? '、' : ', '))}</p></details>` : ''}
</section>
<section><h2>${t.conditions}</h2><p>${e(row.reward_conditions[lang])}</p>
${risks.length ? `<ul>${risks.map(flag => `<li>${e(t.risks[flag])}</li>`).join('')}</ul>` : ''}
${sponsored ? `<p>${t.freecashPayout}</p><details class="country-details"><summary>${t.markets}</summary><p>${e(promotionText(row,lang))}</p><p>${t.freecashRestrictions}</p></details>` : Array.isArray(row.eligible_countries) && row.eligible_countries.length > 4 ? `<details class="country-details"><summary>${t.countries}</summary><p>${e(countryText(row,lang))}</p></details>` : ''}
${terms ? `<h2>${t.commission}</h2>${terms}` : ''}</section></div>
${readingNotes(lang,row)}
<section class="sources" id="official-sources"><h2>${t.officialSources}</h2><p class="stamp">${t.checked} · ${time(row.last_checked_at,lang,true)} · ${elapsed(row,lang)}</p>
<ul class="source-links">${links.map(link => `<li><a href="${e(link)}" target="_blank" rel="noopener noreferrer">${e(sourceLabel(link,row,t))}</a></li>`).join('')}</ul></section>
${relatedGuides(lang,row)}
${related.length ? `<section class="sources" aria-labelledby="related-listings"><h2 id="related-listings">${e(t.relatedListings)}</h2>
<ul class="source-links" data-expiry-list>${related.map(candidate => `<li ${listingExpiry(candidate)}><a href="${detail(lang,candidate)}">${e(candidate['title_' + lang])}</a></li>`).join('')}</ul></section>` : ''}
<p><a class="text-link" href="${url(lang,'opportunities')}">${e(t.back)}</a>
${row.category === 'affiliate' && !taskService(row) ? '' : `<a class="text-link genre-return" href="${e(genreHref(lang,row.prize_category ? 'prize_category' : 'category',row.prize_category || row.category))}">${e(t.sameGenre)}</a>`}</p>
<template id="adsense-slot"></template></article>`;
}

async function page(lang, key, title, description, content, indexable = true, mastheadControl = '', locales = languages) {
  const folder = url(lang,key).slice(1);
  await mkdir(dist + '/' + folder, {recursive:true});
  await write(folder + 'index.html', layout(lang,key,title,description,content,indexable,mastheadControl,locales));
}

function editorialRecord(entry, lang) {
  const {title,description,eligibility,task,reward_terms} = entry.copy[lang];
  const published = rssDates.get(lang + '/quests/' + entry.id);
  const countries = entry.type === 'skill-bounty' ? entry.conditions.eligible_countries
    : entry.review.japan_eligible === true ? ['JP'] : [];
  return {
    id:entry.id, category:entry.type, ...publicDeadline(entry),
    last_checked_at:entry.last_checked_at, first_seen_at:Number.isFinite(published) ? new Date(published).toISOString() : '',
    availability:entry.closed ? 'ended' : 'accepting', eligible_countries:countries, eligibility_verified:countries.length > 0,
    required_expense:{kind:entry.conditions?.free === true ? 'free' : 'unknown'},
    application:{sns_required:entry.conditions?.sns}, reward_conditions:{[lang]:reward_terms},
    reward_currency:entry.reward.currency, ['title_' + lang]:title, ['description_' + lang]:description,
    editorial:{ai:entry.conditions?.ai, search:eligibility + ' ' + task + ' ' + copy[lang].quest.types[entry.type]},
  };
}

function editorialReward(entry, lang) {
  const q = copy[lang].quest;
  const label = entry.reward.form === 'gift-card'
    ? (lang === 'ja' ? '入賞者のみギフトカード等' : 'Gift cards or equivalents for winners')
    : q.rewardTypes[entry.reward.kind];
  return e(`${label} · ${entry.reward.maximum ? q.upTo + ' ' : ''}${format(entry.reward.amount,entry.reward.currency,lang)}`);
}

function editorialCard(entry, lang, ended) {
  const t = copy[lang];
  const q = t.quest;
  const content = entry.copy[lang];
  const row = editorialRecord(entry,lang);
  const sns = row.application.sns_required;
  return `<article class="card" data-editorial="${e(JSON.stringify(row))}"${ended ? '' : ` data-open-until="${e(expiryValue(entry))}"`}>
<div class="labels"><span>${e(q.types[entry.type])}</span><span data-editorial-ended${ended ? '' : ' hidden'}>${e(q.ended)}</span></div>
<h3><a href="${detail(lang,entry)}">${e(content.title)}</a></h3><p class="card-summary">${e(content.description)}</p>
${fields([[t.residency,e(entry.review.japan_eligible === 'not-stated' ? q.residencyUnconfirmed : content.eligibility)],
    [t.deadline,deadlineText(entry,lang)], [t.reward,editorialReward(entry,lang)]])}
<p class="small">${[row.required_expense.kind === 'free' ? q.browse.free : q.noUpfront,
    typeof sns === 'boolean' ? q.browse.sns + ' · ' + (sns ? q.browse.required : q.browse.optional) : '',
    row.editorial.ai ? q.browse.ai + ' · ' + q.browse[row.editorial.ai] : ''].filter(Boolean).map(e).join(' · ')}</p>
<div class="card-footer"><p class="stamp">${e(t.checked)} · ${time(entry.last_checked_at,lang,false,row.deadline_timezone || 'UTC')}</p></div></article>`;
}

// Render editorial text and HTTPS citations, never embedded HTML.
function guideInline(value) {
  const pattern = /\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;
  let end = 0;
  let html = '';
  for (const match of value.matchAll(pattern)) {
    html += e(value.slice(end,match.index));
    if (match[2]) {
      let href;
      try { href = new URL(match[2]); } catch { /* leave invalid citations as text */ }
      html += href && href.protocol === 'https:' && !href.username && !href.password
        ? `<a href="${e(href.href)}" rel="noopener noreferrer">${e(match[1])}</a>`
        : e(match[0]);
    } else {
      html += match[3] ? `<strong>${e(match[3])}</strong>` : `<em>${e(match[4])}</em>`;
    }
    end = match.index + match[0].length;
  }
  return html + e(value.slice(end));
}

function guideBlock(block) {
  if (block.kind === 'table') {
    return `<div class="guide-table" role="region" aria-label="${e(block.caption)}" tabindex="0"><table>
<caption>${e(block.caption)}</caption><thead><tr>${block.head.map(cell => `<th scope="col">${e(cell)}</th>`).join('')}</tr></thead>
<tbody>${block.rows.map(([label,...values]) => `<tr><th scope="row">${e(label)}</th>${values.map(cell => `<td>${e(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  if (block.kind === 'h2' || block.kind === 'h3') return `<${block.kind}>${e(block.text)}</${block.kind}>`;
  return `<p>${guideInline(block.text)}</p>`;
}

async function editorialPages(lang) {
  const t = copy[lang];
  const q = t.quest;
  const entries = editorialEntries.filter(entry => entry.locales.includes(lang));
  const open = editorial.quests.filter(entry => entry.locales.includes(lang));
  const guides = editorial.guides.filter(entry => entry.locales.includes(lang));
  const link = (key, label = t.pages[key][0]) => `<a href="${url(lang,key)}">${e(label)}</a>`;
  const expiry = entry => `data-expiring="${expiryValue(entry)}" data-expire-when-stale="${e(entry.last_checked_at)}"`;
  const zone = entry => entry.deadline_timezone || undefined;
  const deadline = entry => deadlineText(entry,lang);
  const intro = key => `<header class="intro"><h1>${e(t.pages[key][0])}</h1><p class="lead">${e(t.pages[key][1])}</p></header>`;
  const guideItems = guides.map(entry => `<li><h3>${link('guides/' + entry.id,entry.copy[lang].title)}</h3><p>${e(entry.copy[lang].description)}</p></li>`).join('');
  const guidesLink = guides.length ? link('guides') : '';
  if (guides.length) {
    await page(lang,'guides',...t.pages.guides,`${intro('guides')}<ul class="giveaway-list">${guideItems}</ul><p>${lang === 'ja' ? link('sweepstakes','懸賞一覧へ') : link('opportunities')}</p>`, true, '', guideLocales);
  }

  for (const entry of entries) {
    const content = entry.copy[lang];
    const closed = entry.closed || expiration(entry) <= now;
    const active = open.includes(entry);
    const residencyNotice = entry.review.japan_eligible === 'not-stated' ? e(q.residencyUnconfirmed) : '';
    const key = 'opportunities/' + entry.id;
    const translated = !residencyNotice && entry.locales.length > 1
      ? '<br>' + eligibilityTranslation(lang,key) : '';
    const calendar = active ? await calendarLink('opportunities',entry,lang,content.title,zone(entry),'quests') : '';
    const from = url(lang,'quests/' + entry.id);
    const to = url(lang,key);
    redirectPage(from,to);
    redirects.push(from + 'deadline.ics ' + (calendar ? to + 'deadline.ics' : to) + ' 301');
    const related = open.filter(other => other.id !== entry.id)
      .sort((a,b) => Number(b.type === entry.type) - Number(a.type === entry.type)).slice(0,3);
    await page(lang,key,content.title,content.description,`<article class="article">
${breadcrumbs(lang,'opportunities',content.title)}<h1>${e(content.title)}</h1><p class="lead">${e(content.description)}</p>
<p class="notice"${entry.closed || entry.registration_capacity ? '' : ` data-quest-ended-notice="${expiryValue(entry)}"`}${closed ? '' : ' hidden'}>${e(q.ended)}</p>
${fields([
      [t.method,e(q.types[entry.type])], [q.task,e(content.task)],
      [t.eligibility,`${residencyNotice ? residencyNotice + '<br>' : ''}${e(content.eligibility)}${translated}`],
      [t.expense,`${e(q.noUpfront)}<br>${e(content.expenses)}`], [t.reward,`${editorialReward(entry,lang)}<br>${e(content.reward_terms)}`],
      [q.payment,e(content.payment)], [t.deadline,deadline(entry)],
      ...(entry.conditions?.ai ? [[q.browse.ai,e(q.browse[entry.conditions.ai])]] : []),
      [t.checked,time(entry.last_checked_at,lang,false,zone(entry))],
    ])}
${detailConditions(catalogById.get(entry.id), lang)}
${active ? `<div ${expiry(entry)} data-quest-listing><p><a href="${e(entry.official_url)}" rel="noopener noreferrer">${e(content.organizer)}</a></p>${calendar}</div>
<p class="notice" data-quest-closed hidden>${e(q.closed)}</p>` : closed ? '' : `<p class="notice" data-expiring="${expiryValue(entry)}">${e(q.closed)}</p>`}
<p><a href="${e(entry.review.evidence_url)}" rel="noopener noreferrer">${e(q.rules)}</a></p>
${related.length ? `<section data-expiry-section><h2>${e(q.browse.related)}</h2><ul data-expiry-list>${related.map(other => `<li ${expiry(other)}>${link('opportunities/' + other.id,other.copy[lang].title)}</li>`).join('')}</ul></section>` : ''}
<p>${[link('opportunities',q.browse.back),guidesLink].filter(Boolean).join(' · ')}</p></article>`, active, '', entry.locales);
  }
  const moreGuides = current => {
    const others = guides.filter(entry => entry.id !== current.id);
    const start = guides.findIndex(entry => entry.id === current.id);
    const next = others.slice(start).concat(others.slice(0,start)).slice(0,4);
    return next.length ? `<section class="related-guides" aria-labelledby="more-guides"><h2 id="more-guides">${e(t.guideExtras.more)}</h2>
<ul class="source-links">${next.map(entry => `<li>${link('guides/' + entry.id,entry.copy[lang].title)}</li>`).join('')}</ul></section>\n` : '';
  };
  for (const entry of guides) {
    const content = entry.copy[lang];
    const image = entry.image;
    await page(lang,'guides/' + entry.id,content.seo_title || content.title,content.description,`<article class="article">
${breadcrumbs(lang,'guides',content.title)}<h1>${e(content.title)}</h1><p class="lead">${e(content.description)}</p>
${image ? `<img class="guide-hero" src="/assets/guides/${e(image.file)}" alt="${e(image.alt[lang])}" width="${image.width}" height="${image.height}">` : ''}
${content.blocks ? content.blocks.map(guideBlock).join('') : content.sections.map(([heading,body]) => `<section><h2>${e(heading)}</h2><p>${e(body)}</p></section>`).join('')}
<p class="stamp">${e(t.checked)} · ${time(entry.last_checked_at,lang,false,'Asia/Tokyo')}</p>
<p><a href="${e(entry.source_url)}" rel="noopener noreferrer">${e(content.source_label)}</a></p>
${moreGuides(entry)}<p>${[link('sweepstakes',t.guideExtras.browse),...(lang === 'en' ? [link('opportunities')] : [])].join(' · ')}</p>
${jsonLd({
  '@context':'https://schema.org', '@type':'Article', headline:content.title, description:content.description, inLanguage:lang,
  datePublished:entry.published_at || entry.last_checked_at,
  dateModified:Date.parse(entry.published_at) > Date.parse(entry.last_checked_at) ? entry.published_at : entry.last_checked_at,
  mainEntityOfPage:origin.origin + url(lang,'guides/' + entry.id),
  ...(image ? {image:origin.origin + '/assets/guides/' + image.file} : {}),
  author:{'@type':'Organization', name:t.copyright, url:origin.origin + url(lang)},
  publisher:{'@type':'Organization', name:t.copyright, url:origin.origin + url(lang)},
  citation:entry.source_url,
})}</article>`, true, '', entry.locales);
  }
}

const consumer = rows.filter(row => row.category !== 'affiliate' || taskService(row));
const rewardRows = consumer.filter(row => row.category !== 'sweepstakes');
const recentQuests = editorial.quests.filter(entry => entry.locales.includes('en'))
  .map(entry => ({...editorialRecord(entry,'en'),provider:entry.copy.en.organizer}));
const recent = [...consumer,...recentQuests].filter(row => {
  const firstSeen = Date.parse(row.first_seen_at);
  return firstSeen >= now - 30 * 86_400_000 && firstSeen <= now;
})
  .sort((a,b) => b.first_seen_at.localeCompare(a.first_seen_at) || a.id.localeCompare(b.id));
const giveaways = consumer.filter(row => row.category === 'sweepstakes');
const japanGiveaways = catalogRecords.filter(isJapanGiveaway).sort(byClosingDay);
const confirmedJapanCount = japanGiveaways.filter(row => !inferredJapanAudience(row)).length;
console.log(JSON.stringify({pipeline:dataset.records.length, listings:rows.length, catalog:catalogRecords.length,
  japanGiveaways:japanGiveaways.length, confirmedJapanCount, residenceUnknown:japanGiveaways.length-confirmedJapanCount}));
const addedDate = row => row.added_at || row.first_seen_at;
const reviewShortcut = '<a class="review-shortcut" href="#new-cards">新着カード・保存済み</a>';
const japanClosing = japanGiveaways.filter(row => deadlineDay(row));
const japanRecent = japanGiveaways.filter(row => {
  const added = Date.parse(addedDate(row));
  return added >= now - 30 * 86_400_000 && added <= now;
})
  .sort((a,b) => Date.parse(addedDate(b)) - Date.parse(addedDate(a)) || a.id.localeCompare(b.id));
await page('ja',trackerPath,'懸賞の締切・応募管理ツール｜無料・登録不要',
  '懸賞の締切や応募状況、当選結果をブラウザで管理。毎日・毎週の未応募や締切までの日数を確認し、記録をJSONやCSVで保存できます。',
  trackerPage(),true,'',['ja']);
const featuredLimit = 3;
const featuredCutoff = now + 72 * 60 * 60 * 1000;
const featured = [
  ...giveaways.filter(row => hasDeadline(row) && expiration(row) >= featuredCutoff)
    .sort((a,b) => expiration(a) - expiration(b) || a.id.localeCompare(b.id)),
  ...giveaways.filter(row => !hasDeadline(row) && row.availability === 'ongoing'),
];
for (const lang of languages) {
  const t = copy[lang];
  const hapitasAd = hapitasUrl && now < Date.parse(hapitasDeadline)
    ? `<aside class="notice" data-affiliate-expires="${hapitasDeadline}" data-analytics-affiliate="hapitas-referral">
<p class="tag">${t.hapitas.label}</p><h2>${t.hapitas.title}</h2><p>${t.hapitas.body}</p>
${external(hapitasUrl,t.hapitas.cta,'affiliate_click')}
<p><a href="https://hapitas.jp/special/referral202611" rel="noopener noreferrer">${t.hapitas.terms}</a> · ${t.hapitas.deadline} ${time('2026-11-30T14:59:00Z',lang,true)}</p></aside>` : '';
  for (const code of countryCodes) {
    await page(lang,code.toLowerCase(),...countryPage(lang,code,catalogRecords,now,catalogVersion,dataset.generated_at));
  }
  await page(lang,'organizers',...organizerPage(lang,t.quest.organizerContact.subject,Boolean(twinkii)));
  const homeGuides = guidesFor(lang).slice(0,6);
  const guidesPreview = homeGuides.length ? `<section class="section" aria-labelledby="home-guides"><div class="section-heading"><h2 id="home-guides"><a href="${url(lang,'guides')}">${e(t.pages.guides[0])}</a></h2><p>${e(t.guideExtras.homeLead)}</p></div>
<ul class="giveaway-list">${homeGuides.map(entry => `<li><h3><a href="${url(lang,'guides/' + entry.id)}">${e(entry.copy[lang].title)}</a></h3><p>${e(entry.copy[lang].description)}</p></li>`).join('')}</ul></section>` : '';
  const rewardsPreview = `<section class="section"><div class="section-heading"><h2><a href="${url(lang,'rewards')}#rewards-comparison">${t.pages.rewards[0]}</a></h2><p>${t.rewardsLead}</p></div><div class="cards">${['freecash','infoq','rakuten-insight','research-panel','prolific'].map(id => rewardRows.find(row => row.id === id)).filter(Boolean).map(row => card(row,lang)).join('')}</div></section>`;
  if (lang === 'ja') {
    const section = (id, title, entries, link, linkLabel, empty) => `<section class="section japan-featured" aria-labelledby="${id}"><div class="section-heading"><h2 id="${id}">${title}</h2><a href="${link}">${linkLabel} →</a></div>
<div class="cards" data-expiry-list data-expiry-limit="${featuredLimit}"${entries.length ? '' : ' hidden'}>${entries.map((row,i) => card(row,lang,'',i >= featuredLimit)).join('')}</div>
<p data-expiry-empty${entries.length ? ' hidden' : ''}>${empty}</p></section>`;
    const title = '無料で応募できる懸賞';
    const description = '日本から無料で応募できる懸賞を、賞品と締切から探せます。';
    const home = `<header class="japan-home-heading"><h1>${title}</h1>
<div class="home-shortcuts"><a class="button" href="/ja/sweepstakes/">懸賞一覧をみる</a><a href="#new-giveaways">新着の懸賞へ ↓</a><a href="/ja/${trackerPath}/">締切・応募管理ツール</a><a href="/ja/sweepstakes/#email-only-giveaways">メールアドレスのみで応募</a>${reviewShortcut}</div></header>
${section('closing-giveaways', t.closing, japanClosing, '/ja/sweepstakes/', '締切順にみる', '現在、締切日が分かっている懸賞はありません。')}
${section('new-giveaways', '新着の懸賞', japanRecent, '/ja/recent/', '新着をもっとみる', t.recentEmpty)}
${!japanClosing.length && !japanRecent.length && japanGiveaways.length ? section('open-giveaways', '受付中の懸賞', japanGiveaways, '/ja/sweepstakes/', '一覧をみる', '') : ''}
${reviewHub('JP',true)}
${guidesPreview}${hapitasAd}`;
    await page(lang,'',title,description,home);
  } else await page(lang,'',t.tagline,t.lead,`<section class="hero"><div class="hero-copy"><p class="eyebrow">${t.cap}</p><h1>${t.tagline}</h1><p class="lead">${t.lead}</p>
<form class="home-search" role="search" action="${url(lang,'opportunities')}" method="get"><label class="sr-only" for="home-query">${t.search}</label><input id="home-query" type="search" name="q" maxlength="150" placeholder="${e(t.placeholder)}"><button type="submit">${t.searchSubmit}</button></form>
<div class="home-shortcuts"><a href="${url(lang,'sweepstakes')}#no-sns-giveaways">${e(t.sweepstakesGuide.shortcut)}</a><a href="${url(lang,'sweepstakes')}?easyApply=yes">${t.application.easyApply}</a><a href="${url(lang,'international')}">${t.pages.international[0]}</a><a href="${url(lang,'opportunities')}">${e(t.allListings)}</a><a href="${url(lang,'recent')}">${e(t.pages.recent[0])}</a>${guideLocales.includes(lang) ? `<a href="${url(lang,'guides')}">${e(t.pages.guides[0])}</a>` : ''}<a href="#browse-by-residence">${lang === 'ja' ? '居住国で探す' : 'Browse by country'}</a>${organizerLink(lang)}</div></div></section>
<section class="section featured"><div class="section-heading"><h2>${t.closing}</h2><a href="${url(lang,'sweepstakes')}">${t.browse} →</a></div>
<div class="cards" data-expiry-list data-expiry-limit="${featuredLimit}"${featured.length ? '' : ' hidden'}>${featured.map((row,index) => card(row,lang,'',index >= featuredLimit)).join('')}</div>
<p class="notice" data-expiry-empty${featured.length ? ' hidden' : ''}>${e(t.homeGiveawaysEmpty)} <a href="${url(lang,'sweepstakes')}">${e(t.browse)} →</a></p></section>
${countryNavigation(lang)}
${dataLink(lang,catalogVersion,dataset.generated_at)}
${genreLinks(lang,consumer)}${rewardsPreview}${guidesPreview}${hapitasAd}`);
  const recentRows = lang === 'ja' ? japanRecent : recent;
  const recentCopy = lang === 'ja' ? ['新着の懸賞','過去30日に追加した懸賞を、新しい順に掲載しています。'] : t.pages.recent;
  await page(lang,'recent',...recentCopy,`<header class="intro"><h1>${e(recentCopy[0])}</h1><p class="lead">${e(recentCopy[1])}</p>
<a class="text-link" href="${feedPath(lang)}">${e(t.rss.subscribe)}</a></header>
${lang === 'ja' ? `<div class="cards japan-recent-cards" data-expiry-list${recentRows.length ? '' : ' hidden'}>${recentRows.map(row => `<div ${listingExpiry(row)}><p class="added-date">${time(addedDate(row),lang)} 掲載</p>${card(row,lang)}</div>`).join('')}</div>` : `<ul class="recent-list" data-expiry-list${recentRows.length ? '' : ' hidden'}>${recentRows.map(row => `<li ${listingExpiry(row)}${row.editorial ? ` data-expire-when-stale="${e(row.last_checked_at)}"` : ''}><a href="${detail(lang,row)}">${e(row['title_' + lang])}</a>
<span>${e(row.provider)}</span><span>${time(row.first_seen_at,lang)}</span></li>`).join('')}</ul>`}
<p data-expiry-empty${recentRows.length ? ' hidden' : ''}>${e(t.recentEmpty)}</p>`,recentRows.length > 0);
  await write(feedPath(lang).slice(1),renderFeed({lang,origin:origin.origin,now,rows,
    quests:editorial.quests,dates:rssDates,copy:t.rss,deadlineLabel:t.deadline}));
  await editorialPages(lang);
  const pages = {
    opportunities: consumer,
    rewards: rewardRows,
    sweepstakes: consumer.filter(row => row.category === 'sweepstakes'),
    guaranteed: consumer.filter(row => row.certainty === 'guaranteed'),
    international: consumer.filter(row => row.eligibility_verified && (row.eligible_countries === 'worldwide' || (Array.isArray(row.eligible_countries) && row.eligible_countries.some(code => code !== 'JP')))),
    ...(legacyAffiliates ? {affiliates: rows.filter(row => row.category === 'affiliate' && !taskService(row))} : {}),
  };
  for (const [key, available] of Object.entries(pages)) {
    if (lang === 'ja' && key === 'sweepstakes') {
      const title = '日本の無料懸賞一覧';
      const description = '無料で応募できる日本向け懸賞を、賞品名・締切・SNS不要・メールアドレスのみの応募条件から探せます。公式の確認元と未確認条件を明記しています。';
      const guides = guidesFor(lang).length ? '<p class="section"><a href="/ja/guides/">応募ガイドを読む</a></p>' : '';
      await page(lang,key,title,description,`<header class="japan-list-heading"><h1>${title}</h1>${reviewShortcut}</header>
<p class="small"><a href="/ja/${trackerPath}/">締切・応募管理ツール</a>　公式の応募条件を確認できた掲載です。居住条件など未確認の項目は明記します。<a href="#email-only-giveaways">メールアドレスのみで応募できる懸賞</a></p>
${japanDirectory(japanGiveaways)}${japanEmailOnlyGuide(japanGiveaways)}${reviewHub('JP',true)}${guides}
<p class="small">確認できていない条件は不要とは限りません。応募はご本人が公式ページで行ってください。</p>`);
      continue;
    }
    const [title, description] = t.pages[key];
    const sweepstakes = key === 'sweepstakes';
    const genres = key === 'opportunities'
      ? [...available,...editorial.quests.filter(entry => entry.locales.includes(lang)).map(entry => ({category:entry.type}))]
      : available;
    await page(lang,key,title,description,`<header class="intro"><h1>${e(title)}</h1>${sweepstakes ? `<a class="text-link" href="${url(lang,'opportunities')}">${e(t.sweepstakesGuide.allListings)}</a>` : `<p class="lead">${e(description)}</p>`}
${key === 'opportunities' && guideLocales.includes(lang) ? `<a href="${url(lang,'guides')}">${e(t.pages.guides[0])}</a>` : ''}${key === 'opportunities' && lang === 'ja' ? '<p class="small">メールアドレスのみで応募できる懸賞は、SNS・会員登録や他の必須手順がないと確認した案件だけを絞り込みます。<a href="/ja/sweepstakes/#email-only-giveaways">無料懸賞の確認済み一覧・条件を見る</a></p>' : ''}${key === 'affiliates' ? `<a href="${url(lang,'rewards')}">${t.pages.rewards[0]} →</a>` : ''}</header>${sweepstakes || key === 'opportunities' ? countryNavigation(lang) : ''}${key === 'opportunities' ? reviewHub('all') : ''}${sweepstakes || key === 'opportunities' ? genreLinks(lang,genres,sweepstakes) : ''}${key === 'rewards' ? rewardsGuide(lang,available) + rewardsSponsorLink(lang,available) : ''}${directory(lang,available,sweepstakes,key === 'opportunities')}${sweepstakes ? sweepstakesGuide(lang,available) + rewardsGuideLink(lang) : ''}`,key === 'rewards' || available.length > 0 || key === 'opportunities' && editorial.quests.some(entry => entry.locales.includes(lang)),
      sweepstakes && available.length ? mastheadResidence(lang,available) : '');
  }
  for (const key of secondary.filter(key => !['affiliates','guaranteed'].includes(key))) {
    const [title, description] = t.pages[key];
    const sections = t.articles[key].map(([heading, body]) => `<h2>${e(heading)}</h2><p>${e(body)}</p>`).join('');
    await page(lang,key,title,description,`<article class="article"><h1>${e(title)}</h1><p class="lead">${e(description)}</p>
${sections}${key === 'privacy' && lang === 'ja' ? `<h2>懸賞の締切・応募管理ツール</h2><p>記録はお使いのブラウザ内のローカルストレージに保存されます。入力内容を当サイトのサーバーやアクセス解析サービスに送信することはありません。ブラウザのサイトデータを消去すると記録も消えます。書き出したファイルはご自身で管理してください。</p>` : ''}
${key === 'privacy' ? `<p><a href="https://policies.google.com/technologies/partner-sites?hl=${lang}" rel="noopener noreferrer">${t.analytics.googlePolicy}</a></p>` : ''}
${key === 'privacy' && analytics ? `<p><button type="button" data-analytics-settings>${t.analytics.settings}</button></p>` : ''}${['contact','privacy','disclosure'].includes(key) ? `<p>${t.legalContact} · ${address}</p>` : ''}</article>`);
  }
  if (twinkii && !rows.some(row => row.id === twinkiiId)) {
    const title = twinkii['title_' + lang];
    const summary = lang === 'ja'
      ? 'スマホゲーム「トゥインキィー」のハイスコアを競った大会です。上位3名と抽選で選ばれた2名がAmazonギフトカードの対象でした。'
      : 'A high-score contest for the mobile game Twinkii. Amazon gift cards were offered to the top three players and two entrants drawn at random.';
    const closed = lang === 'ja' ? '受付終了' : 'Entries closed';
    await page(lang,'opportunities/' + twinkiiId,title,closed + ' · ' + summary,`<article class="article detail">
${breadcrumbs(lang,'sweepstakes',title)}
<header class="detail-heading"><h1>${e(title)}</h1><p class="provider">${e(twinkii.provider)}</p></header>
<p class="notice">${e(closed)}</p><p class="lead">${e(summary)}</p>
${fields([[t.deadline,deadlineText(twinkii,lang)]])}
<p><a href="${e(twinkii.source_url)}" rel="noopener noreferrer">${lang === 'ja' ? '主催者の大会告知' : 'Organizer’s contest announcement'}</a></p>
<p><a href="${url(lang,'sweepstakes')}">${lang === 'ja' ? '懸賞一覧へ' : 'Browse giveaways'}</a></p></article>`,false);
  }
  for (const row of rows) {
    const calendar = row.verification_status === 'verified'
      ? await calendarLink('opportunities',row,lang,row['title_' + lang],row.deadline_timezone) : '';
    await page(lang,'opportunities/' + row.id,row['title_' + lang],row['description_' + lang],details(lang,row,calendar));
  }
}
// Keep both home URLs usable, with a single indexable Japanese canonical.
await copyFile(dist + '/ja/index.html', dist + '/index.html');
await write('404.html', `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta name="robots" content="noindex"><link rel="stylesheet" href="/assets/style.css"><title>404 | Freebie Trail / 懸賞さんぽ</title></head>
<body><main class="wrap intro"><h1>Page unavailable</h1><p lang="ja">ページを表示できません。</p>
<div class="actions"><a href="/ja/" lang="ja">日本語ホーム</a><a href="/en/">English home</a></div></main></body></html>`);
await write('_redirects', redirects.join('\n') + '\n');
await write('robots.txt', configured ? `User-agent: *\nAllow: /\nSitemap: ${origin.origin}/sitemap.xml\n` : 'User-agent: *\nDisallow: /\n');
await write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${maps.map(({path,page:key,locales}) => `<url><loc>${origin.origin}${path}</loc>${alternates(key,locales).map(([lang,href]) =>
  `<xhtml:link rel="alternate" hreflang="${lang}" href="${origin.origin}${href}"/>`).join('')}</url>`).join('\n')}
</urlset>\n`);
// Complete rendering before updating output. Preserve directories watched by Wrangler dev.
const generated = new Set(await readdir(dist, {recursive:true}));
await mkdir(destination, {recursive:true});
await cp(dist, destination, {recursive:true});
for (const item of await readdir(destination, {recursive:true, withFileTypes:true})) {
  if (!item.isFile()) continue;
  const file = resolve(item.parentPath, item.name);
  if (!generated.has(relative(destination,file))) await rm(file);
}
await rm(dist, {recursive:true, force:true});
console.log(`Built ${maps.length} localized pages with ${rows.length} listings.`);
