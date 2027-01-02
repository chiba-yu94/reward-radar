import copy
import json
import shutil
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from radar.auto_review import apply_overlay, review, api_review, check_review, EDITORIAL_MODEL, EditorialHTTPError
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
              privacy_quote='個人情報は賞品の発送に使用します。', eligibility_quote='日本国内に在住の方が対象です。',
              free_quote='参加費は無料。購入は不要です。', free_basis='explicit')

def html(text):
    return '<html><head><title>冬のプレゼントキャンペーン</title></head><body><main><h1>冬のプレゼントキャンペーン</h1>' + text + '</main></body></html>'

def fixture():
    return {URL: html('<p>抽選で果物セットが当たります。</p><p>応募期間：2026年12月1日～2027年1月10日</p>'
                      f'<a href="{RULES}">応募規約</a><a href="{FORM}">応募フォーム</a>'),
            RULES: html('<p>参加費は無料。購入は不要です。SNSは不要。会員登録は不要。</p>'
                        '<p>日本国内に在住の方が対象です。</p><p>個人情報は賞品の発送に使用します。</p>'
                        '<p>応募フォームから応募してください。</p>'),
            FORM: html('<form><input type="email"><p>必要事項を入力してください。</p></form>')}

class AutoReviewTests(unittest.TestCase):
    def run_review(self, data=None, result=None, report=REPORT, previous=None, now=NOW, preview_diagnostics=False, config=CONFIG):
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
        return review(report, previous or {}, [], {}, {'quests': []}, config, now, fetch=fetch, ask=ask, preview_diagnostics=preview_diagnostics), calls


    def test_unconfirmed_organizer_can_use_reviewed_campaign_platform(self):
        platform = {'name': 'Fixture campaign platform', 'origin': 'https://example.org',
                    'market': 'JP', 'campaign_path_pattern': '/present/winter',
                    'identity_evidence': 'https://example.net/operator',
                    'reviewed_on': '2026-12-23'}
        config = {'organizers': [], 'campaign_platforms': [platform]}
        result, calls = self.run_review(config=config)
        self.assertEqual(len(calls), 1)
        item = result['decisions'][0]
        self.assertEqual(item['status'], 'approved', item)
        self.assertFalse(item['source']['organizer_verified'])
        self.assertTrue(item['source']['campaign_verified'])
        self.assertIn('主催者未確認', item['record']['eligibility_ja'])
        self.assertIn('Organizer unverified', item['record']['eligibility_en'])
        self.assertEqual(item['source']['campaign_verification_basis']['identity_evidence'],
                         platform['identity_evidence'])
        with tempfile.TemporaryDirectory() as temp:
            dest = Path(temp)
            shutil.copytree(ROOT/'data', dest/'data')
            (dest/'data'/'roundup-sources.json').write_text(json.dumps(config))
            (dest/'site').symlink_to(ROOT/'site', target_is_directory=True)
            evidence_url = 'https://github.com/chiba-yu94/reward-radar/actions/runs/1234567'
            row = item['record']
            self.assertEqual(apply_overlay(result, dest/'data', NOW, evidence_url), [row['id']])
            from radar.pipeline import publish
            rows, sources = inputs(dest/'data')
            publish(rows, sources, {}, dest/'var/published.json', dest/'var/db.sqlite', NOW)
            record = next(r for r in read(dest/'var/published.json')['records'] if r['id'] == row['id'])
            self.assertFalse(record['organizer_verified'])
            self.assertTrue(record['campaign_verified'])
            subprocess.run(['node', 'site/build.mjs'], cwd=dest, check=True,
                           env={'PATH': __import__('os').environ['PATH'], 'QA_NOW': utc(NOW)})
            for lang, notice in [('ja', '主催者未確認'), ('en', 'Organizer unverified')]:
                detail = (dest/'dist'/lang/'opportunities'/row['id']/'index.html').read_text()
                self.assertIn(notice, detail)
                self.assertLess(detail.index('data-organizer-unverified'), detail.index(f'href="{URL}"'))
                for section in ('sweepstakes', 'jp'):
                    listing = (dest/'dist'/lang/section/'index.html').read_text()
                    card = next(c for c in listing.split('<article ') if row['id'] in c.split('</article>')[0] and 'data-organizer-unverified' in c.split('</article>')[0])
                    self.assertIn(notice, card.split('</article>')[0])
            public = next(r for r in read(dest/'dist/opportunities.json')['records'] if r['id'] == row['id'])
            self.assertFalse(public['organizer_verified'])
            self.assertTrue(public['campaign_verified'])
            self.assertEqual(public['campaign_verification_basis'], item['source']['campaign_verification_basis'])
            item['source']['campaign_verification_basis']['identity_evidence'] = 'https://example.net/forged'
            with self.assertRaisesRegex(ValueError, 'platform evidence mismatch'):
                apply_overlay(result, dest/'data', NOW, evidence_url)
            self.assertEqual(public['email_only_entry']['status'], 'unconfirmed')

    def test_platform_policy_does_not_approve_unreviewed_routes_or_cross_origin_form(self):
        platform = {'name': 'Fixture platform', 'origin': 'https://example.org',
                    'market': 'JP', 'campaign_path_pattern': '/present/another',
                    'identity_evidence': 'https://example.net/operator', 'reviewed_on': '2026-12-23'}
        config = {'organizers': [], 'campaign_platforms': [platform]}
        result, calls = self.run_review(config=config)
        self.assertEqual(result['decisions'][0]['status'], 'held')
        self.assertFalse(calls)
        platform['campaign_path_pattern'] = '/present/winter'
        data = fixture()
        external = 'https://unknown.example.net/apply-form'
        data[URL] = data[URL].replace(FORM, external)
        data[external] = data[FORM]
        result, calls = self.run_review(config=config, data=data)
        self.assertEqual(result['decisions'][0]['status'], 'held')
        self.assertFalse(calls)

    def test_platform_requires_individual_path_and_verified_form(self):
        from radar.auto_review import reviewed_campaign_platform
        config = read(ROOT/'data'/'roundup-sources.json')
        canonical = 'https://www.cosme.net/brands/107958/tieup/107958202612-01/page.html'
        self.assertEqual(reviewed_campaign_platform(canonical, config)['name'], '@cosme')
        for url in ('https://www.cosme.net/tieup/00000202612-01/page/page.html',
                    'https://www.cosme.net/beautist/article/2714151', 'https://c.w1.to/apply',
                    canonical.replace('www.', ''), canonical + '?redirect=other',
                    canonical.replace('tieup', 'blog'), 'https://www.cosme.net/'):
            self.assertIsNone(reviewed_campaign_platform(url, config))

    def test_platform_safety_and_duplicate_gates(self):
        config = {**CONFIG, 'campaign_platforms': [dict(name='Platform', market='JP',
            origin='https://example.org', campaign_path_pattern='/present/(winter|other)',
            identity_evidence='https://example.net/operator', reviewed_on='2026-12-23')]}
        for label in ('有料プレミアム会員限定', 'プレミアム会員（有料）限定', 'プレミアム限定',
                      'プレミアム メンバーのみ', 'プレミアム会員への登録が必要'):
            data = fixture()
            data[RULES] = data[RULES].replace('会員登録は不要。', label + '。初月無料体験あり。')
            outcome, calls = self.run_review(data=data, config=config)
            self.assertEqual(outcome['decisions'][0]['reason'], 'paid-or-purchase-required', label)
            self.assertFalse(calls)
        for change in ('有料会員が必要です。', 'クレジットカードの登録が必要です。',
                       '<form action="https://unrelated.example.org/form"><input type="email"></form>'):
            data = fixture()
            data[FORM] = data[FORM].replace("</main>", change + "</main>")
            outcome, calls = self.run_review(data=data, config=config)
            self.assertEqual(outcome['decisions'][0]['status'], 'held', change)
            self.assertFalse(calls)
        for kwargs in (dict(now=NOW + timedelta(days=30)), dict(result={**REVIEW,'free_quote':'無料と偽造された根拠'}),
                       dict(result={**REVIEW,'prize_category':'electronics'})):
            outcome, _ = self.run_review(config=config, **kwargs)
            self.assertEqual(outcome['decisions'][0]['status'], 'held')
        report = copy.deepcopy(REPORT)
        items = report['search_review']['items']
        other = URL.replace('winter','other')
        items.append({**items[0], 'url':other})
        data = fixture()
        data[other] = data[URL]
        outcome, calls = self.run_review(data=data, config=config, report=report)
        self.assertEqual(len(calls), 1)
        self.assertFalse(outcome['decisions'][0]['source']['organizer_verified'])
        self.assertEqual(outcome['decisions'][1]['reason'], 'duplicate-official-url')

    def test_prize_and_draw_evidence_can_be_nearby_not_fabricated(self):
        result = {**REVIEW, 'prize_quote': '賞品は果物セットです。'}
        rest = ' '.join([REVIEW[k] for k in ('entry_quote','privacy_quote','eligibility_quote','free_quote')])
        text = result['prize_quote'] + ' 参加者の中から抽選で5名様にプレゼント。 ' + rest
        self.assertIsNone(check_review(result, [{'url': URL, 'text': text}]))
        for gap in ('別のキャンペーン', 'あ' * 281, '第627回'):
            unrelated = text.replace('参加者', gap + '参加者')
            self.assertEqual(check_review(result, [{'url': URL, 'text': unrelated}]),
                             'prize-draw-evidence-unconfirmed')
        self.assertEqual(check_review(result, [{'url': URL, 'text': result['prize_quote'] + ' ' + rest},
                                               {'url': FORM, 'text': '抽選で5名様。'}]),
                         'prize-draw-evidence-unconfirmed')
        self.assertEqual(check_review({**result, 'prize_ja': '別の賞品'}, [{'url': URL, 'text': text}]),
                         'prize-summary-quote-mismatch')

    def test_explicit_quiz_notification_delivery_and_opt_out(self):
        notice = '登録したメールアドレス宛に当選通知を送信します。'
        clauses = [notice, '賞品の発送先をご返信ください。返送を確認後に発送します。',
                   'メールマガジンをお届けします。メールマガジンを希望されない方は、応募時にチェックを外してください。',
                   'クイズの正しい解答を記入後、応募フォームにメールアドレス、お住まいの地域を入力し、送信ボタンと登録ボタンを押して応募完了。']
        answer = {**REVIEW, 'privacy_quote': notice}
        for missing in [None, *clauses]:
            pages = fixture()
            pages[RULES] = pages[RULES].replace(REVIEW['privacy_quote'], '')
            text = ' '.join(c for c in clauses if c != missing)
            pages[URL] = pages[URL].replace('</main>', '<p>' + text + '</p></main>')
            result, _ = self.run_review(data=pages, result=answer)
            item = result['decisions'][0]
            if missing:
                self.assertEqual(item['status'], 'held')
            else:
                self.assertEqual(item['status'], 'approved', item)
                self.assertIn('quiz', item['record']['application']['operations'])
                self.assertEqual(item['record']['regional_terms']['newsletter'], 'optional')
                self.assertIn('shipping address', item['record']['entry']['steps']['en'])

    def test_manual_release_pins_the_audited_approvals(self):
        from radar.auto_review import approval_digest, check_release
        result, _ = self.run_review()
        digest = approval_digest(result)
        check_release(result, digest)
        item = result['decisions'][0]
        refreshed = copy.deepcopy(result)
        refreshed['decisions'][0]['evidence_sha256'] = '0'*64
        refreshed['decisions'][0]['record']['last_checked_at'] = utc(NOW + timedelta(hours=1))
        check_release(refreshed, digest)
        for change in (dict(status='held'), dict(identity_urls=[URL, RULES]),
                       dict(record={**item['record'], 'deadline_date':'2027-01-11'}),
                       dict(record={**item['record'], 'title_ja':'別賞品'}),
                       dict(source={**item['source'], 'organizer_verified':False})):
            altered = copy.deepcopy(result)
            altered['decisions'][0].update(change)
            with self.assertRaisesRegex(ValueError, 'audited preview'):
                check_release(altered, digest)
        with self.assertRaisesRegex(ValueError, 'API review errors'):
            check_release({**result, 'api_status':'partial', 'api_errors':[{'http_status':500}]}, None)

    def test_api_payload_has_no_tools_and_handles_incomplete_response(self):
        def sender(body, token):
            request = json.loads(body)
            self.assertEqual(token, 'fake-test-key')
            self.assertFalse(request['store'])
            self.assertEqual(request['tools'], [])
            self.assertEqual(request['model'], EDITORIAL_MODEL)
            self.assertEqual(request['reasoning'], {'effort':'low'})
            self.assertEqual(request['max_output_tokens'], 1600)
            self.assertEqual(request['text']['format']['type'], 'json_schema')
            self.assertTrue(request['text']['format']['strict'])
            self.assertEqual(set(request['text']['format']['schema']['required']), set(REVIEW))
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
        data = fixture()
        data[RULES] = data[RULES].replace('購入は不要です。', '対象商品を購入して応募します。')
        outcome, calls = self.run_review(data=data)
        self.assertEqual(outcome['decisions'][0]['status'], 'held')
        self.assertFalse(calls)
        data = fixture()
        data[RULES] = data[RULES].replace('日本国内に在住の方が対象です。','日本国内に在住の方は対象外です。')
        outcome, calls = self.run_review(data=data)
        self.assertEqual(outcome['decisions'][0]['status'], 'held')
        self.assertFalse(calls)

    def test_uncertain_residence_and_required_registration_are_not_blanket_holds(self):
        data = fixture()
        data[RULES] = data[RULES].replace('日本国内に在住の方が対象です。','応募規約をご確認ください。').replace('会員登録は不要。','会員登録が必要です。')
        result, calls = self.run_review(data=data, result={**REVIEW,'eligibility_quote':''})
        self.assertEqual(result['decisions'][0]['status'], 'approved', result)
        self.assertTrue(calls)
        row = result['decisions'][0]['record']
        self.assertIsNone(row['eligible_countries'])
        self.assertFalse(row['eligibility_verified'])
        self.assertEqual(row['entry']['registration'], 'organizer')
        self.assertEqual(row['domestic_audience_ja']['organizer_country'], 'JP')
        self.assertIsNone(row['application']['free_registration'])

    def test_complete_free_entry_procedure_and_unconfirmed_sns(self):
        data = fixture()
        data[RULES] = data[RULES].replace('参加費は無料。購入は不要です。SNSは不要。', '')
        result, _ = self.run_review(data=data, result={**REVIEW,'free_quote':'応募フォームから応募してください。','free_basis':'complete-steps'})
        self.assertEqual(result['decisions'][0]['status'], 'approved', result)
        self.assertIsNone(result['decisions'][0]['record']['application']['sns_required'])

    def test_all_candidates_are_processed_without_six_item_cap(self):
        candidates, pages = [], {}
        for i in range(9):
            url = URL + str(i)
            rule = url + '/rules'
            form = url + '/form'
            pages[url] = fixture()[URL].replace(RULES,rule).replace(FORM,form)
            pages[rule], pages[form] = fixture()[RULES], fixture()[FORM]
            candidates.append({'url':url,'market':'JP','lane':'giveaway'})
        candidates.append({'url':'https://example.net/skill','market':'GLOBAL','lane':'skill-competition'})
        result, calls = self.run_review(data=pages, report={'candidates':candidates})
        self.assertEqual(len(calls), 9)
        self.assertEqual(sum(x['status']=='approved' for x in result['decisions']),9)
        self.assertEqual(len(result['triage']),10)
        self.assertEqual(result['triage'][-1]['status'],'routed')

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

    def test_api_contract_error_blocks_publication_and_preserves_hold_reason(self):
        pages = fixture()
        pages[URL] = pages[URL].replace('2027年1月10日','1月10日').replace('2026年12月1日～','')
        called = []
        def bad_api(_):
            called.append(True)
            raise EditorialHTTPError(400, {"code":"unsupported_parameter","param":"text.format","message":"do not log me"})
        result = review(REPORT, {}, [], {}, {'quests':[]}, CONFIG, NOW,
                        fetch=lambda url:Page(url,pages[url]), ask=bad_api, preview_diagnostics=True)
        self.assertEqual(len(called),1)
        self.assertEqual(result['api_status'],'blocked')
        self.assertEqual(result['api_errors'],[{'http_status':400,'code':'unsupported_parameter','param':'text.format'}])
        self.assertEqual(result['decisions'][0]['status'],'held')
        self.assertEqual(result['decisions'][0]['reason'],result['decisions'][0]['gate_reason'])
        self.assertNotIn('do not log me',json.dumps(result))
        with self.assertRaisesRegex(ValueError,'Fresh auto-review artifact required'):
            apply_overlay(result, Path('/missing'), NOW, 'https://github.com/chiba-yu94/reward-radar/actions/runs/1234567')

    def test_preview_diagnostics_do_not_override_hold(self):
        pages = fixture()
        pages[URL] = pages[URL].replace('2027年1月10日','1月10日').replace('2026年12月1日～','')
        result, calls = self.run_review(data=pages, preview_diagnostics=True)
        self.assertEqual(result['decisions'][0]['status'], 'held')
        self.assertEqual(len(calls),1)
        self.assertIn('preview_advisory',result['decisions'][0])
        self.assertNotIn('record',result['decisions'][0])

    def test_untrusted_organizer_is_held_without_fetch_or_api(self):
        bad = {'search_review': {'items':[{'url':'https://unknown.example.net/campaign', 'search_market':'JP',
                                            'genre_hint':'giveaway'}]}}
        outcome, calls = self.run_review(report=bad)
        self.assertEqual(outcome['decisions'][0]['reason'], 'organizer-not-in-reviewed-registry')
        self.assertFalse(calls)

    def test_changed_entry_form_invalidates_cached_approval(self):
        first, calls = self.run_review()
        self.assertEqual(first['decisions'][0]['status'], 'approved', first)
        self.assertEqual(len(calls), 1)
        self.assertTrue(any(page['url'] == FORM and '必要事項を入力してください。' in page['text'] for page in calls[0]))
        digest = first['decisions'][0]['evidence_sha256']

        unchanged, calls = self.run_review(previous=first, now=NOW+timedelta(days=1))
        self.assertFalse(calls)
        self.assertEqual(unchanged['decisions'][0]['status'], 'approved')
        self.assertEqual(unchanged['decisions'][0]['evidence_sha256'], digest)

        noted = fixture()
        noted[FORM] = html('<p>必要事項を入力してください。</p><p>氏名と住所を記入してください。</p>')
        refreshed, calls = self.run_review(data=noted, previous=unchanged, now=NOW+timedelta(days=2))
        self.assertEqual(len(calls), 1)
        self.assertTrue(any(page['url'] == FORM and '氏名と住所を記入してください。' in page['text'] for page in calls[0]))
        self.assertEqual(refreshed['decisions'][0]['status'], 'approved', refreshed)
        self.assertNotEqual(refreshed['decisions'][0]['evidence_sha256'], digest)

        paid = fixture()
        paid[FORM] = html('<p>必要事項を入力してください。</p><p>応募に500円のお支払いが必要です。</p>')
        held, calls = self.run_review(data=paid, previous=refreshed, now=NOW+timedelta(days=3))
        decision = held['decisions'][0]
        self.assertEqual(decision['status'], 'held', decision)
        self.assertEqual(decision['reason'], 'paid-or-purchase-required')
        self.assertFalse(calls)
        self.assertNotEqual(decision['status'], 'approved')

        fresh_paid, calls = self.run_review(data=paid)
        self.assertEqual(fresh_paid['decisions'][0]['status'], 'held')
        self.assertEqual(fresh_paid['decisions'][0]['reason'], 'paid-or-purchase-required')
        self.assertFalse(calls)

        for sentence in ('応募にお支払いは必要ありません。', '応募にお支払いの必要はございません。'):
            with self.subTest(sentence=sentence):
                free_form = fixture()
                free_form[FORM] = html('<p>必要事項を入力してください。</p><p>' + sentence + '</p>')
                approved, calls = self.run_review(data=free_form)
                self.assertEqual(approved['decisions'][0]['status'], 'approved', approved)
                self.assertTrue(calls)

    def test_regional_residence_passes_listing_conditions_and_build(self):
        data = fixture()
        data[RULES] = data[RULES].replace('日本国内に在住の方が対象です。', '東京都内にお住まいの方が対象です。')
        review_result = {**REVIEW, 'eligibility_quote': '東京都内にお住まいの方が対象です。'}
        result, calls = self.run_review(data=data, result=review_result)
        self.assertEqual(len(calls), 1)
        decision = result['decisions'][0]
        self.assertEqual(decision['status'], 'approved', decision)
        row = decision['record']
        self.assertEqual(row['eligible_countries'], ['JP'])
        self.assertTrue(row['eligibility_verified'])
        self.assertNotIn('domestic_audience_ja', row)
        self.assertEqual(row['regional_terms']['regions']['JP']['note']['ja'], '東京都内にお住まいの方')
        checked = subprocess.run(
            ['node', '--input-type=module', '-e',
             'import {listingConditions} from "./site/conditions.mjs";'
             'const row = JSON.parse(process.argv[1]);'
             'const conditions = listingConditions(row);'
             'if (conditions.residence.status !== "verified" || !conditions.residence.countries.includes("JP")) {'
             '  throw new Error("regional listing lost verified Japan residence");'
             '}'
             'if (conditions.residence.regions.JP?.note?.ja !== "東京都内にお住まいの方") {'
             '  throw new Error("regional note missing");'
             '}',
             json.dumps(row, ensure_ascii=False)],
            cwd=ROOT, check=True, capture_output=True, text=True)
        self.assertEqual(checked.returncode, 0, checked.stderr)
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
            published = read(dest/'dist/opportunities.json')
            listed = next(item for item in published['records'] if item['id'] == row['id'])
            self.assertEqual(listed['eligible_countries'], ['JP'])
            self.assertEqual(listed['eligibility_conditions']['residence']['status'], 'verified')
            self.assertEqual(listed['eligibility_conditions']['residence']['regions']['JP']['note']['ja'],
                             '東京都内にお住まいの方')

    def test_monthly_separate_entry_requires_current_reviewed_pair(self):
        from radar.pipeline import dump, validate
        base, _ = self.run_review()
        old = base['decisions'][0]['record']
        source = base['decisions'][0]['source']
        old.update(id='monthly-pair', source_id='monthly-pair', official_url=FORM,
                   deadline_date='2026-11-30', round_id='monthly-pair-nov',
                   first_seen_at='2026-11-01T01:00:00Z')
        source.update(id=old['id'], approved_destination=FORM)
        publisher = dict(mode='monthly', provider=old['provider'], endpoint=URL,
                         reviewed_on='2026-11-01', terms_url=RULES)
        config = {**CONFIG, 'reviewed_publishers': [publisher]}
        report = {'publisher_watch': {'candidates': [{'url': URL, 'genre_hint':'giveaway'}]}}
        pages = fixture()
        def run():
            return review(report, {}, [old], {source['id']:source}, {'quests':[]}, config, NOW,
                          fetch=lambda u: Page(u, pages[u]), ask=lambda _: self.fail('paid request'))
        held = run()['decisions'][0]
        self.assertEqual(held['reason'], 'monthly-editorial-review-required', held)
        publisher['reviewed_extraction'] = dict(evidence_sha256=held['pending_evidence_sha256'], review=REVIEW)
        got = run()
        item = got['decisions'][0]
        self.assertEqual(item['status'], 'approved', item)
        self.assertEqual(got['api_calls'], 0)
        self.assertEqual(item['record']['official_url'], FORM)
        self.assertEqual(item['record']['source_url'], URL)
        self.assertEqual(item['record']['first_seen_at'], old['first_seen_at'])
        validate(item['record'], item['source'], NOW)
        with tempfile.TemporaryDirectory() as tmp:
            data = Path(tmp)/'data'
            shutil.copytree(ROOT/'data', data)
            rows, sources = inputs(data)
            dump(data/'opportunities.json', [*rows, old])
            dump(data/'sources.json', [*sources.values(), source])
            dump(data/'publisher-watch.json', [publisher])
            link = 'https://github.com/chiba-yu94/reward-radar/actions/runs/123'
            bad = copy.deepcopy(got)
            bad['decisions'][0]['identity_urls'].remove(FORM)
            with self.assertRaises(ValueError):
                apply_overlay(bad, data, NOW, link)
            self.assertEqual(apply_overlay(got, data, NOW, link), [old['id']])
            with self.assertRaises(ValueError):
                apply_overlay(got, data, NOW, link)
        pages[FORM] = pages[FORM].replace('必要事項','氏名')
        self.assertEqual(run()['decisions'][0]['status'], 'held')
        pages[URL] = pages[URL].replace('2026年','').replace('2027年','')
        self.assertEqual(run()['decisions'][0]['reason'], 'deadline-unconfirmed')
        publisher['mode'] = 'review-needed'
        self.assertEqual(run()['decisions'][0]['reason'], 'already-reviewed')

    def test_denied_requests_are_scoped_and_counted_per_run(self):
        cfg = {'organizers': [], 'campaign_platforms': [dict(name='Platform', market='JP',
            origin='https://example.org', campaign_path_pattern=r'/ad/[0-9]+',
            reviewed_on='2026-12-01', identity_evidence='https://example.org/about')]}
        for error, size, expected in [('http-403',49,3), ('robots-unverified',8,1)]:
            report = {'candidates': [dict(url=f'https://example.org/ad/{i}', market='JP',
                                          lane='giveaway') for i in range(size)]}
            for _ in range(2):
                calls = []
                def fetch(u):
                    calls.append(u)
                    raise FetchError(error)
                got = review(report, {}, [], {}, {'quests':[]}, cfg, NOW,
                             fetch=fetch, ask=lambda _:self.fail('unexpected API'))
                self.assertEqual(len(calls), expected)
                self.assertEqual(got['deferred'], size-expected)
                self.assertEqual(got['attempted'], size)
                self.assertTrue(all(d['status']=='held' for d in got['decisions']))
