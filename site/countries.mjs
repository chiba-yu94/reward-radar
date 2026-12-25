import {campaignNotice, campaignLinkLabel, conditionFields, matchesResidence} from './conditions.mjs';
import {deadlineExpiry, deadlineLabel} from './deadlines.mjs';
import {email} from './locales.mjs';

export const countryCodes = ['JP', 'US', 'GB'];
const labels = {
  ja: {
    names:{JP:'日本', US:'米国', GB:'英国'}, navigation:'居住国で探す', any:'国を指定しない',
    remembered:'前回の選択', reset:'端末に記憶した国を消す', organizer:'主催者の方へ',
    countryTitle:name => name + '在住者向けの募集',
    intro:{
      JP:'日本の居住者を対象に含む募集です。都道府県の指定、年齢、賞品の配送先は案件ごとにご確認ください。',
      US:'米国の居住者を対象に含む募集です。対象州、ワシントンD.C.や米領土の扱い、年齢、配送先を各案件でご確認ください。',
      GB:'英国の居住者を対象に含む募集です。北アイルランドなど地域ごとの対象範囲、年齢、配送先を各案件でご確認ください。',
    },
    open:'受付中の募集', empty:'現在、この国の居住条件を確認できた受付中の募集はありません。',
    entryNote:'応募手続きはご本人が主催者の公式ページで行ってください。当サイトとAIによる代理応募はありません。',
    detail:'募集の詳細', official:'公式の応募先', deadline:'締切', noDeadline:'締切未確認', eligibility:'応募条件',
    data:'公開データ（JSON）', schema:'スキーマ', generated:'生成日時',
    organizerIntro:'無料掲載の依頼は、日本在住の方が応募できる懸賞・公募に限ります。スポンサーに関するお問い合わせも受け付けています。',
    request:'無料掲載の依頼', requestBody:'海外の主催者でも、日本在住の方が応募できる企画はご依頼いただけます。企画名、公式の募集ページ、日本を含む対象国・地域、応募条件、締切、賞品をお知らせください。公式の募集要項を確認して掲載を判断します。',
    requestAction:'掲載依頼のメールを作成', sponsor:'スポンサー相談', sponsorBody:'広告や協賛をご希望の方は、企画の概要、対象地域、ご希望の期間を添えてご相談ください。',
    sponsorAction:'スポンサー相談のメールを作成', example:'掲載例', exampleBody:'スマホゲーム「トゥインキィー」のハイスコア大会では、応募条件、賞品、主催者の告知を日英で案内しました。',
    jaExample:'日本語の掲載ページ', enExample:'英語の掲載ページ', closed:'受付終了',
  },
  en: {
    names:{JP:'Japan', US:'United States', GB:'United Kingdom'}, navigation:'Browse by country of residence', any:'All countries',
    remembered:'Previous choice', reset:'Forget saved country', organizer:'For organizers',
    countryTitle:name => 'Opportunities for residents of ' + (name === 'Japan' ? '' : 'the ') + name,
    intro:{
      JP:'These listings include residents of Japan. Check each offer for prefecture restrictions, age limits and prize delivery areas.',
      US:'These listings include US residents. Check which states, DC and US territories are covered, along with age limits and delivery areas.',
      GB:'These listings include UK residents. Check which UK nations are covered, including Northern Ireland, along with age limits and delivery areas.',
    },
    open:'Open opportunities', empty:'There are currently no open listings with verified residency terms for this country.',
    entryNote:'Enter on the organizer’s official website yourself. Freebie Trail and AI tools do not submit entries on your behalf.',
    detail:'Listing details', official:'Official entry page', deadline:'Deadline', noDeadline:'Deadline unconfirmed', eligibility:'Entry requirements',
    data:'Public data (JSON)', schema:'Schema', generated:'Generated',
    organizerIntro:'We accept listing requests only for giveaways and competitions open to residents of Japan. We also welcome sponsorship inquiries.',
    request:'Request a free listing', requestBody:'Organizers based outside Japan are welcome to submit a campaign if residents of Japan can enter. Send the campaign name, official rules, eligible locations including Japan, entry requirements, deadline and prizes. We review the official rules before deciding whether to publish.',
    requestAction:'Email a listing request', sponsor:'Sponsorship inquiries', sponsorBody:'For advertising or sponsorship, include a brief description of your proposal, the regions you want to reach and your preferred dates.',
    sponsorAction:'Email about sponsorship', example:'Listing example', exampleBody:'Our Japanese and English listings for the Twinkii mobile game’s high-score contest covered the entry terms and prizes and linked to the organizer’s announcement.',
    jaExample:'Listing in Japanese', enExample:'Listing in English', closed:'Entries closed',
  },
};
const escape = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
const twinkiiId = 'twinkii-high-score-contest-3';

export function organizerLink(lang) {
  return `<a href="/${lang}/organizers/">${labels[lang].organizer}</a>`;
}

export function countryNavigation(lang, current = '') {
  const t = labels[lang];
  const links = countryCodes.map(code => `<a data-residence-choice="${code}" href="/${lang}/${code.toLowerCase()}/"${code === current ? ' aria-current="page"' : ''}>${t.names[code]}</a>`);
  return `<nav id="browse-by-residence" class="residence-navigation" data-residence-nav aria-label="${t.navigation}"><strong>${t.navigation}</strong>
${links.join(' ')} <a data-residence-choice="" href="/${lang}/opportunities/">${t.any}</a>
<span data-residence-memory hidden><span>${t.remembered} · <span data-residence-name></span></span> <button type="button" data-residence-reset>${t.reset}</button></span></nav>`;
}

export function dataLink(lang, version, generated) {
  const t = labels[lang];
  return `<p class="public-data"><a href="/opportunities.json" type="application/json">${t.data}</a> <span>${t.schema} ${escape(version)} · ${t.generated} <time datetime="${escape(generated)}">${escape(generated)}</time></span></p>`;
}

// Both detail pages and the fixed country URLs render the public catalog's terms.
export function eligibilityFacts(record, lang) {
  if (!record) return '';
  const fields = conditionFields(record.eligibility_conditions, lang);
  return `<dl class="facts country-facts">${fields.map(([label, value]) =>
    `<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>`;
}

export function detailConditions(record, lang) {
  return record ? `<section class="catalog-conditions"><h2>${labels[lang].eligibility}</h2>${eligibilityFacts(record, lang)}</section>` : '';
}

function countryCard(record, lang, now) {
  const t = labels[lang];
  const title = escape(record['title_' + lang]);
  const detail = `/${lang}/opportunities/${encodeURIComponent(record.id)}/`;
  const cutoff = deadlineExpiry(record);
  const deadline = record.deadline_at || record.deadline_local_datetime || record.deadline_date;
  const dayAttributes = record.deadline_date && record.deadline_calendar_timezone
    ? ` data-deadline-date="${escape(record.deadline_date)}" data-deadline-zone="${escape(record.deadline_calendar_timezone)}"` : '';
  const deadlineText = deadlineLabel(record, lang, now) || t.noDeadline;
  return `<article class="card country-card" data-country-record="${escape(record.id)}" data-round-id="${escape(record.round_id)}" data-official-url="${escape(record.official_url)}"${Number.isFinite(cutoff) ? ` data-country-until="${cutoff}"` : ''}>
<h3><a href="${detail}">${title}</a></h3><p class="card-summary">${escape(record['description_' + lang])}</p>
${campaignNotice(record,lang) ? '<p class="notice" data-organizer-unverified>' + escape(campaignNotice(record,lang)) + '</p>' : ''}
<p class="country-deadline"><strong>${t.deadline}</strong> · ${deadline ? `<time data-country-deadline${dayAttributes} datetime="${escape(deadline)}">${escape(deadlineText)}</time>` : `<span data-country-deadline>${escape(deadlineText)}</span>`}</p>
${eligibilityFacts(record, lang)}
<div class="actions card-footer"><a class="button" href="${escape(record.official_url)}" target="_blank" rel="noopener noreferrer">${campaignLinkLabel(record,lang,t.official)}</a><a href="${detail}">${t.detail}</a></div></article>`;
}

export function reviewHub(scope, japanGiveaways = false) {
  return `<section data-review-hub data-review-scope="${scope}"${japanGiveaways ? ' id="new-cards" data-japan-giveaways' : ''} hidden></section>`;
}

export function countryPage(lang, code, records, now, version, generated) {
  const t = labels[lang];
  const title = t.countryTitle(t.names[code]);
  const open = records.filter(record => record.locales.includes(lang) &&
    matchesResidence(record.eligibility_conditions, code) && deadlineExpiry(record) > now);
  const body = `<header class="intro"><h1>${title}</h1><p class="lead">${t.intro[code]}</p></header>
${countryNavigation(lang, code)}
${reviewHub(code)}
<section class="section country-opportunities" data-country="${code}" aria-labelledby="country-open"><h2 id="country-open">${t.open}</h2>
<div class="cards" data-country-list>${open.map(row => countryCard(row, lang, now)).join('')}</div>
<p class="notice" data-country-empty${open.length ? ' hidden' : ''}>${t.empty}</p></section>
<p class="small">${t.entryNote}</p>
${dataLink(lang, version, generated)}`;
  return [title, t.intro[code], body];
}

export function organizerPage(lang, listingSubject, sampleAvailable) {
  const t = labels[lang];
  const mail = (subject, label) => `<a href="mailto:${email}?subject=${escape(encodeURIComponent(subject))}">${label}</a>`;
  const body = `<article class="article organizers"><h1>${t.organizer}</h1><p class="lead">${t.organizerIntro}</p>
<section><h2>${t.request}</h2><p>${t.requestBody}</p><p>${mail(listingSubject, t.requestAction)}</p></section>
<section><h2>${t.sponsor}</h2><p>${t.sponsorBody}</p><p>${mail(t.sponsor, t.sponsorAction)}</p></section>
${sampleAvailable ? `<section data-closed-example><h2>${t.example}</h2><h3>${lang === 'ja' ? '第3回トゥインキィー ハイスコア王' : 'Twinkii High Score Contest #3'} · ${t.closed}</h3>
<p>${t.exampleBody}</p><p class="actions"><a href="/ja/opportunities/${twinkiiId}/" hreflang="ja">${t.jaExample}</a> <a href="/en/opportunities/${twinkiiId}/" hreflang="en">${t.enExample}</a></p></section>` : ''}</article>`;
  return [t.organizer, t.organizerIntro, body];
}
