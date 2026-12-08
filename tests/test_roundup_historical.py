import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from radar.pipeline import ROOT, dump, inputs, publish, read, stamp
from radar.review_preview import load_queue
from radar.roundup_fetch import FetchError, Page
from radar.roundup_intake import route_search


FIXTURES = ROOT / 'tests/fixtures/roundups'
ARTICLE = 'https://note.com/cater0/n/n41e454945a4b'
KNOWN_IDS = {'sangaria-cocoa-2026-12', 'cemedine-c88-draw-2026'}
COHORT = {
    'でん六': ('https://denroku.co.jp/present_info/', '2026-12-20'),
    'ホテル1899': ('https://1899.jp/1899park/present-1/', '2026-12-22'),
    'おいしい山形': ('https://nmai.org/present.html', '2026-12-31'),
    '家電大賞': ('https://kaden.watch.impress.co.jp/docs/column_special/2155162.html', '2027-01-04'),
    'モランボン': ('https://www.moranbong.co.jp/knowenjoy/detail/12083.html', '2027-01-05'),
    '久光製薬': ('https://www.hisamitsu.info/feitas/campaign/', '2027-01-11'),
}


class HistoricalRoundupTest(unittest.TestCase):
    def setUp(self):
        rows, sources = inputs()
        # Only the two already-published draws in this historical article count as known.
        self.rows = [r for r in rows if r['id'] in KNOWN_IDS]
        self.sources = {r['source_id']: sources[r['source_id']] for r in self.rows}
        self.editorial = {'quests': []}
        self.config = read(ROOT / 'data/roundup-sources.json')
        self.pages = read(FIXTURES / 'official-2026-12.json')
        self.report = read(FIXTURES / 'discovery-2026-12-06.json')
        self.now = stamp('2026-12-08T12:00:00Z')
        self.fetched = []

    def fetch(self, url):
        self.fetched.append(url)
        if url == ARTICLE:
            return Page(url, (FIXTURES / 'article-2026-12-06.html').read_text())
        if url not in self.pages:
            raise FetchError('page-not-in-recorded-sample')
        page = self.pages[url]
        return Page(page['final_url'], page['html'])

    def route(self, state):
        return route_search(self.report, state, self.rows, self.sources, self.editorial,
                            self.config, self.now, fetch=self.fetch)

    def test_all_eleven_sections_and_the_six_named_official_campaigns(self):
        old_queue = self.report['search_review']['items']
        self.route({})
        result = self.report['roundup_review']
        metrics = result['metrics']['roundup']
        self.assertEqual((metrics['expanded_articles'], metrics['campaign_links'],
                          metrics['official_campaigns'], metrics['new_candidates'], metrics['approved']),
                         (1, 11, 11, 9, 0))
        campaigns = {c['official_url']: c for c in result['campaigns']}
        self.assertCountEqual(
            (c['official_url'] for c in campaigns.values() if c['disposition'] == 'known'),
            (r['official_url'] for r in self.rows))
        queued = self.report['search_review']['items']
        self.assertNotIn(ARTICLE, {item['url'] for item in queued})
        self.assertEqual(len({item['url'] for item in queued if item.get('roundup_evidence')}), 9)
        # The surviving direct lead has exactly the historical review shape.
        direct = [item for item in queued if item['source'] == 'openai-web-search']
        self.assertEqual(direct, [item for item in old_queue if 'www.jaise.jp/' in item['url']])

        for name, (url, end) in COHORT.items():
            with self.subTest(name=name):
                c = campaigns[url]
                self.assertTrue(c['organizer_verified'])
                self.assertIn(name, c['article_title'])
                self.assertEqual(c['discovery_articles'], [ARTICLE])
                facts = c['conditions']
                self.assertEqual(facts['deadline']['value'], end)
                self.assertNotIn(ARTICLE, [fact['source_url'] for fact in facts.values()])
                self.assertIn(c['form_url'], c['form_urls'])
                if name == 'でん六':
                    self.assertEqual((c['status'], c['reason']), ('held', 'post-only-form'))
                    self.assertNotIn(c['form_url'], self.fetched)
                else:
                    self.assertEqual((c['status'], c['reason']), ('needs-review', 'official-announcement-awaiting-review'))
                if name in ('モランボン', '久光製薬'):
                    self.assertEqual(facts['residence']['value'], 'JP')
                else:
                    self.assertIn('residence', c['unconfirmed'])
        hotel = campaigns[COHORT['ホテル1899'][0]]
        self.assertIn('ホテル1899東京', hotel['conditions']['onsite_use']['value'])
        self.assertTrue(hotel['form_url'].startswith('https://willap.jp/'))
        self.assertEqual(campaigns[COHORT['おいしい山形'][0]]['conditions']['registration']['value'], 'optional')
        self.assertTrue(campaigns[COHORT['家電大賞'][0]]['form_url'].startswith('https://docs.google.com/forms/'))
        hisamitsu = campaigns[COHORT['久光製薬'][0]]['conditions']
        self.assertEqual({field: hisamitsu[field]['value'] for field in ('purchase', 'sns', 'age')},
                         {'purchase': 'not-required', 'sns': 'optional', 'age': '15歳以上'})

    def test_same_artifact_replays_without_duplicate_pending_items(self):
        previous = self.route({})
        old_items = list(self.report['search_review']['items'])
        self.route(previous)
        metrics = self.report['roundup_review']['metrics']
        self.assertEqual(metrics['roundup']['new_candidates'], 0)
        self.assertEqual(metrics['direct']['new_candidates'], 0)
        self.assertEqual(self.report['search_review']['items'], old_items)
        imported = load_queue([self.report, self.report], self.rows, self.sources, self.editorial)
        self.assertEqual({(i['url'], i.get('roundup_evidence', {}).get('round_key')) for i in imported['items']},
                         {(i['url'], i.get('roundup_evidence', {}).get('round_key')) for i in old_items})
        self.assertEqual(len(imported['items']), len(old_items))

    def test_private_queue_cannot_reach_the_static_site(self):
        self.route({})
        with tempfile.TemporaryDirectory() as work:
            path = Path(work)
            (path / 'site').symlink_to(ROOT / 'site', target_is_directory=True)
            (path / 'data').symlink_to(ROOT / 'data', target_is_directory=True)
            dump(path / 'var/candidates.json', self.report)
            # The existing two registry records were most recently checked on the 8th.
            build_at = self.now.isoformat()
            publish(self.rows, self.sources, {}, path / 'var/published.json',
                    path / 'var/operations.sqlite', self.now)
            subprocess.run(['node', 'site/build.mjs'], cwd=path, check=True, capture_output=True,
                           env={'PATH': os.environ['PATH'], 'QA_NOW': build_at})
            dist = path / 'dist'
            exported = {r['id'] for r in read(dist / 'opportunities.json')['records']
                        if r['listing_type'] == 'opportunity'}
            self.assertEqual(exported, KNOWN_IDS)
            for route in ('opportunities.json', 'ja/index.html', 'ja/sweepstakes/index.html',
                          'ja/feed.xml', 'en/feed.xml', 'sitemap.xml'):
                body = (dist / route).read_text()
                self.assertNotIn(ARTICLE, body, route)
                for url, _ in COHORT.values():
                    self.assertNotIn(url, body, route)
