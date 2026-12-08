"""Keep search routing, official evidence and editorial decisions in the private discovery artifacts."""
from collections import Counter
from copy import deepcopy
from dataclasses import dataclass
import re
from urllib.parse import unquote_plus
from zoneinfo import ZoneInfo

from .discovery_leads import JP_LOW_SIGNAL_DOMAINS
from .pipeline import utc
from .publisher_watch import reviewed_monthly_day
from .roundup_evidence import FACT_FIELDS, extract_entries, inspect_entry, is_campaign_page
from .roundup_fetch import FetchBudget, FetchError, PublicPages
from .search_intake import CHECKS, known_urls, review_queue, url_key

CAMPAIGN_PATH = re.compile(r'campaign|present|giveaway|sweepstake|contest|competition|公式|応募', re.I)
DIRECT_GENRES = {'giveaway', 'skill-competition', 'reward-program'}


def key(url):
    host, path, query = url_key(url)
    query = '&'.join(part for part in query.split('&') if not unquote_plus(part.split('=', 1)[0]).lower().startswith('utm_'))
    return 'https://' + host + path + ('?' + query if query else '')


def aliases(item):
    return {key(url) for url in (item.get('official_url'), item.get('linked_url'), item.get('rules_url'),
                                 item.get('form_url'), *item.get('form_urls', []), *item.get('rules_urls', [])) if url}


def deadline(item):
    return item.get('conditions', {}).get('deadline', {}).get('value', '')[:10]


def same_round(left, right):
    if left.get('edition') and right.get('edition') and left['edition'] != right['edition']:
        return False
    if left.get('round_key') and right.get('round_key') and left['round_key'] != right['round_key']:
        # A deadline-only observation may later acquire its previously missing start date.
        if not deadline(left) or not deadline(right) or deadline(left) != deadline(right):
            return False
        a = left['conditions'].get('opens_on', {}).get('value')
        b = right['conditions'].get('opens_on', {}).get('value')
        return not a or not b or a == b
    return True


def corresponding(campaigns, item):
    # Shared terms/forms alone cannot identify two different announcements.
    def heads(row):
        return {key(url) for url in (row.get('linked_url'), row['official_url']) if url}
    matches = [c for c in campaigns if same_round(c, item) and
               (heads(item) & aliases(c) or heads(c) & aliases(item))]
    if len(matches) == 1:
        return matches[0]
    return next((c for c in matches if c.get('round_key') == item.get('round_key')), None)


def remember(campaigns, item):
    old = corresponding(campaigns, item)
    if old is None:
        campaigns.append(item)
        return item
    articles = sorted(set(old['discovery_articles']) | set(item['discovery_articles']))
    # Keep a verified announcement over an uncorroborated form-only lead.
    same_announcement = key(item['official_url']) == key(old['official_url'])
    newer = item.get('last_checked_at', '') >= old.get('last_checked_at', '')
    if newer and (same_announcement or item.get('organizer_verified') or not old.get('organizer_verified')):
        first_seen = {k: old[k] for k in ('first_seen_at', 'first_run', 'known_at_discovery') if k in old}
        old.update(item)
        old.update(first_seen)
    old['discovery_articles'] = articles
    return old


@dataclass(frozen=True)
class Reviewed:
    listing_id: str
    primary: set
    urls: set
    deadline: str
    approved: bool
    edition: str
    local_deadline: str = ''

    def identity(self):
        return '|'.join((self.listing_id, self.deadline or '', self.edition))


def registry(rows, sources, editorial):
    records = []
    for r in rows:
        source = sources[r['source_id']]
        primary = {key(u) for u in (r['official_url'], source['official_url'], source['approved_destination'])}
        urls = primary | {key(u) for u in source.get('supporting_urls', [])}
        approved = source['active'] and r['published_status'] == 'approved' and r['verification_status'] == 'verified'
        number = re.search(r'第\s*(\d+)\s*回', r.get('title_ja', ''))
        if not number:
            number = re.fullmatch(r'(?:round|edition)[-:](\d+)', r.get('round_id', ''))
        records.append(Reviewed(r['id'], primary, urls, reviewed_monthly_day(r), approved,
                                str(int(number[1])) if number else '', r.get('deadline_local_datetime') or ''))
    for r in editorial['quests']:
        urls = {key(u) for u in (r['official_url'], r.get('review', {}).get('evidence_url')) if u}
        records.append(Reviewed(r['id'], urls, urls, reviewed_monthly_day(r), r['status'] == 'approved', ''))
    return records


def registered_round(item, records):
    heads = {key(url) for url in (item['official_url'], item.get('linked_url')) if url}
    urls = aliases(item)
    edition = item.get('edition')
    round_key = item.get('round_key') or ''
    if not edition and round_key.startswith('round:'):
        edition = round_key.removeprefix('round:')
    end = deadline(item)
    local_end = item.get('conditions', {}).get('deadline_local', {}).get('value')
    uncertain = False
    for r in records:
        if not (heads & r.urls or urls & r.primary):
            continue
        if edition and r.edition and str(edition) != r.edition:
            continue
        # The organizer can print January 11 at 24:00, stored as January 12 at 00:00.
        if end and r.deadline and end != r.deadline and not (local_end and local_end == r.local_deadline):
            continue
        if (edition and r.edition) or (end and r.deadline) or not (edition or end):
            return r, False
        uncertain = True
    return None, uncertain


def registry_match(item, records):
    return registered_round(item, records)[0]


def merge_queue(direct, campaigns, known=()):
    """Use the existing queue shape for both routes; retain each official round and its evidence."""
    queue = review_queue(direct, known)
    direct_items = list(queue['items'])
    held_sources = []
    for c in campaigns:
        if c.get('disposition') not in ('review', 'held', 'direct-overlap'):
            continue
        row = {'url': c['official_url'], 'source': 'roundup', 'search_market': 'JP', 'genre_hint': 'giveaway',
               'review_route': 'opportunities', 'status': c['status'], 'pending_checks': CHECKS['giveaway'],
               'roundup_evidence': c}
        match = next((d for d in direct_items if key(d['url']) in aliases(c) and 'roundup_evidence' not in d), None)
        if match is not None:
            match['roundup_evidence'] = c
        elif not c.get('organizer_verified'):
            held_sources.append(c)
        else:
            queue['items'].append(row)
    queue['by_genre'] = dict(Counter(row['genre_hint'] for row in queue['items']))
    queue['held_sources'] = held_sources
    return queue


def classify(job, known, organizer_hosts, article_hosts, fetch):
    url = job['url']
    host, path, _ = url_key(url)
    article_host = any(host == h or host.endswith('.' + h) for h in article_hosts)
    generic = {'category', 'genre', 'tag', 'tags', 'author'}
    if host == 'freebietrail.com' or path == '/' or generic.intersection(path.lower().split('/')):
        return 'ignored', 'directory-or-homepage', []
    if key(url) in known or path.lower().endswith('.pdf'):
        return 'direct', 'registry-link-or-document', []
    hinted = (job.get('lead') or {}).get('genre') in DIRECT_GENRES
    specific_path = len(path.strip('/').split('/')) > 1 and bool(CAMPAIGN_PATH.search(path))
    try:
        page = fetch(url)
    except FetchBudget:
        raise
    except FetchError as error:
        if not article_host and job.get('lead') and (host in organizer_hosts or (hinted and specific_path)):
            return 'direct', 'lead-awaits-official-check: ' + str(error), []
        return 'held', str(error), []
    entries = extract_entries(page.url, page.text)
    if entries:
        return 'article', 'campaign-sections', entries
    if not article_host and (is_campaign_page(page.text) or (hinted and specific_path)):
        return 'direct', 'individual-campaign', []
    return 'ignored', 'not-a-campaign-page', []


def prepare_probes(found, selected, observation, probes, pending):
    waiting = {key(job['url']): job for job in pending if job['kind'] == 'probe'}
    for url, lead in found.items():
        if url in waiting:
            if url in selected:
                waiting[url]['lead'] = selected[url]
        elif probes.get(url, {}).get('observation') != observation:
            pending.append({'kind': 'probe', 'url': lead['url'], 'lead': selected.get(url),
                            'observation': observation})


def overlaps_direct(campaign, campaigns, records, history):
    urls = aliases(campaign)
    direct_urls = urls & history.keys()
    if not direct_urls:
        return False
    end = deadline(campaign)
    opens = campaign['conditions'].get('opens_on', {}).get('value', '')
    previous_ends = [deadline(c) for c in campaigns if c is not campaign and deadline(c) and urls & aliases(c)]
    previous_ends += [r.deadline for r in records if r.deadline and urls & r.primary]
    previous_end = max((d for d in previous_ends if end and d < end), default='')
    return any(any(day >= opens and day > previous_end and (not end or day <= end)
                   for day in history[url]['observations']) for url in direct_urls)


def reconcile_campaigns(campaigns, records, fixed_keys, direct_history, approved_since, now):
    today = now.astimezone(ZoneInfo('Asia/Tokyo')).date().isoformat()
    for c in campaigns:
        record, uncertain_round = registered_round(c, records)
        urls = aliases(c)
        overlap = overlaps_direct(c, campaigns, records, direct_history)
        if urls & fixed_keys:
            c['fixed_overlap'] = True
        c['direct_overlap'] = c.get('fixed_overlap', False) or overlap or c.get('direct_overlap', False)
        if deadline(c) and deadline(c) < today and not c.get('conflicts'):
            c.update(status='held', reason='expired')
        if c['known_at_discovery'] or (record and record.approved and
                                       approved_since[record.identity()] <= c['first_run']):
            c['disposition'] = 'known'
        elif (record and record.approved) or c.get('approved_round'):
            c['disposition'] = 'approved'
            if record and record.approved:
                c.update(approved_id=record.listing_id, approved_round=record.identity())
        elif c['reason'] in ('expired', 'purchase-required', 'paid-entry', 'japan-excluded'):
            c['disposition'] = 'ineligible'
        elif c['reason'] == 'not-an-individual-announcement':
            c['disposition'] = 'not-campaign'
        elif uncertain_round:
            c.update(disposition='held', status='held', reason='registered-url-round-unconfirmed')
        elif c.get('fixed_overlap'):
            c['disposition'] = 'fixed-overlap'
        elif c['direct_overlap']:
            c['disposition'] = 'direct-overlap'
        else:
            c['disposition'] = 'review' if c['status'] == 'needs-review' else 'held'


def route_search(report, previous, rows, sources, editorial, config, now, *, fetch=None, job_limit=36):
    search = report.get('source_leads', {})
    links = search.get('links', [])
    selected = {key(lead['url']): lead for lead in links if lead.get('market') == 'JP'}
    found = dict(selected)
    for lead in search.get('acquisition', {}).get('JP', []):
        found.setdefault(key(lead['url']), lead)
    observation = report['checked_at'][:10]
    state = deepcopy(previous)
    probes = state.setdefault('probes', {})
    pending = state.setdefault('pending', [])
    campaigns = state.setdefault('campaigns', [])
    direct_history = state.setdefault('direct_history', {})
    prepare_probes(found, selected, observation, probes, pending)
    reviewed = known_urls(rows, sources, editorial)
    fixed = {c['url'] for c in report.get('candidates', []) + report.get('publisher_watch', {}).get('candidates', [])}
    fixed_keys = {key(url) for url in fixed}
    known = {key(url) for url in reviewed}
    records = registry(rows, sources, editorial)
    run = state['run'] = state.get('run', 0) + 1
    approved_since = state.setdefault('approved_since', {})
    for listing in records:
        if listing.approved:
            approved_since.setdefault(listing.identity(), run)
    organizer_hosts = {url_key(x['announcement'])[0] for x in config['organizers']}
    organizer_hosts.update(url_key(s['official_url'])[0] for s in sources.values() if s.get('organizer_verified'))
    article_hosts = set(config['article_hosts']) | JP_LOW_SIGNAL_DOMAINS
    direct = [lead for lead in links if lead.get('market') != 'JP']
    direct.extend(lead for url, lead in selected.items()
                  if probes.get(url, {}).get('observation') == observation and probes[url]['route'] == 'direct')
    checked_at = utc(now)
    articles, seen_campaigns = set(), []
    fetch = PublicPages() if fetch is None else fetch
    for completed in range(job_limit):
        if not pending:
            break
        job = pending[0]
        url = job['url']
        if job['kind'] == 'probe':
            try:
                route, reason, entries = classify(job, known, organizer_hosts, article_hosts, fetch)
            except FetchBudget as error:
                job['deferred_reason'] = str(error)
                if completed == 0:
                    pending.append(pending.pop(0))
                break
            except FetchError as error:
                route, reason, entries = 'held', str(error), []
            probes[key(url)] = {'url': url, 'route': route, 'reason': reason, 'observation': job['observation']}
            pending.pop(0)
            if route == 'direct' and job.get('lead'):
                direct.append(job['lead'])
            if route == 'article':
                articles.add(key(url))
                pending[:0] = [{'kind': 'entry', 'url': e['url'], 'entry': e, 'article': url} for e in entries]
        else:
            try:
                result = inspect_entry(job['entry'], fetch, now, organizer_hosts)
            except FetchBudget as error:
                job['deferred_reason'] = str(error)
                if completed == 0:
                    pending.append(pending.pop(0))
                break
            except FetchError as error:
                # Preserve the section and URL even if its HTML could not be parsed.
                result = {'title': job['entry']['title'], 'official_url': url, 'organizer_verified': False,
                          'rules_url': None, 'form_url': None, 'round_key': None, 'conditions': {},
                          'unconfirmed': list(FACT_FIELDS), 'status': 'held', 'reason': str(error)}
            item = {**result, 'discovery_articles': [job['article']], 'linked_url': url,
                    'last_checked_at': checked_at, 'first_seen_at': checked_at, 'first_run': run}
            match = registry_match(item, records)
            item['known_at_discovery'] = bool(match)
            seen_campaigns.append(remember(campaigns, item))
            pending.pop(0)

    # Direct attribution wins for overlapping discoveries. Keep a separate count
    # of subsequent registry approvals, never treating a queue admission as a pass.
    direct_queue = review_queue(direct, reviewed | fixed)
    new_direct = 0
    for item in direct_queue['items']:
        if item['search_market'] != 'JP':
            continue
        url = key(item['url'])
        if url not in direct_history:
            new_direct += 1
        history = direct_history.setdefault(url, {'observations': []})
        day = probes[url]['observation']
        if day not in history['observations']:
            history['observations'].append(day)
    reconcile_campaigns(campaigns, records, fixed_keys, direct_history, approved_since, now)
    for url, info in direct_history.items():
        approved = next((r for r in records if url in r.urls and r.approved), None)
        if approved:
            info['approved_id'] = approved.listing_id
    new_candidates = new_unverified_holds = 0
    for c in campaigns:
        if c['disposition'] not in ('review', 'held'):
            continue
        if c['organizer_verified'] and not c.get('entered_review'):
            new_candidates += 1
            c['entered_review'] = checked_at
        elif not c['organizer_verified'] and not c.get('entered_source_hold'):
            new_unverified_holds += 1
            c['entered_source_hold'] = checked_at
    metrics = {
        'roundup': {'expanded_articles': len(articles), 'campaign_links': len({id(c) for c in seen_campaigns}),
                    'official_campaigns': len({id(c) for c in seen_campaigns if c.get('organizer_verified')}),
                    'new_candidates': new_candidates, 'new_unverified_holds': new_unverified_holds,
                    'approved': len({c['approved_round'] for c in campaigns if c['disposition'] == 'approved' and not c['direct_overlap']})},
        'direct': {'individual_links': len({key(l['url']) for l in direct if l.get('market') == 'JP'}),
                   'new_candidates': new_direct, 'approved': len({d['approved_id'] for d in direct_history.values() if 'approved_id' in d})},
        'unprocessed': len(pending),
    }
    report['roundup_review'] = {'metrics': metrics, 'campaigns': campaigns, 'direct_leads': direct,
                               'search_pages': list(probes.values()), 'unprocessed': pending}
    report['search_review'] = merge_queue(direct, campaigns, reviewed | fixed)
    return state
