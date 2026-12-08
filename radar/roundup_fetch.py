"""Budgeted, read-only access to public pages selected by domestic Discovery."""
import http.client
import math
import re
import signal
import ssl
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from fnmatch import fnmatchcase
from urllib.parse import parse_qsl, unquote, urljoin

from .net import PinnedHTTPS, https_url

USER_AGENT = 'RewardRadar/1.0'
PAGE_LIMIT = 1_500_000
ROBOTS_LIMIT = 128_000
REDIRECTS = {301, 302, 303, 307, 308}
PAGE_TYPES = {'text/html', 'application/xhtml+xml', 'text/plain'}
PRIVATE_ACTION = re.compile(
    r'(?:^|/)(?:log[-_]?in|sign[-_]?(?:in|up|out)|log[-_]?out|oauth2?|authorize|unsubscribe'
    r'|submit|checkout|wp-admin)(?:/|\.|$)', re.I)
PRIVATE_QUERY = {'password', 'access_token', 'sessionid', 'session_id', 'oauth_token', 'authorization'}


class FetchError(ValueError):
    """A stable reason for manual review; never echoes an external response."""


class FetchBudget(FetchError):
    """The run must retain this work for the next observation."""


@dataclass(frozen=True)
class Page:
    url: str
    text: str


def public_url(url):
    if not isinstance(url, str) or len(url) > 4096:
        raise FetchError('invalid-url')
    try:
        parts = https_url(url)
    except ValueError as exc:
        raise FetchError('invalid-url') from exc
    path = unquote(parts.path)
    if ('\\' in path or path.startswith('//') or '..' in path.split('/') or PRIVATE_ACTION.search(path)
            or any(k.lower() in PRIVATE_QUERY or (k.lower() in ('action', 'do') and
                   v.lower() in ('submit', 'register', 'login', 'logout', 'unsubscribe'))
                   for k, v in parse_qsl(parts.query))):
        raise FetchError('non-public-or-action-url')
    return parts._replace(fragment='').geturl()


@contextmanager
def request_timer(seconds):
    # Discovery runs synchronously in a Unix CLI. Bound DNS and slow headers
    # as well as the socket's individual read/connect operations.
    enabled = (hasattr(signal, 'setitimer') and threading.current_thread() is threading.main_thread()
               and not signal.getitimer(signal.ITIMER_REAL)[0])
    if not enabled:
        yield
        return

    def timeout(*_):
        raise TimeoutError()

    previous = signal.signal(signal.SIGALRM, timeout)
    try:
        signal.setitimer(signal.ITIMER_REAL, seconds)
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def robots_rules(text):
    groups, agents, rules = [], [], []
    for line in text.splitlines():
        key, sep, value = line.partition('#')[0].partition(':')
        if not sep:
            continue
        key, value = key.strip().lower(), value.strip()
        if key == 'user-agent':
            if rules:
                groups.append((agents, rules))
                agents, rules = [], []
            if value:
                agents.append(value.lower())
        elif agents and key in ('disallow', 'allow', 'crawl-delay', 'request-rate'):
            if len(value) > 2048:
                raise FetchError('robots-unverified')
            rules.append((key, value))
    if agents:
        groups.append((agents, rules))
    if not groups:
        raise FetchError('robots-unverified')
    matching = [rules for agents, rules in groups if any(a != '*' and a in USER_AGENT.lower() for a in agents)]
    if not matching:
        matching = [rules for agents, rules in groups if '*' in agents]
    return [rule for group in matching for rule in group]


def robots_access(rules, url):
    parts = https_url(url)
    target = unquote(parts.path or '/') + ('?' + unquote(parts.query) if parts.query else '')
    matches = []
    delay = 0.
    for kind, raw in rules:
        if kind in ('crawl-delay', 'request-rate'):
            try:
                if kind == 'crawl-delay':
                    interval = float(raw)
                else:
                    requests, seconds = raw.split('/')
                    interval = float(seconds) / int(requests)
                if not math.isfinite(interval) or interval < 0:
                    raise ValueError
                delay = max(delay, interval)
            except (ValueError, ZeroDivisionError):
                raise FetchError('robots-rate-unverified') from None
        elif raw:
            rule = unquote(raw)
            anchored = rule.endswith('$')
            path = rule[:-1] if anchored else rule
            # Only * and a trailing $ are wildcards in robots rules.
            pattern = path.replace('[', '[[]').replace('?', '[?]') + ('' if anchored else '*')
            if fnmatchcase(target, pattern):
                matches.append((len(path.replace('*', '')), kind == 'allow'))
    if matches and not max(matches)[1]:
        raise FetchError('robots-disallowed')
    return delay


def decode(body, content_type):
    header = content_type.encode('ascii', 'ignore')
    charset = re.search(br'charset\s*=\s*["\']?([a-zA-Z0-9_-]+)', header, re.I)
    if not charset:
        charset = re.search(br'<meta\s+[^>]*?charset\s*=\s*["\']?([a-zA-Z0-9_-]+)', body[:4096], re.I)
    encodings = {'shift_jis':'cp932', 'shift-jis':'cp932', 'windows-31j':'cp932', 'euc-jp':'euc_jp',
                 'iso-2022-jp':'iso2022_jp', 'utf-8':'utf-8-sig', 'us-ascii':'ascii'}
    preferred = encodings.get(charset[1].decode().lower()) if charset else None
    for encoding in dict.fromkeys([preferred, 'utf-8-sig', 'cp932']):
        if encoding:
            try:
                return body.decode(encoding)
            except UnicodeDecodeError:
                continue
    raise FetchError('unknown-text-encoding')


class PublicPages:
    def __init__(self, *, max_requests=48, time_limit=55):
        self.max_requests = max_requests
        self.time_limit = time_limit
        self.expires = time.monotonic() + time_limit
        self.requests = 0
        self.robots = {}
        self.pages = {}
        self.last_request = {}

    def request(self, url, *, robots=False):
        parts = https_url(url)
        if self.requests >= self.max_requests:
            raise FetchBudget('request-budget')
        remaining = self.expires - time.monotonic()
        if remaining <= 0:
            raise FetchBudget('time-budget')
        timeout = min(8, remaining)
        self.requests += 1
        self.last_request[parts.hostname] = time.monotonic()
        conn = PinnedHTTPS(parts.hostname, timeout=timeout, context=ssl.create_default_context())
        limit = ROBOTS_LIMIT if robots else PAGE_LIMIT
        try:
            with request_timer(timeout):
                target = (parts.path or '/') + ('?' + parts.query if parts.query else '')
                conn.request('GET', target, headers={'User-Agent': USER_AGENT, 'Accept-Encoding':'identity'})
                res = conn.getresponse()
                if res.status in REDIRECTS:
                    return res.status, res.getheader('Location', ''), ''
                if res.status != 200:
                    return res.status, '', ''
                kind = res.getheader('Content-Type', '')
                allowed = {'text/plain'} if robots else PAGE_TYPES
                if kind.partition(';')[0].strip().lower() not in allowed:
                    raise FetchError('unsupported-content-type')
                if res.getheader('Content-Encoding', 'identity').lower() != 'identity':
                    raise FetchError('unsupported-content-encoding')
                body = res.read(limit + 1)
                if len(body) > limit:
                    raise FetchError('response-too-large')
                return res.status, '', decode(body, kind)
        except FetchError:
            raise
        except TimeoutError:
            if time.monotonic() >= self.expires:
                raise FetchBudget('time-budget') from None
            raise FetchError('upstream-timeout') from None
        except (OSError, http.client.HTTPException, ValueError) as exc:
            reason = 'dns-rejected' if str(exc) == 'DNS contains a prohibited address' else 'upstream-unavailable'
            raise FetchError(reason) from None
        finally:
            conn.close()

    def retrieve(self, url, *, robots=False):
        seen = set()
        for _ in range(5):
            if url in seen:
                raise FetchError('redirect-loop')
            seen.add(url)
            if not robots:
                self.check_robots(url)
            status, location, text = self.request(url, robots=robots)
            if status not in REDIRECTS:
                return url, status, text
            if not location:
                raise FetchError('invalid-redirect')
            try:
                following = public_url(urljoin(url, location))
            except FetchError as exc:
                if str(exc) == 'non-public-or-action-url':
                    raise FetchError('redirect-to-login-or-action') from None
                raise FetchError('invalid-redirect') from None
            except ValueError:
                raise FetchError('invalid-redirect') from None
            origin, destination = https_url(url), https_url(following)
            hosted_form = (origin.hostname == 'forms.gle' and destination.hostname == 'docs.google.com'
                           and destination.path.startswith('/forms/'))
            if not hosted_form and destination.hostname.removeprefix('www.') != origin.hostname.removeprefix('www.'):
                raise FetchError('redirect-host-unverified')
            url = following
        raise FetchError('redirect-limit')

    def check_robots(self, url):
        host = https_url(url).hostname
        if host not in self.robots:
            _, status, text = self.retrieve('https://' + host + '/robots.txt', robots=True)
            if status not in (200, 404, 410):
                raise FetchError('robots-http-' + str(status))
            self.robots[host] = robots_rules(text) if status == 200 else []
        delay = robots_access(self.robots[host], url)
        if delay >= self.time_limit and delay > 0:
            raise FetchError('robots-delay-exceeds-run')
        wait = self.last_request.get(host, 0) + delay - time.monotonic()
        if wait > 0:
            if time.monotonic() + wait >= self.expires:
                raise FetchBudget('time-budget')
            time.sleep(wait)

    def __call__(self, url):
        url = public_url(url)
        if url not in self.pages:
            final, status, text = self.retrieve(url)
            if status != 200:
                raise FetchError('http-' + str(status))
            self.pages[url] = self.pages[final] = Page(final, text)
        return self.pages[url]
