import {listingConditions} from './conditions.mjs';
import {publicDeadline} from './deadlines.mjs';
import {emailOnlyEvidence} from './domain.mjs';

// The URL ID belongs to the published page. Editors may give a recurring page
// a new round and addition date without changing links to the page itself.
export const catalogVersion = '2.0';

function identity(row, firstPublication) {
  const round = row.round_id ?? row.id;
  if (typeof round !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(round)) {
    throw new Error('Invalid publication round: ' + row.id);
  }
  const revision = row.terms_revision ?? 1;
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('Invalid terms revision: ' + row.id);
  return {terms_revision:revision, round_id:round, added_at:row.round_added_at ?? firstPublication ?? row.first_seen_at ?? null};
}

function publicationTime(dates, path, locales) {
  const first = Math.min(...locales.map(lang => dates.get(lang + '/' + path) ?? Infinity));
  return Number.isFinite(first) ? new Date(first).toISOString() : null;
}

export function catalogRecord(row, dates, now) {
  const locales = row.locales ?? ['ja','en'];
  const quest = Boolean(row.copy && row.review);
  const {regional_terms, ...structured} = row;
  const source = quest ? {
    id:row.id, category:row.type, listing_type:'editorial', locales,
    official_url:row.official_url, source_url:row.review.evidence_url,
    verification_status:'verified', availability:'accepting', last_checked_at:row.last_checked_at,
    reward_type:row.reward.kind, reward_currency:row.reward.currency, reward_amount:row.reward.amount,
    reward_conditions:Object.fromEntries(locales.map(lang => [lang,row.copy[lang].reward_terms])),
    ...Object.fromEntries(locales.flatMap(lang => ['title','description','eligibility'].map(key =>
      [key + '_' + lang,row.copy[lang][key]]))),
  } : {...structured, locales, listing_type:'opportunity'};
  const datespec = publicDeadline(row);
  const first = publicationTime(dates, (quest ? 'quests/' : 'opportunities/') + row.id, locales);
  const eligibility = listingConditions(row);
  return {
    ...source, ...identity(row,first), eligibility_conditions:eligibility,
    email_only_entry:emailOnlyEvidence({...row,eligibility_conditions:eligibility}, now),
    ...datespec, deadline:datespec.deadline_at, deadline_date_only:datespec.deadline_time_status === 'unconfirmed' && Boolean(datespec.deadline_date),
  };
}
