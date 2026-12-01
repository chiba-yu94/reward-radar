import copy
import json
import shutil
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from radar.discovery_leads import discover_leads, genre_hints, request_body
from radar.pipeline import ROOT, dump, inputs, read
from radar.review_preview import load_queue, preview, stage
from radar.search_intake import review_queue

RULES = 'https://organizer.example.org/synthetic-rules/'
NOW = datetime(2026, 12, 1, 6, tzinfo=timezone.utc)


def lead(url=RULES, genre='giveaway', market='JP'):
    return {'url': url, 'genre': genre, 'market': market}


class SearchIntakeTest(unittest.TestCase):
    def setUp(self):
        self.rows, self.sources = inputs()
        self.editorial = read(ROOT / 'data/editorial.json')

    def test_jp_priority_does_not_add_requests(self):
        jp = json.loads(request_body('JP', NOW.date(), set()))
        gb = json.loads(request_body('GB', NOW.date(), set()))
        self.assertEqual(jp['max_tool_calls'], 1)
        self.assertIn('residents of Japan', jp['input'])
        self.assertIn('no social account', jp['input'])
        self.assertIn('skill competitions', gb['input'])

    def test_focused_lookup_calls_only_japan_and_allows_revisiting_a_host(self):
        calls = []
        def send(body, token):
            calls.append(json.loads(body))
            return {'status': 'completed', 'output': [
                {'type': 'web_search_call', 'status': 'completed',
                 'action': {'type': 'search', 'sources': [{'url': RULES}]}}
            ]}
        result = discover_leads('fixture-token', {'organizer.example.org'}, NOW.date(),
                                send=send, jp_focus='公式キャンペーン名')
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]['max_tool_calls'], 1)
        self.assertIn('公式キャンペーン名', calls[0]['input'])
        self.assertEqual(set(result['markets']), {'JP'})
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['links'][0]['url'], RULES)

    def test_genre_hints_require_a_supported_url_and_no_conflict(self):
        two = 'https://example.org/conflict'
        output = [{'type': 'message', 'role': 'assistant', 'content': [
            {'type': 'output_text', 'text':
                f'LEAD\tgiveaway\t{RULES}\nLEAD\tskill-competition\t{two}\n'
                f'LEAD\treward-program\t{two}\nLEAD\tgiveaway\thttps://example.org/invented'}]}]
        self.assertEqual(genre_hints(output, {RULES, two}), {RULES: 'giveaway'})

    def test_dedup_and_no_inferred_eligibility(self):
        queue = review_queue([
            lead(), lead('https://www.organizer.example.org/synthetic-rules#terms', genre=None),
            lead('https://example.org/keep?campaign=1', 'skill-competition'),
            lead('https://example.org/keep?campaign=2', 'reward-program'),
            lead('https://example.org/ambiguous', 'giveaway'),
            lead('https://example.org/ambiguous', 'reward-program'),
            lead('https://example.org/already-reviewed/#top'), lead('https://127.0.0.1/private'),
        ], {'https://www.example.org/already-reviewed'})
        self.assertEqual((queue['received'], queue['known'], queue['duplicates'], queue['invalid']), (8, 1, 2, 1))
        self.assertEqual(queue['by_genre'], {'giveaway': 1, 'skill-competition': 1,
                                            'reward-program': 1, 'unclassified': 1})
        self.assertTrue(all(item['status'] == 'needs-review' and 'eligible_countries' not in item
                            for item in queue['items']))

    def decision(self):
        orig = next(row for row in self.rows if row['id'] == 'pilkul-aginglife-monitor-2026')
        row = copy.deepcopy(orig)
        source = copy.deepcopy(self.sources[orig['source_id']])
        row.update(id='synthetic-preview-giveaway', source_id='synthetic-preview-giveaway',
                   official_url=RULES, source_url=RULES, geography_source_url=RULES,
                   title_ja='動作確認用の懸賞', title_en='Synthetic preview giveaway')
        row['application']['source_url'] = RULES
        source.update(id=row['id'], official_url=RULES, approved_destination=RULES, supporting_urls=[])
        return {'approved_for_preview': True, 'official_evidence_checked': True,
                'lead_url': RULES, 'genre': 'giveaway', 'record': row, 'source': source}

    def fixture_root(self, out):
        path = Path(out) / 'fixture'
        (path / 'data').mkdir(parents=True)
        (path / 'site').symlink_to(ROOT / 'site', target_is_directory=True)
        shutil.copyfile(ROOT / 'data/taxonomy.json', path / 'data/taxonomy.json')
        row = next(row for row in self.rows if row['id'] == 'pilkul-aginglife-monitor-2026')
        dump(path / 'data/opportunities.json', [row])
        dump(path / 'data/sources.json', [self.sources[row['source_id']]])
        dump(path / 'data/editorial.json', {'quests': [], 'guides': []})
        shutil.copyfile(ROOT / 'data/rss-publications.json', path / 'data/rss-publications.json')
        return path

    def test_unreviewed_and_existing_records_do_not_progress(self):
        queue = review_queue([lead()])
        decision = self.decision()
        original = (self.rows, self.sources, self.editorial)
        with self.assertRaisesRegex(ValueError, 'Explicit editorial'):
            stage(queue, {**decision, 'official_evidence_checked': False}, *original, NOW)
        with self.assertRaisesRegex(ValueError, 'not in the review queue'):
            stage(review_queue([]), decision, *original, NOW)
        duplicate = {**decision, 'record': {**decision['record'], 'id': self.rows[0]['id']}}
        with self.assertRaisesRegex(ValueError, 'Duplicate listing ID'):
            stage(queue, duplicate, *original, NOW)

    @unittest.skipUnless(shutil.which('node'), 'Node required for end-to-end preview')
    def test_full_local_preview_renders_reviewed_only_in_both_languages(self):
        inputs_before = (ROOT / 'data/opportunities.json').read_bytes()
        pending = 'https://example.org/unreviewed/'
        reports = [{'source_leads': {'links': [lead(), lead(pending, None)]}}]
        queue = load_queue(reports, self.rows, self.sources, self.editorial)
        with tempfile.TemporaryDirectory() as out:
            site = preview(queue, self.decision(), Path(out) / 'preview', NOW, root=self.fixture_root(out))
            for lang in ('ja', 'en'):
                href = f'/{lang}/opportunities/synthetic-preview-giveaway/'
                page = site / href.strip('/') / 'index.html'
                self.assertTrue(page.is_file())
                self.assertIn(RULES, page.read_text())
                self.assertIn(href, (site / lang / 'sweepstakes/index.html').read_text())
                self.assertNotIn(pending, (site / lang / 'opportunities/index.html').read_text())
            self.assertNotIn(pending, (site / 'opportunities.json').read_text())
        self.assertEqual((ROOT / 'data/opportunities.json').read_bytes(), inputs_before)

    @unittest.skipUnless(shutil.which('node'), 'Node required for end-to-end preview')
    def test_reviewed_skill_contest_uses_existing_editorial_directory(self):
        row = copy.deepcopy(next(r for r in self.editorial['quests'] if r['id'] == 'hacktale-award-2027'))
        row.update(id='synthetic-preview-contest', official_url=RULES)
        row['review'].update(evidence_url=RULES, safe_non_security=True)
        decision = {'approved_for_preview': True, 'official_evidence_checked': True,
                    'lead_url': RULES, 'genre': 'skill-competition', 'record': row}
        # Human review overrides a search classification; search hints cannot publish.
        queue = review_queue([lead(genre='giveaway')])
        with tempfile.TemporaryDirectory() as out:
            site = preview(queue, decision, Path(out) / 'preview', NOW, root=self.fixture_root(out))
            for lang in ('ja', 'en'):
                target = site / lang / 'opportunities/synthetic-preview-contest/index.html'
                self.assertTrue(target.is_file())
                self.assertIn(RULES, target.read_text())
