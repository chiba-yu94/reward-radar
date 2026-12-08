import {deadlineLabel, japanDaysLeft} from './deadlines.mjs';
import {expiration, freshness, timestamp} from './domain.mjs';

export const dateCopy = {
  ja:{stale:'確認から30日以上経過しました。参加前に公式情報を確認してください。', ended:'掲載期間は終了しました。', age:days => `${days}日経過`},
  en:{stale:'Last checked 30 or more days ago. Confirm the current terms with the provider.', ended:'This listing has ended.', age:days => `${days} days elapsed`},
};

// The initial HTML and cached pages use the same state and elapsed-time rules.
export function updateDates(root, now, lang) {
  const t = dateCopy[lang] || dateCopy.en;
  for (const remaining of root.querySelectorAll('[data-remaining-day]')) {
    const {remainingDay, remainingZone, remainingAt} = remaining.dataset;
    const spec = remainingAt ? {deadline_at:remainingAt, deadline_timezone:remainingZone}
      : {deadline_date:remainingDay, deadline_calendar_timezone:remainingZone};
    const label = japanDaysLeft(spec, now);
    remaining.textContent = label;
    remaining.hidden = !label;
  }
  for (const time of root.querySelectorAll('[data-deadline-date]')) {
    time.textContent = deadlineLabel({deadline_date:time.dataset.deadlineDate,deadline_calendar_timezone:time.dataset.deadlineZone},lang,now);
  }
  const countryEmpty = root.querySelector('[data-country-empty]');
  if (countryEmpty) {
    let open = 0;
    for (const card of root.querySelectorAll('[data-country-record]')) {
      const end = card.dataset.countryUntil;
      card.hidden = Boolean(end && Number(end) <= now);
      if (!card.hidden) open++;
    }
    countryEmpty.hidden = open > 0;
  }
  for (const element of root.querySelectorAll('[data-last-checked]')) {
    const status = freshness({last_checked_at:element.dataset.lastChecked}, now);
    if (element.hasAttribute('data-age')) element.textContent = status.days === null ? '' : t.age(status.days);
    else {
      element.hidden = status.state !== 'stale';
      element.textContent = element.hidden ? '' : t.stale;
    }
  }
  for (const element of root.querySelectorAll('[data-affiliate-expires]')) {
    element.hidden = timestamp(element.dataset.affiliateExpires) <= now;
  }
  for (const element of root.querySelectorAll('[data-record], [data-expiring]')) {
    const end = expiration({deadline:element.dataset.deadline || element.dataset.expiring});
    const guideStale = element.hasAttribute('data-expire-when-stale') &&
      freshness({last_checked_at:element.dataset.expireWhenStale},now).state !== 'fresh';
    element.hidden = element.hasAttribute('data-unavailable') || end <= now || guideStale || timestamp(element.dataset.affiliateExpires) <= now;
    if (element.hasAttribute('data-quest-listing')) element.nextElementSibling.hidden = !element.hidden || end <= now;
  }
  for (const list of root.querySelectorAll('[data-expiry-list]')) {
    const visibleItem = ':scope > :not([hidden])';
    const limit = Number(list.dataset.expiryLimit);
    if (limit > 0) {
      // The expiry pass above frees slots for the next available items.
      const items = Array.from(list.querySelectorAll(visibleItem));
      for (const item of items.slice(limit)) item.hidden = true;
    }
    list.hidden = !list.querySelector(visibleItem);
    const empty = list.parentElement.querySelector('[data-expiry-empty]');
    if (empty) empty.hidden = !list.hidden;
    else list.parentElement.hidden = list.hidden;
  }
  const questEnded = root.querySelector('[data-quest-ended-notice]');
  if (questEnded) questEnded.hidden = timestamp(questEnded.dataset.questEndedNotice) > now;
  const ended = root.querySelector('[data-ended]');
  if (ended) {
    const action = root.querySelector('.entry-action[data-expiring]');
    const isEnded = timestamp(ended.dataset.closedAt || action?.dataset.expiring) <= now;
    ended.hidden = !isEnded;
    ended.textContent = isEnded ? t.ended : '';
  }
}
