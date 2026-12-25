import {timestamp} from './domain.mjs';

const affiliateBannerHosts = new Set(['hbb.afl.rakuten.co.jp','infoq.jp','a.impactradius-go.com']);

export function validatePublic(dataset, taxonomy, now) {
  const fail = message => {throw new Error(`Invalid public dataset: ${message}`);};
  if (!Number.isFinite(timestamp(dataset.generated_at)) || !Array.isArray(dataset.records) || !dataset.records.length) fail('generation or records');
  const ids = new Set();
  for (const row of dataset.records) {
    if (typeof row.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.id) || ids.has(row.id)) fail('duplicate or unsafe ID');
    ids.add(row.id);
    if (!taxonomy.categories.includes(row.category) || (row.prize_category != null && !taxonomy.prizes.includes(row.prize_category))) fail(`${row.id}: classification`);
    const checked = timestamp(row.last_checked_at);
    if (!Number.isFinite(checked) || checked > now + 300000 || timestamp(row.stale_at) !== checked + 30 * 86400000) fail(`${row.id}: verification dates`);
    if (row.deadline != null && !Number.isFinite(timestamp(row.deadline))) fail(`${row.id}: deadline`);
    const values = [row.deadline,row.deadline_date,row.deadline_local_datetime].filter(value => value != null);
    if (values.length > 1 || (row.availability === 'ongoing' && values.length)) fail(`${row.id}: conflicting deadline`);
    if (row.deadline_date != null && !Number.isFinite(timestamp(row.deadline_date + 'T00:00:00Z'))) fail(`${row.id}: deadline date`);
    if (row.deadline_local_datetime != null) {
      const local = row.deadline_local_datetime;
      if (row.deadline_timezone || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(local) ||
          !Number.isFinite(timestamp(local + (local.length === 16 ? ':00Z' : 'Z')))) fail(`${row.id}: local deadline`);
    }
    for (const key of ['eligible_countries','shipping_countries','service_countries','promotion_countries','excluded_countries']) {
      const countries = row[key];
      if (countries == null || key === 'eligible_countries' && countries === 'worldwide') continue;
      if (!Array.isArray(countries) || !countries.length || countries.some(code=>!taxonomy.countries.includes(code)) || new Set(countries).size !== countries.length) fail(`${row.id}: ${key}`);
    }
    if (row.eligibility_verified !== (row.eligible_countries != null)) fail(`${row.id}: eligibility`);
    for (const key of ['official_url','source_url','affiliate_url']) {
      if (key === 'affiliate_url' && row[key] == null) continue;
      let url;
      try {url = new URL(row[key]);} catch {fail(`${row.id}: ${key}`);}
      if (url.protocol !== 'https:' || url.username || url.password) fail(`${row.id}: ${key}`);
    }
    for (const lang of ['ja','en']) for (const key of ['title','description','eligibility']) {
      if (typeof row[`${key}_${lang}`] !== 'string' || !row[`${key}_${lang}`].trim()) fail(`${row.id}: ${key}_${lang}`);
    }
    if (row.campaign_verified === true && row.organizer_verified === false) {
      const basis = row.campaign_verification_basis;
      if (row.category !== 'sweepstakes' || row.required_expense?.kind !== 'free' || row.affiliate_url ||
          basis?.kind !== 'reviewed-platform' || basis.source_url !== row.official_url ||
          !row.description_ja.includes('主催者未確認') || !row.description_en.includes('Organizer unverified') ||
          !row.eligibility_ja.includes('主催者未確認') || !row.eligibility_en.includes('Organizer unverified')) {
        fail(`${row.id}: unverified organizer needs campaign evidence and notice`);
      }
    }
    if (row.affiliate_url && (!Number.isFinite(timestamp(row.affiliate_expires_at)) || row.affiliate_approval_status !== 'approved')) fail(`${row.id}: affiliate approval`);
    if (row.affiliate_banner != null) {
      const {src, width, height, href = row.affiliate_url} = row.affiliate_banner;
      let image, link;
      try {image = new URL(src); link = new URL(href);} catch {fail(`${row.id}: affiliate banner`);}
      if (!row.affiliate_url || image.protocol !== 'https:' || image.port || image.username || image.password ||
          link.protocol !== 'https:' || link.port || link.username || link.password || link.hostname !== new URL(row.affiliate_url).hostname ||
          !affiliateBannerHosts.has(image.hostname) || [width,height].some(value=>!Number.isInteger(value) || value < 1 || value > 1200)) {
        fail(`${row.id}: affiliate banner`);
      }
    }
  }
}
