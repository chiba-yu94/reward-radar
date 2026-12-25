"""Extract leads from article bodies, then collect separate, first-party review evidence."""
import json
import re
from datetime import date, timedelta
from html.parser import HTMLParser
from unicodedata import normalize
from urllib.parse import parse_qsl, quote, urldefrag, urljoin
from zoneinfo import ZoneInfo

from .net import https_url
from .roundup_fetch import FetchBudget, FetchError
from .search_intake import url_key

VOID = set('area base br col embed hr img input link meta param source track wbr'.split())
SKIP = set('nav aside footer script style noscript template svg iframe'.split())
BLOCK = set('address article blockquote dd div dl dt h1 h2 h3 h4 h5 h6 li main p section table td th tr'.split())
HEADING = re.compile(r'h[1-6]$')
MARKED = re.compile(r'^\s*(?:■|●|【\d+】|[①-⑳]|\d+[.)．、]\s+)')
UNRELATED = re.compile(r'関連記事|あわせて読みたい|合わせて読みたい|おすすめの記事|広告リンク|アフィリエイト|スポンサー|ポイ活を始める')
NOISE_CLASS = re.compile(r'(?:^|[\s_-])(?:related|recommend(?:ed|ation)?|advert(?:ising|isement)?|ads?|sponsor(?:ed)?|social-share|breadcrumb|menu)(?:$|[\s_-])', re.I)
OFFICIAL = re.compile(r'公式(?:サイト|ページ|情報|発表|告知)|キャンペーン(?:サイト|ページ)|応募(?:する|はこちら|ページ|先|フォーム)|申込(?:みはこちら|フォーム)|投票(?:する|はこちら|フォーム)', re.I)
RULES = re.compile(r'応募(?:規約|要項|要領|条件)|募集要項|キャンペーン(?:規約|要項)|投票規約|official rules', re.I)
FORM = re.compile(r'応募(?:する|はこちら|ページ|フォーム|画面)|ご応募|エントリー(?:する|はこちら|フォーム)|申(?:し込|込)み(?:はこちら|フォーム)|投票(?:する|はこちら|フォーム)|クイズに(?:答えて応募|挑戦)|応募用アンケート')
SOCIAL_AD = {'note.com', 'x.com', 't.co', 'twitter.com', 'line.me', 'lin.ee', 'facebook.com', 'instagram.com',
             'tiktok.com', 'youtube.com', 'youtu.be', 'a8.net', 'rentracks.jp', 'linksynergy.com', 'valuecommerce.com',
             'ad-stir.com', 'doubleclick.net', 'moshimo.com', 'amzn.to', 'bit.ly'}
FORM_HOSTS = {'docs.google.com', 'forms.gle', 'forms.office.com', 'forms.cloud.microsoft', 'form.run', 'formzu.net'}
BAD_PATH = re.compile(r'(?:^|/)(?:login|signin|logout|register-account|redirect|affiliate|sso|share)(?:/|\.|$)', re.I)
DATE_FIELDS = ('opens_on', 'deadline')
FACT_FIELDS = (*DATE_FIELDS, 'deadline_local', 'cost', 'purchase', 'sns', 'registration', 'shipping', 'residence', 'region', 'onsite_claim', 'onsite_use', 'age')


def compact(value):
    return ' '.join(value.split())


def host(url):
    return https_url(url).hostname.removeprefix('www.')


def checked_link(base, raw):
    if not raw or raw.startswith(('#', '?')) or any(ord(c) < 32 for c in raw):
        return None
    try:
        url = https_url(urljoin(base, raw.strip()))
    except ValueError:
        return None
    if (any(url.hostname == d or url.hostname.endswith('.' + d) for d in SOCIAL_AD)
            or BAD_PATH.search(url.path)
            or any(k.lower() in ('aff', 'affid', 'affiliate', 'a8mat', 'afid', 'redirect', 'redirect_uri',
                                 'redirect_url', 'url', 'gclid') for k, _ in parse_qsl(url.query))):
        return None
    return url._replace(fragment='').geturl()


class Document(HTMLParser):
    """Keep paragraph/line boundaries and anchor labels. Ignore scripts and peripheral content."""
    def __init__(self, html, *, article_only=False):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.lines = []
        self.parts = []
        self.links = []
        self.anchor = None
        self.organizations = []
        self.schema = None
        self.inline_form = False
        self.form_actions = []
        self.post_targets = []
        self.current_form = None
        self.title = ''
        text = html.decode('utf-8-sig', 'replace') if isinstance(html, bytes) else html
        if '<' not in text:
            self.lines = [(line.strip(), False, []) for line in text.splitlines() if line.strip()]
            return
        try:
            self.feed(text)
            self.close()
        except FetchError:
            raise
        except (AssertionError, RecursionError, ValueError) as error:
            raise FetchError('invalid-html') from error
        self.flush()
        # Prefer the most specific article body. Nested main elements may also contain recommendations.
        highest = max((line[0] for line in self.lines), default=0)
        required = highest if article_only else min(highest, 1)
        self.lines = [(text, heading, links) for level, text, heading, links in self.lines if level >= required]

    def flush(self):
        text = compact(''.join(self.parts))
        if (text or self.links) and self.stack:
            self.lines.append((self.stack[-1][2], text, any(HEADING.match(t[0]) for t in self.stack), self.links))
        self.parts, self.links = [], []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'script' and (attrs.get('type') or '').lower() == 'application/ld+json':
            self.schema = []
        skip = (bool(self.stack and self.stack[-1][1]) or tag in SKIP or 'hidden' in attrs or
                attrs.get('aria-hidden') == 'true' or
                (tag not in ('html', 'body', 'main', 'article') and NOISE_CLASS.search(attrs.get('class') or '')) or
                (tag == 'a' and 'sponsored' in (attrs.get('rel') or '').lower().split()))
        level = self.stack[-1][2] if self.stack else 0
        if not skip:
            if tag in BLOCK or tag in ('br', 'hr'):
                self.flush()
            if attrs.get('id') == 'note-body' or 'articleBody' in (attrs.get('itemprop') or '').split():
                level = 3
            elif tag == 'article':
                level = max(level, 2)
            elif tag == 'main' or attrs.get('role') == 'main' or (tag == 'dialog' and re.search(r'guideline|rule|terms', attrs.get('id') or '', re.I)):
                level = max(level, 1)
            if tag == 'a':
                self.anchor = (attrs.get('href'), [], compact(''.join(self.parts))[-28:], attrs.get('aria-label'))
            elif tag == 'img' and attrs.get('alt'):
                self.handle_data(attrs['alt'])
            elif tag == 'form':
                self.current_form = dict(action=attrs.get('action'), method=(attrs.get('method') or 'get').lower(),
                                         fields=False, apply=False)
            elif tag in ('button', 'input') and self.current_form is not None:
                kind = (attrs.get('type') or ('submit' if tag == 'button' else 'text')).lower()
                if kind in ('text', 'radio', 'email', 'checkbox'):
                    self.current_form['fields'] = True
                if kind in ('image', 'submit') and FORM.search((attrs.get('alt') or '') + (attrs.get('value') or '')):
                    self.current_form['apply'] = True
        if tag not in VOID:
            if len(self.stack) >= 150:
                raise FetchError('html-nesting-limit')
            self.stack.append((tag, bool(skip), level))

    def handle_data(self, data):
        if self.schema is not None and self.stack and self.stack[-1][0] == 'script':
            self.schema.append(data)
        if not self.stack or self.stack[-1][1]:
            return
        if self.stack[-1][0] == 'title':
            self.title = compact(self.title + data)
            return
        self.parts.append(data)
        if self.anchor:
            self.anchor[1].append(data)

    def handle_endtag(self, tag):
        if tag == 'script' and self.schema is not None:
            try:
                metadata = json.loads(''.join(self.schema))
                nodes = metadata if isinstance(metadata, list) else [metadata]
                for node in list(nodes):
                    if isinstance(node, dict):
                        nodes.extend(node.get('@graph', []) if isinstance(node.get('@graph'), list) else [])
                        nodes.extend([node.get('publisher'), node.get('organizer')])
                for node in nodes:
                    if isinstance(node, dict) and node.get('@type') in ('Organization', 'Corporation', 'LocalBusiness'):
                        name, url = node.get('legalName') or node.get('name'), node.get('url')
                        if isinstance(name, str) and isinstance(url, str):
                            self.organizations.append((compact(name)[:120], url))
            except (ValueError, RecursionError):
                pass
            self.schema = None
        for ix in range(len(self.stack) - 1, -1, -1):
            if self.stack[ix][0] == tag:
                if not self.stack[ix][1]:
                    if tag == 'a' and self.anchor:
                        href, label, preceding, aria = self.anchor
                        self.links.append((href, compact(''.join(label)) or aria or '', preceding))
                        self.anchor = None
                    if tag == 'form' and self.current_form is not None:
                        form = self.current_form
                        if form['fields']:
                            self.form_actions.append(form['action'])
                            self.inline_form = True
                        elif form['method'] == 'post' and form['apply'] and form['action']:
                            self.post_targets.append(form['action'])
                        self.current_form = None
                    if tag in BLOCK:
                        self.flush()
                del self.stack[ix:]
                break


def extract_entries(article_url, html):
    """Two separate campaign sections distinguish a roundup from a direct campaign announcement."""
    doc = Document(html, article_only=True)
    sections = []
    current = None
    for text, heading, links in doc.lines:
        # An article may number both its campaigns (■ ②) and the prizes within one campaign (①).
        nested_prize = (current and current['title'].startswith(('■', '●'))
                        and not current['announcements'] and not current['forms'] and not text.startswith(('■', '●')))
        if heading or (MARKED.match(text) and not nested_prize) or text.startswith('▼'):
            current = None
            if text and not text.startswith('▼') and not UNRELATED.search(text):
                current = {'title': text[:200], 'announcements': [], 'forms': []}
                sections.append(current)
        if not current or UNRELATED.search(text):
            continue
        for raw, label, preceding in links:
            url = checked_link(article_url, raw)
            context = label if OFFICIAL.search(label) else preceding.rstrip(' ：:')
            if not (url and host(url) != host(article_url) and OFFICIAL.search(context)):
                continue
            if not https_url(url).path.strip('/'):
                continue
            forms_only = bool(FORM.search(context) and not re.search(r'公式(?:サイト|ページ|告知)', context))
            dest = current['forms' if forms_only else 'announcements']
            if url not in dest:
                dest.append(url)
    found = []
    for section in sections:
        candidates = section['announcements'] or section['forms'][:1]
        for url in candidates:
            found.append({'title': section['title'], 'url': url, 'article_forms': section['forms']})
    # A single organizer often has several application buttons on its one official campaign.
    return found if len({entry['title'] for entry in found}) >= 2 else []


def official_links(document, base):
    links = {'rules': [], 'form': []}
    for _, _, anchors in document.lines:
        for raw, label, prefix in anchors:
            context = label if not re.match(r'https?://', label) else prefix
            kind = 'rules' if RULES.search(context) else 'form' if FORM.search(context) else None
            if not kind or not raw:
                continue
            # Fragment links to sections keep the announcement as the evidence page.
            url = base + '#' + quote(raw[1:]) if raw.startswith('#') else checked_link(base, raw)
            if kind == 'form' and url and (re.search(r'(?:/line/|/oauth/)', https_url(url).path, re.I)
                                            or re.search(r'(?:LINE|X|Instagram)(?:で|から)(?:の)?(?:ご?応募|エントリー)', label, re.I)):
                continue
            if url and url not in links[kind]:
                links[kind].append(url)
    if not links['rules'] and any(not anchors and RULES.match(text) and (heading or len(text) <= 6)
                                  for text, heading, anchors in document.lines):
        links['rules'].append(base)
    if document.inline_form and base not in links['form']:
        links['form'].append(base)
    return links


# A partial month/day needs a year from the official period itself, never the discovery article or today's date.
DATE = re.compile(r'(?:(?P<year>20\d\d|令和(?:元|\d{1,2}))\s*[年./-]\s*)?(?P<month>\d{1,2})\s*[月./-]\s*(?P<day>\d{1,2})(?:\s*日|(?!\d))')
PERIOD = re.compile(r'(?:キャンペーン|ご?応募|募集|受付|投票|開催)(?:受付)?期間')
DEADLINE = re.compile(r'(?:応募|募集|投票|受付)?締[め]?切[り]?|(?:応募|投票|募集)期限|応募受付(?:は|終了)')
END_WORD = re.compile(r'申し込みは終了しました|受付(?:を|は)終了しました|キャンペーンは終了しました|応募(?:を|は)締め切りました')
RANGE = re.compile(r'\s*(?:\([^)]{1,6}\))?\s*(?:\d{1,2}(?::\d{2}|時(?:\d{1,2}分)?))?\s*(?:[~〜～－–—-]|から)\s*')
NEG = r'(?:不要|は?必要(?:ありません|ございません|なし)|は?いりません|なし)'
FACTS = {
    'purchase': {'not-required': (r'(?:ご?購入|レシート)(?:は|が)?' + NEG, r'購入の必要は(?:ございません|ありません)',
                                 r'(?:購入|お買い上げ)(?:しなくても|せずに).*?応募'),
                 'required': (r'(?:対象商品.{0,10}(?:ご?購入|お買い上げ)|購入レシート).{0,12}(?:の上|して応募|した方|添付|アップロード|が必要)',
                              r'(?:購入|お買い上げ)(?:が必要(?:です|[。\s]|$)|必須|が条件)')},
    'cost': {'free': (r'(?:応募|参加)(?:費用?|料|料金)?(?:は|が|[:：])?\s*(?:無料|0円)',
                      r'(?:無料で(?:ご?応募|参加)(?:いただけます|できます|可能))'),
             'paid': (r'(?:応募|参加)(?:料|費用?)\s*[:：は]?\s*[1-9][\d,]*円',)},
    'sns': {'not-required': (r'(?:SNS(?:アカウント)?|フォロー)(?:の登録|は|が)?' + NEG,),
            'optional': (r'(?:フォロー|友だち追加|友達追加|LINE.{0,8}応募).{0,30}当選(?:確率|率).{0,9}(?:アップ|UP|倍)',),
            'required': (r'(?:SNS(?:アカウント)?|フォロー|リポスト|リツイート)(?:すること|が|は)?(?:必須|必要です|応募条件)',
                         r'フォロー(?:して|[&・]リポストして)応募')},
    'registration': {'not-required': (r'(?:会員登録|アカウント登録)(?:は|が)?' + NEG,),
                     'optional': (r'(?:会員登録|ファンクラブ.{0,3}(?:入会|登録))[^。]{0,12}(?:任意|希望者のみ|登録する[\s/／]+登録しない)',),
                     'required': (r'(?:会員|新規)登録(?:が必要[。です]|が必須|が条件|をして応募)', r'未登録の場合は[「『]?新規登録[」』]?をお願い', r'会員限定')},
    'shipping': {'JP': (r'(?:発送先|お届け先|配送先|賞品の発送|賞品の配送|賞品のお届け)[^。]{0,18}(?:日本国内|国内)[^。]{0,7}(?:のみ|限|限定)',)},
    'residence': {'JP': (r'(?:日本国内|日本|(?<![一-龯ァ-ヶ])国内)(?:に(?:在住|お住まい|居住)|在住)(?:され|の(?:方|かた|人|\d+歳)|で|し)',)},
    'onsite_claim': {'required': (r'(?:現地|店舗|会場|店頭)[^。]{0,12}(?:引き換え|引換|受け取り|お受け取り)(?:が必要|のみ|となり|ください)',)},
}
GEO_EXCLUSIONS = {
    'residence': r'海外(?:在住者|居住者)(?:のみ|限定)|(?:日本国内|国内)(?:在住|にお住まい)(?:者|の方)[^。\n]{0,10}(?:対象外|応募できません)',
    'shipping': r'海外発送(?:のみ|限定)|(?:日本国内|国内)(?:には|への?)(?:発送|配送)(?:できません|不可)',
}
REGION = re.compile(r'((?:東京都|北海道|大阪府|京都府|[一-龯]{2,8}[県市区町村])(?:内)?(?:にお住まい|在住)(?:の方|のかた))')


def year_number(text):
    if not text:
        return None
    if text.startswith('令和'):
        return 2018 + (1 if text[2:] == '元' else int(text[2:]))
    return int(text)


def calendar_dates(text):
    found = list(DATE.finditer(text))
    dates = []
    year = None
    last_month = None
    for index, match in enumerate(found):
        month = int(match['month'])
        explicit = year_number(match['year'])
        if (not index and explicit is None) or (index and not RANGE.search(text[found[index-1].end():match.start()])):
            return []
        year = explicit or (year + (month < last_month))
        try:
            dates.append(date(year, month, int(match['day'])).isoformat())
        except ValueError:
            return []
        last_month = month
    if len(found) == 1:
        # Japanese ranges often omit the month too, e.g. 令和8年12月1日（火）～31日（木）.
        tail = text[found[0].end():]
        end = re.match(RANGE.pattern + r'(\d{1,2})日', tail)
        if end:
            try:
                dates.append(date(year, last_month, int(end[1])).isoformat())
            except ValueError:
                return []
    return dates


def closing_clock(text):
    # A clock on the opening day or a page's update date is not a closing time.
    tail = text[list(DATE.finditer(text))[-1].end():]
    short_end = re.match(RANGE.pattern + r'\d{1,2}日', tail)
    if short_end:
        tail = tail[short_end.end():]
    clock = re.match(r'\s*(?:\([^)]{1,6}\))?\s*(\d{1,2})(?::(\d{2})|時(?:(\d{1,2})分)?)\s*(AM|PM)?', tail, re.I)
    if clock:
        hour, minute = int(clock[1]), int(clock[2] or clock[3] or 0)
        if clock[4]:
            hour = hour % 12 + (12 if clock[4].upper() == 'PM' else 0)
        if hour <= 24 and minute < 60 and (hour < 24 or minute == 0):
            return f'{hour:02}:{minute:02}'
    return None


def page_facts(doc):
    lines = [normalize('NFKC', line) for line, _, _ in doc.lines]
    text = '\n'.join(lines)
    facts = {}
    def add(field, value):
        facts.setdefault(field, set()).add(value)
    for i, line in enumerate(lines):
        for marker, period in ((PERIOD, True), (DEADLINE, False)):
            # A support desk may stay open for months after entries close.
            if '受付期間' in line and re.search(r'お問(?:い合わ|合)せ|サポート窓口', ' '.join(lines[max(0, i-3):i+1])):
                continue
            match = marker.search(line)
            if not match:
                continue
            snippet = line[match.end():][:110]
            for following in lines[i + 1:i + 5]:
                if not re.match(r'^\s*(?:20\d\d|令和|[0-9]{1,2}\s*[年月日]|[~〜～－–—(]|から)', following):
                    break
                snippet += ' ' + following[:110]
            dates = calendar_dates(snippet)
            if len(dates) == 2 and period:
                add('opens_on', dates[0])
            elif not (len(dates) == 1 and (not period or 'まで' in snippet)):
                continue
            add('deadline', dates[-1])
            local_time = closing_clock(snippet)
            if local_time:
                if local_time == '24:00':
                    midnight = date.fromisoformat(dates[-1]) + timedelta(days=1)
                    add('deadline_local', midnight.isoformat() + 'T00:00')
                else:
                    add('deadline_local', dates[-1] + 'T' + local_time)
    for field, values in FACTS.items():
        if field in GEO_EXCLUSIONS and re.search(GEO_EXCLUSIONS[field], text):
            add(field, 'JP-excluded')
            continue
        for value, patterns in values.items():
            if any(re.search(pattern, text, re.I) for pattern in patterns):
                add(field, value)
    if re.search(r'宿泊券|食事券|施設利用券', text):
        for place in re.findall(r'対象(?:店舗|施設)[\s：:]+([^。\n]{1,60})', text):
            add('onsite_use', place)
    for limit in re.findall(r'(?:応募資格[^。]{0,50}?|応募は)(\d{1,2}歳以上)', text):
        add('age', limit)
    for place in REGION.findall(text):
        add('region', place)
    return facts, bool(END_WORD.search(text))


def campaign_document(doc):
    title = doc.title + ' ' + ' '.join(text for text, heading, _ in doc.lines if heading)[:350]
    text = ' '.join(line for line, _, _ in doc.lines)
    if re.search(r'(?:プレゼント|キャンペーン)(?:情報)?一覧', doc.title):
        return False
    return bool((re.search(r'キャンペーン|プレゼント|懸賞|抽選|投票|大賞|モニター', title)
                 or (PERIOD.search(text) and re.search(r'賞品|抽選|当選', text)))
                and re.search(r'応募|投票|抽選|当選|賞品', text))


def is_campaign_page(html):
    """Identify the subject of a single announcement. An affirmative result is not organizer verification."""
    return campaign_document(Document(html))


def linked_form_destination(raw, final):
    return host(raw) == host(final) or (host(raw) == 'forms.gle' and host(final) == 'docs.google.com'
                                        and https_url(final).path.startswith('/forms/'))


def inspect_entry(entry, fetch_page, now, official_hosts, *, campaign_platform=False):
    """Private editorial triage only. A roundup never supplies the applicant's conditions."""
    origin = entry['url']
    result = dict(title=entry['title'], official_url=origin, organizer_verified=False, rules_url=None,
                  form_url=None, rules_urls=[], form_urls=[], round_key=None, round_evidence=None,
                  conditions={}, unconfirmed=list(FACT_FIELDS), status='held', reason=None)

    def hold(reason):
        result['reason'] = reason
        return result

    trusted_host = host(origin) in official_hosts
    if host(origin) in FORM_HOSTS or (not trusted_host and origin in entry.get('article_forms', [])):
        return hold('unverified-form-relationship')
    try:
        announcement = fetch_page(origin)
    except FetchBudget:
        raise
    except FetchError as exc:
        return hold('announcement-unavailable: ' + str(exc))
    base = announcement.url
    if host(base) != host(origin):
        return hold('unverified-announcement-redirect')
    result['official_url'] = base
    try:
        doc = Document(announcement.text)
    except FetchError as error:
        return hold('announcement-unavailable: ' + str(error))
    title = doc.title + ' ' + ' '.join(text for text, heading, _ in doc.lines if heading)[:350]
    if not https_url(base).path.strip('/') or not campaign_document(doc):
        return hold('not-an-individual-announcement')
    result['organizer_verified'] = trusted_host
    result['article_title'] = entry['title']
    result['title'] = (doc.title or next((line for line, heading, _ in doc.lines if heading), entry['title']))[:200]
    links = official_links(doc, base)
    if not trusted_host and not campaign_platform:
        # Organization schema is a claim made by this site. Record corroborating on-page attribution
        # for the editor, without trusting its external forms or certifying its entry conditions.
        text = ' '.join(t for t, _, _ in doc.lines)
        for name, homepage in doc.organizations:
            target = checked_link(base, homepage)
            if (name and target and host(target) == host(base)
                    and (re.search(r'主催(?:者)?[\s：:]{0,6}' + re.escape(name), text)
                         or re.search(re.escape(name) + r'.{0,12}(?:主催|が実施)', text))):
                result['organizer_evidence'] = {'name': name, 'homepage': target, 'source_url': base,
                                                'check': 'confirm-organizer-domain-independently'}
                result['declared_urls'] = links
                return hold('organizer-needs-independent-review')
        return hold('unverified-organizer')
    pages = {base: doc}
    problem = None
    def read_links(kind):
        nonlocal problem
        urls = links[kind]
        for index, raw in enumerate(list(urls)):
            if index >= 4:
                problem = problem or 'multiple-links-need-review'
                break
            if campaign_platform and https_url(raw).netloc != https_url(base).netloc:
                problem = problem or 'platform-external-entry-needs-review'
                continue
            if urldefrag(raw).url in pages:
                continue
            try:
                linked = fetch_page(raw)
            except FetchBudget:
                raise
            except FetchError as exc:
                problem = problem or (kind + '-unavailable: ' + str(exc))
                continue
            if not linked_form_destination(raw, linked.url) or (campaign_platform and linked.url != urldefrag(raw).url):
                problem = problem or ('unverified-' + kind + '-redirect')
                continue
            urls[index] = linked.url
            if linked.url not in pages:
                try:
                    pages[linked.url] = Document(linked.text)
                except FetchError as error:
                    problem = problem or (kind + '-unavailable: ' + str(error))
                    continue
            if kind == 'rules':
                for url in official_links(pages[linked.url], linked.url)['form']:
                    if url not in links['form']:
                        links['form'].append(url)
    read_links('rules')
    read_links('form')
    if campaign_platform:
        for url in links['form']:
            page = pages.get(urldefrag(url).url)
            if not page or not page.inline_form:
                problem = problem or 'platform-entry-path-needs-review'
                continue
            for action in page.form_actions:
                target = checked_link(url, action) if action else url
                if not target or https_url(target).netloc != https_url(base).netloc:
                    problem = problem or 'platform-external-entry-needs-review'
    for action in doc.post_targets:
        target = checked_link(base, action)
        if target:
            links['form'].append(target)
        problem = problem or 'post-only-form'
    for kind in ('rules', 'form'):
        result[kind + '_urls'] = list(dict.fromkeys(links[kind]))
        result[kind + '_url'] = next(iter(result[kind + '_urls']), None)
    forms = entry.get('article_forms', [])
    if any(url_key(url) not in {url_key(v) for v in [origin, base, *result['form_urls']]} for url in forms):
        problem = problem or 'unverified-form-relationship'

    observations = {}
    ended = False
    for url, page in pages.items():
        facts, closed = page_facts(page)
        ended |= closed
        for field, values in facts.items():
            for value in values:
                observations.setdefault(field, {})[value] = url
    for field, values in observations.items():
        if len(values) == 1:
            value, source = next(iter(values.items()))
            result['conditions'][field] = {'value': value, 'source_url': source}
        else:
            result.setdefault('conflicts', {})[field] = [{'value': value, 'source_url': values[value]} for value in sorted(values)]
    result['unconfirmed'] = [field for field in FACT_FIELDS if field not in result['conditions']]
    dates = result['conditions']
    edition_pattern = r'第\s*([1-9]\d{0,5})\s*回'
    editions = set(re.findall(edition_pattern, normalize('NFKC', title)))
    if not editions:
        for line, _, _ in doc.lines:
            # A labelled edition is also usable when the page keeps a generic title for every round.
            editions.update(re.findall(r'開催回[：:\s]*' + edition_pattern, normalize('NFKC', line)))
    if len(editions) == 1:
        result['edition'], = editions
    if 'deadline' in dates:
        end = dates['deadline']
        result['round_key'] = (dates['opens_on']['value'] + '/' if 'opens_on' in dates else 'end:') + end['value']
        result['round_evidence'] = dict(kind='period' if 'opens_on' in dates else 'deadline',
                                       value=result['round_key'], source_url=end['source_url'])
    elif 'edition' in result:
        result['round_key'] = 'round:' + result['edition']
        result['round_evidence'] = dict(kind='round', value=result['round_key'], source_url=base)
    if result.get('conflicts'):
        return hold('conflicting-official-conditions')
    if problem:
        return hold(problem)
    if ended or ('deadline' in dates and dates['deadline']['value'] < now.astimezone(ZoneInfo('Asia/Tokyo')).date().isoformat()):
        return hold('expired')
    if any(dates.get(field, {}).get('value') == 'JP-excluded' for field in ('residence', 'shipping')):
        return hold('japan-excluded')
    if dates.get('purchase', {}).get('value') == 'required':
        return hold('purchase-required')
    if dates.get('cost', {}).get('value') == 'paid':
        return hold('paid-entry')
    if 'deadline' not in dates:
        return hold('deadline-unconfirmed')
    result.update(status='needs-review', reason='official-announcement-awaiting-review')
    return result
