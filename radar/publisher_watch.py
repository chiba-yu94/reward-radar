"""Track already-published organizers; only scan explicitly reviewed public endpoints."""
import json
import re
import unicodedata
from datetime import date, datetime, timedelta
from http.client import HTTPException
from urllib.robotparser import RobotFileParser
from zoneinfo import ZoneInfo

from .discovery_watch import HINT, HTML_TYPES, Page, campaign_url, compact, get, sha
from .net import UpstreamHTTPError, fetch_document, https_url
from .pipeline import require, stamp, utc
from .search_intake import known_urls, url_key

TOKYO = ZoneInfo('Asia/Tokyo')
LIVE_CATALOG = 'https://freebietrail.com/opportunities.json'
WATCH_LIMIT = 4
MAX_LINKS_PER_INDEX = 6
NEEDED = ['official-rules', 'eligibility', 'entry-cost', 'web-sns-account',
          'entry-and-claim-privacy', 'deadline', 'editorial-approval']
DATE = r'(?:(\d{4})年\s*)?(\d{1,2})月\s*(\d{1,2})日'
PERIOD = re.compile(r'応募期間\s*[：:]?\s*' + DATE + r'\s*[～〜~–－-]\s*' + DATE)
PAID = re.compile(r'購入して応募|購入のレシート|購入したレシート|レシートで応募|購入が必要')
ERRORS = (OSError, HTTPException, ValueError, KeyError, TypeError, AttributeError)


def reviewed_monthly_day(row):
    # Compare the organizer's printed calendar date, independently of time precision.
    if row.get('deadline_date'):
        return date.fromisoformat(row['deadline_date']).isoformat()
    if row.get('deadline_local_datetime'):
        return datetime.fromisoformat(row['deadline_local_datetime']).date().isoformat()
    value = row.get('deadline_at') or row.get('deadline')
    if value:
        instant = datetime.fromisoformat(value)
        require(instant.tzinfo is not None, 'Exact deadline requires a timezone')
        return instant.astimezone(TOKYO).date().isoformat()
    return None


def publisher_key(name):
    return compact(unicodedata.normalize('NFKC', name)).casefold()


def decide_roster(rows, sources, editorial, publication_log, live, seen, now):
    """Use live IDs/URLs or an existing historical publication receipt, not just an approved draft."""
    public = set()
    for row in live:
        public.add((row['id'], url_key(row['official_url'])))
    history = {x['listing'] for x in publication_log
               if stamp(x['first_published_at']) <= now}
    roster = {}
    trusted = []
    for row in rows:
        source = sources[row['source_id']]
        if source['country'] == 'JP' and row['category'] != 'affiliate':
            trusted.append((row['id'], row['provider'], row['official_url'], 'opportunities'))
    for row in editorial['quests']:
        provider = row.get('copy', {}).get('ja', {}).get('organizer')
        if provider:  # currently verified by publication receipt; not in the public consumer data feed
            trusted.append((row['id'], provider, row['official_url'], 'quests'))
    for rid, name, url, lane in trusted:
        identity = lane + '/' + rid
        key = publisher_key(name)
        source_key = url_key(url)
        if (rid, source_key) in public or identity in history or identity in seen:
            item = roster.setdefault(key, {'provider': name, 'official_hosts': [], 'published_listings': []})
            if source_key[0] not in item['official_hosts']:
                item['official_hosts'].append(source_key[0])
            item['published_listings'].append(identity)
    return roster


def allowed(fetch, source):
    parts = https_url(source['endpoint'])
    terms = https_url(source['terms_url'])
    require(parts.hostname == terms.hostname and not parts.query and not parts.fragment,
            'Publisher endpoint and terms must be reviewed on the same host')
    robots_url = f'https://{parts.hostname}/robots.txt'
    raw = get(fetch, robots_url, ('text/plain',), limit=100_000)
    lines = raw.decode('utf-8-sig').splitlines()
    # Fail closed if directives contain syntax beyond robotparser's simple paths.
    require(any(re.match(r'(?i)^\s*user-agent\s*:', line) for line in lines), 'Unverified robots directives')
    usable = []
    for line in lines:
        rule = re.match(r'(?i)^\s*(?:disallow|allow)\s*:\s*([^#]*?)\s*(?:#.*)?$', line)
        if rule and any(char in rule[1] for char in '*$'):
            pattern = re.escape(rule[1].removesuffix('$')).replace(r'\*', '.*')
            if rule[1].endswith('$'):
                pattern += '$'
            require(not re.match(pattern, parts.path), 'Applicable robots pattern needs review')
            continue
        usable.append(line)
    parser = RobotFileParser()
    parser.parse(usable)
    return parser.can_fetch('RewardRadar/1.0', source['endpoint'])


def monthly_record(source, body, now, old):
    body = unicodedata.normalize('NFKC', body)
    dates, prizes = list(PERIOD.finditer(body)), list(re.finditer(source['prize_pattern'], body))
    require(len(dates) == len(prizes) == 1, 'Monthly date or prize evidence is ambiguous')
    start_year, sm, sd, end_year, em, ed = dates[0].groups()
    prize = compact(prizes[0][1])
    require(bool(prize), 'Missing prize evidence')
    signature = sha([dates[0].groups(), prize])
    today = now.astimezone(TOKYO).date()
    crosses = int((int(em), int(ed)) < (int(sm), int(sd)))
    inferred = not start_year and not end_year
    if inferred and old and old.get('signature') == signature:
        starts, ends = date.fromisoformat(old['opens_at']), date.fromisoformat(old['deadline'])
    else:
        if start_year or end_year:
            years = [int(start_year) if start_year else int(end_year) - crosses]
        else:
            years = [today.year - 1, today.year, today.year + 1]
        windows = [(date(year, int(sm), int(sd)),
                    date(int(end_year) if end_year else year + crosses, int(em), int(ed))) for year in years]
        if inferred:
            windows = [(a,b) for a,b in windows
                       if today - timedelta(days=3) <= b <= today + timedelta(days=40)
                       and a <= today + timedelta(days=7)]
        require(len(windows) == 1, 'Monthly year not established')
        starts, ends = windows[0]
    require(0 <= (ends - starts).days <= 48, 'Invalid monthly dates')
    # Stable across layout or wording changes. Do not treat a corrected title as another round.
    return {'round_id': sha([url_key(source['endpoint']), ends.isoformat()])[:20],
            'opens_at': starts.isoformat(), 'deadline': ends.isoformat(),
            'year_inferred': bool(inferred), 'signature': signature}


ERROR_REASON = {
    'DNS contains a prohibited address': 'dns-rejected',
    'Redirect requires review': 'redirect-unreviewed',
    'Unexpected content type': 'content-type',
    'Response too large': 'response-limit',
    'Unverified robots directives': 'robots-unverified',
    'Applicable robots pattern needs review': 'robots-pattern-unreviewed',
    'Empty publisher page': 'page-empty',
    'Monthly date or prize evidence is ambiguous': 'monthly-evidence-ambiguous',
    'Missing prize evidence': 'monthly-prize-missing',
    'Monthly year not established': 'monthly-year-unresolved',
    'Invalid monthly dates': 'monthly-dates-invalid',
}


def failure(stage, exc):
    result = {'status': 'failed', 'stage': stage, 'error_type': type(exc).__name__}
    if isinstance(exc, UpstreamHTTPError):
        result['http_status'] = exc.status
    elif type(exc) is ValueError and str(exc) in ERROR_REASON:
        result['reason'] = ERROR_REASON[str(exc)]
    return result


def build_publisher_report(config, rows, sources, editorial, publication_log, previous, now, *, fetch=fetch_document):
    for entry in config:
        require(entry['mode'] in ('monthly', 'index', 'review-needed'), 'Unknown publisher watch mode')
        https_url(entry['endpoint'])
    require(len({publisher_key(x['provider']) for x in config}) == len(config), 'Duplicate publisher')
    monitored = [x for x in config if x['mode'] != 'review-needed']
    require(len(monitored) <= WATCH_LIMIT, 'Publisher watch request budget exceeded')
    live_status = 'ok'
    try:
        live = json.loads(get(fetch, LIVE_CATALOG, ('application/json',), limit=1_000_000))['records']
        require(isinstance(live, list), 'Bad public catalog')
        roster = decide_roster(rows, sources, editorial, publication_log, live, previous.get('seen', []), now)
    except ERRORS:
        live_status = 'unavailable'
        roster = decide_roster(rows, sources, editorial, publication_log, [], previous.get('seen', []), now)
    seen = sorted({item for row in roster.values() for item in row['published_listings']})
    status, candidates, stored = {}, [], dict(previous.get('observations', {}))
    known = {url_key(u) for u in known_urls(rows, sources, editorial)}
    for src in monitored:
        url = src['endpoint']
        count = 0
        stage = 'review'
        try:
            require(date.fromisoformat(src['reviewed_on']) <= now.astimezone(TOKYO).date(),
                    'Publisher review date is unavailable or future-dated')
            stage = 'robots'
            if not allowed(fetch, src):
                status[url] = {'status': 'robots-disallowed'}
                continue
            stage = 'page-fetch'
            page = Page(get(fetch, url, HTML_TYPES, limit=400_000))
            stage = 'page-parse'
            require(bool(page.body), 'Empty publisher page')
            if src['mode'] == 'monthly':
                observed = monthly_record(src, page.body, now, stored.get(url))
                old = stored.get(url)
                first = old['first_seen_at'] if old and old['round_id'] == observed['round_id'] else utc(now)
                stored[url] = {**observed, 'first_seen_at': first}
                today = now.astimezone(TOKYO).date().isoformat()
                key = publisher_key(src['provider'])
                # Reused link is not a duplicate if its reviewed prior period has ended.
                known_round = any(
                    publisher_key(r['provider']) == key and
                    r['published_status'] == 'approved' and
                    reviewed_monthly_day(r) == observed['deadline'] and
                    url_key(url) in {url_key(r['official_url']), url_key(r['source_url'])}
                    for r in rows
                )
                if observed['deadline'] >= today and not known_round:
                    candidates.append({'url': url, 'source_url': url, 'provider': src['provider'],
                                       'status': 'needs-review', 'genre_hint': 'giveaway',
                                       'first_seen_at': first,
                                       **{k: v for k,v in observed.items() if k != 'signature'},
                                       'pending_checks': NEEDED})
                    count = 1
                disposition = 'known-round' if known_round else 'candidate' if count else 'past-round'
            else:
                links = {}
                for href, label in page.links:
                    link = campaign_url(url, href, src)
                    if link and link != url and len(label) > len(links.get(link, '')):
                        links[link] = label
                for link, label in links.items():
                    if url_key(link) in known or not HINT.search(label) or PAID.search(label):
                        continue
                    candidates.append({'url': link, 'source_url': url, 'provider': src['provider'],
                                       'status': 'needs-review', 'genre_hint': 'giveaway',
                                       'pending_checks': NEEDED})
                    count += 1
                    if count == MAX_LINKS_PER_INDEX:
                        break
                disposition = 'candidates' if count else 'no-new-matching-link'
            status[url] = {'status': 'ok', 'disposition': disposition, 'candidates': count}
        except ERRORS as exc:
            status[url] = failure(stage, exc)
    for src in config:
        item = roster.setdefault(publisher_key(src['provider']),
            {'provider': src['provider'], 'published_listings': [], 'official_hosts': []})
        item.update(name=src['name'], endpoint=src['endpoint'],
                    watch='scheduled' if src in monitored else 'review-needed')
    for item in roster.values():
        item.setdefault('watch', 'needs-official-index')
        item['official_hosts'].sort()
        item['published_listings'].sort()
    return {'catalog_status': live_status, 'organizers': sorted(roster.values(), key=lambda x: x['provider']),
            'checks': status, 'candidates': candidates}, {'seen': seen, 'observations': stored}
