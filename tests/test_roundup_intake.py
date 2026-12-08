import copy
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from radar.roundup_fetch import FetchBudget, Page
from radar.roundup_intake import merge_queue, registered_round, registry, route_search, same_round
from radar.search_intake import review_queue


ARTICLE = 'https://roundup.example.org/article/december'
OTHER = 'https://news.example.org/articles/winter'
OFFICIAL = 'https://maker.example.org/giveaway/'
FORM = 'https://entry.example.org/form/abc'
SECOND = 'https://other.example.org/campaign/2'
NOW = datetime(2026, 12, 8, tzinfo=timezone.utc)
CONFIG = {'article_hosts': ['roundup.example.org', 'news.example.org'],
          'organizers': [{'announcement': OFFICIAL}, {'announcement': SECOND}]}


def lead(url):
    return {'url': url, 'genre': 'giveaway', 'market': 'JP'}


def report(urls, now=NOW):
    return {'checked_at': now.isoformat(), 'source_leads': {'links': [lead(u) for u in urls]}}


def evidence(entry, fetch, now, hosts):
    url = entry['url']
    end = '2027-01-31' if now.month == 1 else '2026-12-31'
    return {'title': entry['title'], 'official_url': url, 'rules_url': None,
            'form_url': FORM if url == OFFICIAL else None, 'round_key': 'end:' + end,
            'conditions': {'deadline': {'value': end, 'source_url': url}}, 'unconfirmed': ['residence'],
            'organizer_verified': True, 'status': 'needs-review', 'reason': 'official-announcement-awaiting-review'}


def sections(url, _html):
    if url in [ARTICLE, OTHER]:
        return [{'url': OFFICIAL, 'title': 'First'}, {'url': SECOND, 'title': 'Second'}]
    return []


class RoundupRoutingTest(unittest.TestCase):
    def setUp(self):
        self.fetch = lambda url: Page(url, '<title>応募キャンペーン</title><main>賞品の応募方法</main>')
        self.articles = patch('radar.roundup_intake.extract_entries', side_effect=sections)
        self.inspect = patch('radar.roundup_intake.inspect_entry', side_effect=evidence)
        self.articles.start()
        self.inspect.start()
        self.addCleanup(self.articles.stop)
        self.addCleanup(self.inspect.stop)

    def run_case(self, r, state=None, rows=None, sources=None, now=NOW, **kwargs):
        return route_search(r, state or {}, rows or [], sources or {}, {'quests': []}, CONFIG, now,
                            fetch=kwargs.pop('fetch', self.fetch), **kwargs)

    def test_sources_merge_and_only_incremental_editorial_approvals_count(self):
        r = report([OFFICIAL, ARTICLE, OTHER])
        state = self.run_case(r)
        items = r['search_review']['items']
        self.assertEqual(len(items), 2)
        direct = next(i for i in items if i['url'] == OFFICIAL)
        self.assertEqual({k:v for k,v in direct.items() if k != 'roundup_evidence'}, review_queue([lead(OFFICIAL)])['items'][0])
        self.assertEqual(direct['roundup_evidence']['discovery_articles'], sorted([ARTICLE, OTHER]))
        metrics = r['roundup_review']['metrics']
        self.assertEqual((metrics['direct']['new_candidates'], metrics['roundup']['new_candidates']), (1, 1))
        self.assertEqual(metrics['roundup']['expanded_articles'], 2)
        records = [{'id': x, 'source_id': x, 'official_url': url, 'deadline_date': '2026-12-31',
                    'published_status': 'approved', 'verification_status': 'verified'}
                   for x, url in [('first', OFFICIAL), ('second', SECOND)]]
        sources = {x['id']: {'official_url': x['official_url'], 'approved_destination': x['official_url'], 'active': True}
                   for x in records}
        later = report([])
        self.run_case(later, state, records, sources)
        metrics = later['roundup_review']['metrics']
        self.assertEqual((metrics['direct']['approved'], metrics['roundup']['approved']), (1, 1))
        self.assertFalse(later['search_review']['items'])

    def test_same_url_across_official_rounds(self):
        source = {'monthly': {'official_url': OFFICIAL, 'approved_destination': OFFICIAL, 'active': True}}
        rows = [{'id':'monthly', 'source_id':'monthly', 'official_url':OFFICIAL, 'deadline_date':'2026-12-31',
                 'published_status':'approved','verification_status':'verified'}]
        dec = report([ARTICLE])
        state = self.run_case(dec, rows=rows, sources=source)
        self.assertEqual(len(dec['search_review']['items']), 1)
        jan = NOW + timedelta(days=31)
        r = report([ARTICLE], jan)
        self.run_case(r, state, rows, source, jan)
        result = [c for c in r['roundup_review']['campaigns'] if c['official_url'] == OFFICIAL]
        self.assertEqual([(c['disposition'], c['round_key']) for c in result],
                         [('known', 'end:2026-12-31'), ('review', 'end:2027-01-31')])
        self.assertEqual(len(r['search_review']['items']), 2)

    def test_direct_credit_ends_with_the_previous_official_round(self):
        first = report([OFFICIAL, ARTICLE])
        state = self.run_case(first)
        jan = NOW + timedelta(days=31)
        later = report([ARTICLE], jan)
        self.run_case(later, state, now=jan)
        monthly = [c for c in later['roundup_review']['campaigns'] if c['official_url'] == OFFICIAL]
        self.assertEqual([c['direct_overlap'] for c in monthly], [True, False])
        self.assertEqual(later['roundup_review']['metrics']['roundup']['new_candidates'], 2)

    def test_official_editions_and_periods_with_a_shared_deadline(self):
        item = evidence({'title': 'Entry', 'url': OFFICIAL}, None, NOW, ())
        start = {'value': '2026-12-01', 'source_url': OFFICIAL}
        a = {**item, 'round_key': '2026-12-01/2026-12-31', 'conditions': {**item['conditions'], 'opens_on': start}}
        b = {**a, 'round_key': '2026-12-15/2026-12-31', 'conditions': {
            **a['conditions'], 'opens_on': {**start, 'value': '2026-12-15'}}}
        self.assertFalse(same_round(a, b))
        self.assertTrue(same_round(a, item))
        self.assertFalse(same_round({**a, 'edition': '1'}, {**a, 'edition': '2'}))
        row = {'id': 'monthly', 'source_id': 'm', 'official_url': OFFICIAL, 'title_ja': '第１回 プレゼント',
               'published_status':'approved', 'verification_status':'verified'}
        source = {'m': {'active':True, 'official_url':OFFICIAL, 'approved_destination':OFFICIAL}}
        records = registry([row], source, {'quests':[]})
        numbered = {**item, 'conditions': {}, 'round_key': 'round:2'}
        self.assertEqual(registered_round(numbered, records), (None, False))
        unknown = registry([{**row, 'title_ja': '毎月のプレゼント'}], source, {'quests':[]})
        self.assertEqual(registered_round(numbered, unknown), (None, True))

    def test_printed_24_hour_deadline_matches_the_reviewed_midnight(self):
        item = evidence({'title': 'Entry', 'url': OFFICIAL}, None, NOW, ())
        item['conditions'] = {
            'deadline': {'value': '2027-01-11', 'source_url': OFFICIAL},
            'deadline_local': {'value': '2027-01-12T00:00', 'source_url': OFFICIAL},
        }
        row = {'id': 'quiz', 'source_id': 'quiz', 'official_url': OFFICIAL, 'published_status': 'approved',
               'verification_status': 'verified', 'deadline_local_datetime': '2027-01-12T00:00'}
        source = {'quiz': {'active': True, 'official_url': OFFICIAL, 'approved_destination': OFFICIAL}}
        records = registry([row], source, {'quests': []})
        self.assertEqual(registered_round(item, records), (records[0], False))
        item['conditions'] = {'deadline': {'value': '2027-02-11', 'source_url': OFFICIAL}}
        self.assertEqual(registered_round(item, records), (None, False))

    def test_limited_work_resumes_even_without_a_new_search(self):
        r = report([ARTICLE])
        state = self.run_case(r, job_limit=1)
        self.assertEqual(r['roundup_review']['metrics']['unprocessed'], 2)
        self.assertEqual(r['search_review']['items'], [])
        with patch('radar.roundup_intake.inspect_entry', side_effect=FetchBudget('request-budget')):
            stopped = report([])
            state = self.run_case(stopped, state)
            self.assertEqual(len(stopped['roundup_review']['unprocessed']), 2)
        again = report([])
        state = self.run_case(again, state)
        self.assertEqual(again['roundup_review']['metrics']['unprocessed'], 0)
        self.assertEqual(len(again['search_review']['items']), 2)
        repeated = report([ARTICLE])
        self.run_case(repeated, state, fetch=lambda _: self.fail('unexpected fetch on duplicate input'))
        self.assertEqual(repeated['roundup_review']['metrics']['roundup']['new_candidates'], 0)

    def test_article_and_form_alias_do_not_add_a_third_queue_item(self):
        r = report([ARTICLE])
        self.run_case(r)
        tracked = copy.deepcopy(r['roundup_review']['campaigns'])
        self.assertEqual(len(merge_queue([lead(FORM)], tracked)['items']), 2)

    def test_unconfirmed_source_counts_only_after_the_organizer_is_verified(self):
        r = report([ARTICLE])
        def unresolved(*args):
            return {**evidence(*args), 'organizer_verified': False, 'status': 'held', 'reason': 'unverified-organizer'}
        with patch('radar.roundup_intake.inspect_entry', side_effect=unresolved):
            state = self.run_case(r)
        self.assertEqual(r['search_review']['items'], [])
        self.assertEqual(len(r['search_review']['held_sources']), 2)
        self.assertEqual(r['roundup_review']['metrics']['roundup']['new_candidates'], 0)
        later = NOW + timedelta(days=1)
        updated = report([ARTICLE], later)
        self.run_case(updated, state, now=later)
        self.assertEqual(len(updated['search_review']['items']), 2)
        self.assertEqual(updated['search_review']['held_sources'], [])
        self.assertEqual(updated['roundup_review']['metrics']['roundup']['new_candidates'], 2)
