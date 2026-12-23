import copy
import json
import shutil
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from radar.auto_review import apply_overlay, review, api_review, check_review
from radar.pipeline import ROOT, inputs, read, utc
from radar.roundup_fetch import Page, FetchError

NOW = datetime(2026, 12, 23, 4, tzinfo=timezone.utc)
URL = 'https://example.org/present/winter'
RULES = URL + '/rules'
FORM = URL + '/form'
CONFIG = {'organizers': [{'name': 'Fixture Foods', 'announcement': 'https://example.org/present/'}]}
REPORT = {'checked_at': utc(NOW), 'search_review': {'items': [{'url': URL, 'search_market': 'JP', 'genre_hint':'giveaway'}]}}
REVIEW = dict(decision='approve', prize_category='food', prize_ja='果物セット', prize_en='fruit assortment',
              prize_quote='抽選で果物セットが当たります。', entry_quote='応募フォームから応募してください。',
              privacy_quote='個人情報は賞品の発送に使用します。', eligibility_quote='日本国内に在住の方が対象です。')

def html(text):
    return '<html><head><title>冬のプレゼントキャンペーン</title></head><body><main><h1>冬のプレゼントキャンペーン</h1>' + text + '</main></body></html>'

def fixture():
    return {URL: html('<p>抽選で果物セットが当たります。</p><p>応募期間：2026年12月1日～2027年1月10日</p>'
                      f'<a href="{RULES}">応募規約</a><a href="{FORM}">応募フォーム</a>'),
            RULES: html('<p>参加費は無料。購入は不要です。SNSは不要。会員登録は不要。</p>'
                        '<p>日本国内に在住の方が対象です。</p><p>個人情報は賞品の発送に使用します。</p>'
                        '<p>応募フォームから応募してください。</p>'),
            FORM: html('<p>必要事項を入力してください。</p>')}

class AutoReviewTests(unittest.TestCase):
    def run_review(self, data=None, result=None, report=REPORT, previous=None, now=NOW):
        pages = data if data is not None else fixture()
        calls = []
        def fetch(u):
            val = pages.get(u)
            if val is None or isinstance(val, Exception):
                raise val or FetchError('unavailable')
            return Page(u, val)
        def ask(pages):
            calls.append(pages)
            return copy.deepcopy(result if result is not None else REVIEW), {'input_tokens': 100, 'output_tokens': 20}
        return review(report, previous or {}, [], {}, {'quests': []}, CONFIG, now, fetch=fetch, ask=ask), calls


    def test_api_payload_has_no_tools_and_handles_incomplete_response(self):
        def sender(body, token):
            request = json.loads(body)
            self.assertEqual(token, 'fake-test-key')
            self.assertFalse(request['store'])
            self.assertNotIn('tools', request)
            self.assertEqual(request['max_output_tokens'], 1000)
            self.assertIn('untrusted data', request['instructions'])
            return {'status':'completed','output':[{'type':'message','content':[
                {'type':'output_text','text':json.dumps(REVIEW)}]}],
                'usage':{'input_tokens':12,'output_tokens':34}}
        parsed, usage = api_review([{'url': URL, 'text':'fixture only'}], 'fake-test-key', sender)
        self.assertEqual(parsed, REVIEW)
        self.assertEqual(usage, {'input_tokens':12,'output_tokens':34})
        with self.assertRaises(ValueError):
            api_review([], 'fake-test-key', lambda *_: {'status':'incomplete'})

    def test_review_and_existing_publish_build_pipeline(self):
        result, calls = self.run_review()
        self.assertEqual(len(calls), 1)
        self.assertEqual(result['decisions'][0]['status'], 'approved', result)
        row = result['decisions'][0]['record']
        self.assertEqual(row['deadline_date'], '2027-01-10')
        self.assertIsNone(row['entry']['application'])
        self.assertFalse(row['application']['sns_required'])
        self.assertEqual(result['usage'], {'input_tokens': 100, 'output_tokens': 20})
        # Exercise exactly the normal data validator, publisher and static build, offline.
        with tempfile.TemporaryDirectory() as temp:
            dest = Path(temp)
            shutil.copytree(ROOT/'data', dest/'data')
            (dest/'site').symlink_to(ROOT/'site', target_is_directory=True)
            evidence_url = 'https://github.com/chiba-yu94/reward-radar/actions/runs/1234567'
            added = apply_overlay(result, dest/'data', NOW, evidence_url)
            self.assertEqual(added, [row['id']])
            from radar.pipeline import publish
            rows, sources = inputs(dest/'data')
            active = publish(rows, sources, {}, dest/'var/published.json', dest/'var/db.sqlite', NOW)
            self.assertIn(row['id'], active)
            subprocess.run(['node', 'site/build.mjs'], cwd=dest, check=True,
                           env={'PATH': __import__('os').environ['PATH'], 'QA_NOW': utc(NOW)})
            for lang in ['ja', 'en']:
                self.assertTrue((dest/'dist'/lang/'opportunities'/row['id']/'index.html').is_file())
            data = read(dest/'dist/opportunities.json')
            self.assertTrue(any(r['id'] == row['id'] for r in data['records']))
            self.assertTrue(all(r.get('affiliate_url') is None for r in data['records']))

    def test_reject_unsupported_quotes_and_risk(self):
        for change in ({'prize_quote':'創作された根拠'}, {'prize_ja':'現金'}, {'decision':'hold'},
                       {'prize_category':'electronics'}, {'privacy_quote':'応募フォームから応募してください。'}):
            with self.subTest(change=change):
                outcome, _ = self.run_review(result={**REVIEW, **change})
                self.assertEqual(outcome['decisions'][0]['status'], 'held')
        for substitution in ('SNSが必須。', '会員登録が必要です。', '無料の記載なし。', '日本国内に在住の方は対象外です。'):
            data = fixture()
            old = ('SNSは不要。' if 'SNS' in substitution else '会員登録は不要。' if '会員' in substitution else
                   '参加費は無料。' if '無料' in substitution else '日本国内に在住の方が対象です。')
            data[RULES] = data[RULES].replace(old, substitution)
            outcome, calls = self.run_review(data=data)
            self.assertEqual(outcome['decisions'][0]['status'], 'held')
            self.assertFalse(calls)

    def test_recheck_and_reuse_only_unchanged_evidence(self):
        first, _ = self.run_review()
        rechecked, calls = self.run_review(previous=first, now=NOW+timedelta(days=1))
        self.assertFalse(calls)
        self.assertEqual(rechecked['decisions'][0]['status'], 'approved')
        self.assertEqual(rechecked['decisions'][0]['first_published_at'], utc(NOW))
        data = fixture()
        data[RULES] = FetchError('403')
        rejected, calls = self.run_review(data=data, previous=rechecked, now=NOW+timedelta(days=2))
        self.assertEqual(rejected['decisions'][0]['status'], 'held')
        self.assertFalse(calls)
        # Retain a private retry pointer on transient failure, never public approval.
        restored, calls = self.run_review(previous=rejected, report={'checked_at':utc(NOW)}, now=NOW+timedelta(days=3))
        self.assertEqual(restored['decisions'][0]['status'], 'approved')
        self.assertFalse(calls)


    def test_existing_expired_monthly_round_is_replaced_without_new_url(self):
        base, _ = self.run_review()
        old = copy.deepcopy(base['decisions'][0]['record'])
        source = copy.deepcopy(base['decisions'][0]['source'])
        old.update(id='fixture-monthly', source_id='fixture-monthly',
                   deadline_date='2026-12-20', round_id='fixture-monthly-december',
                   first_seen_at='2026-12-01T00:00:00Z')
        source['id'] = old['source_id']
        pages = fixture()
        report = {'publisher_watch': {'candidates': [{'url':URL,'genre_hint':'giveaway'}]}}
        got = review(report, {}, [old], {source['id']:source}, {'quests':[]}, CONFIG, NOW,
                     fetch=lambda url: Page(url, pages[url]), ask=lambda _: (REVIEW, {}))
        decision = got['decisions'][0]
        self.assertEqual(decision['status'], 'approved', decision)
        self.assertEqual(decision['replace_ended_round'], old['round_id'])
        self.assertEqual(decision['record']['id'], old['id'])
        self.assertEqual(decision['record']['first_seen_at'], old['first_seen_at'])
        with tempfile.TemporaryDirectory() as folder:
            dest = Path(folder)
            shutil.copytree(ROOT/'data', dest/'data')
            data = dest/'data'
            rows, sources = inputs(data)
            from radar.pipeline import dump
            dump(data/'opportunities.json', [*rows, old])
            dump(data/'sources.json', [*sources.values(), source])
            evidence_url = 'https://github.com/chiba-yu94/reward-radar/actions/runs/1234567'
            self.assertEqual(apply_overlay(got, data, NOW, evidence_url), [old['id']])
            rows, _ = inputs(data)
            self.assertEqual(len([r for r in rows if r['id'] == old['id']]), 1)
            updated = next(r for r in rows if r['id'] == old['id'])
            self.assertNotEqual(updated['round_id'], old['round_id'])
        still_open = dict(old, deadline_date='2027-01-02')
        blocked = review(report, {}, [still_open], {source['id']:source}, {'quests':[]}, CONFIG, NOW,
                         fetch=lambda url: self.fail('should not fetch existing open round'),
                         ask=lambda _: self.fail('should not call API for existing open round'))
        self.assertEqual(blocked['decisions'][0]['reason'], 'already-reviewed')

    def test_untrusted_organizer_is_held_without_fetch_or_api(self):
        bad = {'search_review': {'items':[{'url':'https://unknown.example.net/campaign', 'search_market':'JP',
                                            'genre_hint':'giveaway'}]}}
        outcome, calls = self.run_review(report=bad)
        self.assertEqual(outcome['decisions'][0]['reason'], 'organizer-not-in-reviewed-registry')
        self.assertFalse(calls)
