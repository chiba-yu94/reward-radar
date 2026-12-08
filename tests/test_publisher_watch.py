import json
import unittest
from datetime import datetime, timezone

from radar.publisher_watch import LIVE_CATALOG, build_publisher_report, monthly_record

NOW = datetime(2026, 12, 1, 7, tzinfo=timezone.utc)
NEXT = datetime(2026, 12, 26, 7, tzinfo=timezone.utc)
MARIN = 'https://maker.example.org/campaign/monthly/'
EBARA = 'https://index.example.org/campaign/'
TERMS = 'https://maker.example.org/terms/'
DATA = {'provider': 'Maker', 'name': 'メーカー', 'mode': 'monthly', 'endpoint': MARIN,
        'terms_url': TERMS, 'reviewed_on': '2026-12-01',
        'prize_pattern': r'賞品:(.+?) 応募期間'}
INDEX = {'provider': 'Index', 'name': '一覧', 'mode': 'index', 'endpoint': EBARA,
         'terms_url': 'https://index.example.org/terms/', 'reviewed_on': '2026-12-01',
         'article_path': '/campaign/[a-z0-9-]+/'}
SOURCES = {'maker': {'country': 'JP', 'official_url': MARIN,
                     'approved_destination': 'https://maker.example.org/present/'}}
ROWS = [{'id': 'current', 'provider': 'Maker', 'source_id': 'maker', 'category': 'sweepstakes',
         'official_url': SOURCES['maker']['approved_destination'], 'source_url': MARIN,
         'published_status': 'approved', 'deadline': '2026-12-24T14:59:59Z'}]
EDITORIAL = {'quests': [], 'guides': []}


def render(text):
    return f'<main>{text}</main>'.encode()


class PublisherWatchTest(unittest.TestCase):
    def execute(self, *, text='', config=None, previous=None, now=NOW, live=True, index='', robots=None, rows=ROWS):
        calls = []
        def fetch(url, allowed, types, headers, **kwargs):
            self.assertEqual(url, allowed)
            self.assertIsNone(headers)
            calls.append(url)
            if url == LIVE_CATALOG:
                if live is None:
                    raise OSError('offline')
                return json.dumps({'records': rows if live else []}).encode()
            if url.endswith('/robots.txt'):
                return robots if robots is not None else b'User-agent: *\nDisallow: /search/*\n'
            if url == MARIN:
                return render(text)
            if url == EBARA:
                return render(index)
            self.fail(f'unapproved network request: {url}')
        report, state = build_publisher_report([DATA] if config is None else config, rows, SOURCES,
                                               EDITORIAL, [], previous or {}, now, fetch=fetch)
        return report, state, calls

    def test_actual_publication_required_and_retained_after_expiry_or_outage(self):
        none, _, calls = self.execute(config=[], live=False)
        self.assertEqual(none['organizers'], [])
        self.assertEqual(calls, [LIVE_CATALOG])
        found, state, _ = self.execute(config=[], live=True)
        self.assertEqual(found['organizers'][0]['published_listings'], ['opportunities/current'])
        self.assertEqual(found['organizers'][0]['watch'], 'needs-official-index')
        remembered, _, _ = self.execute(config=[], live=None, previous=state, now=NEXT)
        self.assertEqual(remembered['catalog_status'], 'unavailable')
        self.assertEqual(remembered['organizers'], found['organizers'])

    def test_same_url_new_december_to_january_round_not_duplicate(self):
        dec = '賞品：ケーキ 応募期間：11月25日～12月24日'
        jan = '賞品：ジャム 応募期間：12月25日～1月24日'
        report, state, _ = self.execute(text=dec)
        self.assertEqual(report['checks'][MARIN]['disposition'], 'known-round')
        self.assertEqual(report['candidates'], [])
        new, state2, calls = self.execute(text=jan, previous=state, now=NEXT)
        row, = new['candidates']
        self.assertEqual((row['url'], row['opens_at'], row['deadline'], row['status']),
                         (MARIN, '2026-12-25', '2027-01-24', 'needs-review'))
        self.assertTrue(row['year_inferred'])
        self.assertNotIn('ジャム', json.dumps(new, ensure_ascii=False))
        self.assertNotIn('ジャム', json.dumps(state2, ensure_ascii=False))
        self.assertNotEqual(state['observations'][MARIN]['round_id'], row['round_id'])
        corrected, _, _ = self.execute(text=jan.replace('ジャム', '季節のジャム'), previous=state2,
                                       now=datetime(2026, 12, 27, 7, tzinfo=timezone.utc))
        self.assertEqual(corrected['candidates'][0]['round_id'], row['round_id'])
        self.assertEqual(corrected['candidates'][0]['first_seen_at'], row['first_seen_at'])
        self.assertEqual(calls, [LIVE_CATALOG, 'https://maker.example.org/robots.txt', MARIN])

    def test_reviewed_monthly_round_uses_organizer_date_in_each_deadline_format(self):
        text = '賞品：ケーキ 応募期間：11月25日～12月24日'
        for spec in (
                {'deadline_date': '2026-12-24', 'deadline_date_only': True, 'deadline_timezone': 'Asia/Tokyo'},
                {'deadline_local_datetime': '2026-12-24T08:00'},
                {'deadline_at': '2026-12-23T19:00:00-05:00'},
                {'deadline': '2026-12-23T16:00:00Z'}):
            with self.subTest(spec=spec):
                rows = [{**ROWS[0], 'deadline': None, **spec}]
                report, state, _ = self.execute(text=text, rows=rows)
                self.assertEqual(report['checks'][MARIN]['disposition'], 'known-round')
                self.assertEqual(report['candidates'], [])
                next_round, _, _ = self.execute(text='賞品：ジャム 応募期間：12月25日～1月24日',
                                                rows=rows, previous=state, now=NEXT)
                self.assertEqual([r['deadline'] for r in next_round['candidates']], ['2027-01-24'])

    def test_distinguishes_robots_from_page_parsing_without_echoing_external_data(self):
        report, _, calls = self.execute(robots=b'blocked upstream')
        self.assertEqual(report['checks'][MARIN], {
            'status': 'failed', 'stage': 'robots', 'error_type': 'ValueError',
            'reason': 'robots-unverified'})
        self.assertNotIn(MARIN, calls)
        report, _, calls = self.execute(text='wrong layout')
        self.assertIn(MARIN, calls)
        self.assertEqual(report['checks'][MARIN], {
            'status': 'failed', 'stage': 'page-parse', 'error_type': 'ValueError',
            'reason': 'monthly-evidence-ambiguous'})
        self.assertFalse(report['candidates'])

    def test_robots_denial_never_fetches_publisher_page(self):
        report, _, calls = self.execute(robots=b'User-agent: *\nDisallow: /campaign/\n')
        self.assertEqual(report['checks'][MARIN]['status'], 'robots-disallowed')
        self.assertNotIn(MARIN, calls)
        self.assertEqual(report['candidates'], [])

    def test_unreviewed_hosts_and_external_links_never_fetched(self):
        index = ('<a href="/campaign/free/">プレゼント</a>'
                 '<a href="/campaign/paid/">プレゼント</a>'
                 '<a href="/campaign/paid/">対象商品購入したレシートで応募</a>'
                 '<a href="https://unreviewed.example.org/campaign/free/">プレゼント</a>')
        report, _, calls = self.execute(config=[INDEX, {**DATA, 'mode': 'review-needed'}], index=index)
        self.assertEqual([r['url'] for r in report['candidates']], [EBARA + 'free/'])
        self.assertEqual(calls, [LIVE_CATALOG, 'https://index.example.org/robots.txt', EBARA])

    def test_stale_monthless_snapshot_does_not_turn_into_same_dates_next_year(self):
        dec = '賞品：ケーキ 応募期間：11月25日～12月24日'
        _, state, _ = self.execute(text=dec)
        future, _, _ = self.execute(text=dec, previous=state,
                                     now=datetime(2027, 12, 1, 7, tzinfo=timezone.utc))
        self.assertEqual(future['checks'][MARIN]['disposition'], 'known-round')
        self.assertEqual(future['candidates'], [])
