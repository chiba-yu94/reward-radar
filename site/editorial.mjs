import {expiration, freshness, timestamp} from './domain.mjs';
import {languages} from './locales.mjs';

const text = value => typeof value === 'string' && Boolean(value.trim());
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const imageFile = /^[a-z0-9]+(?:-[a-z0-9]+)*\.(?:jpg|webp)$/;
const rewardTypes = {
  interview:['completion'],
  'user-test':['completion'],
  design:['selection','prize'],
  'game-design':['selection','prize'],
  writing:['selection','prize'],
  'visual-art':['selection','prize'],
  'photo-video':['selection','prize'],
  'skill-bounty':['completion','selection','prize'],
};

function https(value) {
  if (!text(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function requireEditorial(valid, message) {
  if (!valid) throw new Error('Invalid editorial data: ' + message);
}

function approved(entries, privateStatuses) {
  requireEditorial(Array.isArray(entries), 'expected a list');
  const ids = new Set();
  return entries.filter(entry => {
    requireEditorial(typeof entry?.id === 'string' && slug.test(entry.id) && !ids.has(entry.id), 'missing or duplicated slug');
    requireEditorial(entry.status === 'approved' || privateStatuses.includes(entry.status), entry.id + ': status');
    ids.add(entry.id);
    return entry.status === 'approved';
  });
}

function translations(entry, fields) {
  const locales = Object.keys(entry.copy || {});
  requireEditorial(locales.length && locales.every(lang => languages.includes(lang) &&
    fields.every(field => text(entry.copy[lang]?.[field]))), entry.id + ': translation');
  return languages.filter(lang => locales.includes(lang));
}

export function publicEditorial(input, now, wasPublished = () => false) {
  requireEditorial(Array.isArray(input.quests), 'expected a list');
  const historic = input.quests.map(quest => {
    if (!quest) return quest;
    const closed = quest.status === 'closed' && wasPublished(quest.id);
    return {...quest, status:closed ? 'approved' : quest.status, closed};
  });
  const reviewedQuests = approved(historic, ['candidate','closed']).filter(quest => {
    const end = expiration(quest);
    const residence = quest.review?.japan_eligible;
    requireEditorial(Object.hasOwn(rewardTypes,quest.type) && rewardTypes[quest.type].includes(quest.reward?.kind) &&
      Number.isFinite(quest.reward.amount) && quest.reward.amount > 0 && /^[A-Z]{3}$/.test(quest.reward.currency) &&
      (quest.reward.maximum === undefined || typeof quest.reward.maximum === 'boolean'),
    quest.id + ': task or reward');
    const capacity = quest.registration_capacity !== undefined;
    const validWindow = capacity
      ? quest.type === 'skill-bounty' && quest.reward.kind === 'prize' &&
        Number.isSafeInteger(quest.registration_capacity) && quest.registration_capacity > 0 &&
        quest.deadline === null && !quest.deadline_at && !quest.deadline_date && !quest.deadline_local_datetime &&
        !quest.deadline_timezone && !quest.deadline_date_only && end === Infinity
      : Number.isFinite(end);
    requireEditorial(validWindow && (quest.deadline_date_only === undefined || typeof quest.deadline_date_only === 'boolean') &&
      Number.isFinite(timestamp(quest.last_checked_at)) &&
      (quest.closed || quest.review?.accepting === true) && (residence === true || residence === 'not-stated') &&
      quest.review?.no_upfront_cost === true && quest.review?.payment_verified === true &&
      https(quest.official_url) && https(quest.review.evidence_url),
    quest.id + ': open period, eligibility, cost, payment or source');
    if (quest.type === 'skill-bounty') {
      const terms = quest.conditions;
      const reviewedAt = timestamp(quest.last_checked_at);
      requireEditorial(residence === true && typeof terms?.sns === 'boolean' &&
        (['allowed','required','prohibited'].includes(terms.ai) || (capacity && terms.ai === null)) &&
        terms.free === true && text(terms.entry_method) &&
        Array.isArray(terms.eligible_countries) && terms.eligible_countries.includes('JP') &&
        terms.eligible_countries.every(code => /^[A-Z]{2}$/.test(code)) &&
        text(terms.payment_method) && Array.isArray(terms.requirements) && terms.requirements.length > 0 &&
        terms.requirements.every(text) && quest.review?.no_upfront_cost === true &&
        quest.review?.safe_non_security === true &&
        (capacity || Boolean(quest.deadline_timezone)) &&
        Number.isFinite(reviewedAt) && reviewedAt < end,
      quest.id + ': skill bounty conditions or editorial review');
    }
    return timestamp(quest.last_checked_at) <= now;
  }).map(quest => ({...quest, locales:translations(quest,
    ['title','description','task','eligibility','expenses','reward_terms','payment','organizer'])}))
    .sort((a,b) => expiration(a) - expiration(b) || a.id.localeCompare(b.id));
  const ended = quest => quest.closed || expiration(quest) <= now;
  const quests = reviewedQuests.filter(quest => !ended(quest) && freshness(quest,now).state === 'fresh');
  const endedQuests = reviewedQuests.filter(ended).reverse();
  const staleQuests = reviewedQuests.filter(quest => !ended(quest) && freshness(quest,now).state === 'stale'
    && wasPublished(quest.id));

  const guides = approved(input.guides, ['draft']).map(guide => {
    const locales = translations(guide,['title','description','source_label']);
    requireEditorial(locales.length === languages.length, guide.id + ': guide requires Japanese and English copy');
    requireEditorial(https(guide.source_url) && Number.isFinite(timestamp(guide.last_checked_at)) &&
      locales.every(lang => {
        const {sections,blocks,seo_title} = guide.copy[lang];
        if (seo_title !== undefined && !text(seo_title)) return false;
        if (blocks === undefined) return Array.isArray(sections) && sections.length && sections.every(section =>
          Array.isArray(section) && section.length === 2 && section.every(text));
        return sections === undefined && Array.isArray(blocks) && blocks.length > 0 && blocks.every(block => {
          if (['h2','h3','p'].includes(block?.kind)) return text(block.text);
          return block?.kind === 'table' && text(block.caption) && Array.isArray(block.head)
            && block.head.length >= 2 && block.head.every(text) && Array.isArray(block.rows) && block.rows.length > 0
            && block.rows.every(row => Array.isArray(row) && row.length === block.head.length && row.every(text));
        });
      }), guide.id + ': source, date or sections');
    if (guide.image !== undefined) {
      const image = guide.image;
      requireEditorial(typeof image?.file === 'string' && imageFile.test(image.file) &&
        [image.width,image.height].every(size => Number.isSafeInteger(size) && size > 0) &&
        languages.every(lang => text(image.alt?.[lang])), guide.id + ': guide image requires a local JPEG or WebP, dimensions and Japanese and English alt text');
    }
    return {...guide, locales};
  });
  return {quests, endedQuests, staleQuests, guides};
}
