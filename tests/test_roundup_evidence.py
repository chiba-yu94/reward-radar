from datetime import datetime, timezone
import unittest
from unittest.mock import patch

from radar.roundup_evidence import extract_entries, inspect_entry, is_campaign_page
from radar.roundup_fetch import FetchBudget, FetchError, Page

ARTICLE = 'https://news.example.org/weekly'
ANN = 'https://organizer.example.org/winter/'
RULES = 'https://organizer.example.org/winter/rules'
FORM = 'https://surveys.example.org/organizer/winter'
NOW = datetime(2026, 12, 6, 3, tzinfo=timezone.utc)
HOSTS = {'organizer.example.org'}


def html(body, title='冬のプレゼントキャンペーン'):
    return f'<html><head><title>{title}</title></head><body><main><h1>{title}</h1>{body}</main></body></html>'


class RoundupEvidence(unittest.TestCase):
    def test_article_links_need_a_campaign_section_and_a_visible_action(self):
        contents = f"""<article><h2>冬の抽選</h2><p>公式サイト：<a rel="nofollow" href="{ANN}">{ANN}</a></p>
        <a href="{FORM}">応募フォーム</a><a href="https://x.com/weekly">公式サイト</a>
        <a rel="sponsored" href="https://sponsor.example.org/a">応募する</a>
        <nav><a href="https://other.example.org/nav">応募する</a></nav>
        <h3>新春のプレゼント</h3><a href="https://january.example.org/jan">応募はこちら</a>
        <a href="https://other.example.org/">公式サイト</a>
        <aside><h3>広告</h3><a href="https://ad.example.org/promo">応募する</a></aside>
        <h3>関連記事</h3><a href="https://news.example.org/related">公式サイト</a>
        <script>応募無料 https://strange.example.org/sale</script></article>
        <footer><a href="https://ad.example.org/out">応募フォーム</a></footer>"""
        got = extract_entries(ARTICLE, contents)
        self.assertEqual([(r['title'], r['url']) for r in got],
                         [('冬の抽選', ANN), ('新春のプレゼント', 'https://january.example.org/jan')])
        self.assertEqual(got[0]['article_forms'], [FORM])
        self.assertFalse(is_campaign_page(html('会社案内', '公式ホームページ')))
        self.assertFalse(extract_entries(ANN, html('<h2>応募方法</h2><a href="' + FORM + '">応募フォーム</a>')))

    def evaluate(self, pages, entry=None):
        seen = []
        def fetch(url):
            seen.append(url)
            response = pages[url]
            if isinstance(response, Exception):
                raise response
            return response if isinstance(response, Page) else Page(url, response)
        result = inspect_entry(entry or {'url': ANN, 'title': '記事では無料・全国発送'}, fetch, NOW, HOSTS)
        return result, seen

    def test_supported_facts_and_unknown_residence_with_optional_external_form(self):
        announcement = html(f'<p>応募期間　2026年12月1日～2027年1月5日（火）15:00</p><p>賞品の発送先は日本国内に限ります。</p>'
                            f'<a href="{RULES}">応募規約</a><a href="/unrelated">会社概要</a>')
        rules = html(f'<p>参加費は無料。購入は不要です。</p><p>SNSアカウントが必須。会員登録は不要。</p>'
                     f'<p>店頭での引き換えが必要です。</p><a href="{FORM}">応募する</a>')
        result, seen = self.evaluate({ANN: announcement, RULES: rules, FORM: html('<p>必要事項を入力。</p>')})
        self.assertEqual(seen, [ANN, RULES, FORM])
        self.assertEqual(result['status'], 'needs-review')
        self.assertEqual((result['rules_url'], result['form_url']), (RULES, FORM))
        self.assertEqual(result['round_key'], '2026-12-01/2027-01-05')
        self.assertEqual(result['conditions']['deadline_local']['value'], '2027-01-05T15:00')
        for name, value in [('cost','free'), ('purchase','not-required'), ('sns','required'),
                            ('registration','not-required'), ('onsite_claim','required')]:
            self.assertEqual(result['conditions'][name], {'value': value, 'source_url': RULES})
        self.assertEqual(result['conditions']['shipping']['value'], 'JP')
        self.assertIn('residence', result['unconfirmed'])
        self.assertNotIn('residence', result['conditions'])

    def test_a_roundup_or_unrelated_form_cannot_supply_facts(self):
        result, seen = self.evaluate({}, {'url': FORM, 'title': '無料で全国から応募', 'article_forms': [FORM]})
        self.assertEqual((result['reason'], seen), ('unverified-form-relationship', []))
        self.assertFalse(result['conditions'])
        doc = html('<p>応募締切：2027年1月4日。</p>')
        result, seen = self.evaluate({ANN: doc}, {'url': ANN, 'title': '無料で全国から応募', 'article_forms': [FORM]})
        self.assertEqual((result['reason'], seen), ('unverified-form-relationship', [ANN]))
        self.assertIn('purchase', result['unconfirmed'])
        self.assertIn('residence', result['unconfirmed'])

    def test_cost_expiry_conflicts_failed_sources_and_unknowns_have_distinct_outcomes(self):
        body = '<p>応募締切：2026年12月24日</p>'
        cases = [
            ({ANN: html(body + '<p>対象商品を購入して応募します。</p>')}, 'purchase-required'),
            ({ANN: html(body + '<p>日本国内にお住まいの方は対象外です。</p>')}, 'japan-excluded'),
            ({ANN: html('<p>応募期限：2026年12月1日</p>')}, 'expired'),
            ({ANN: html('<p>応募締切：12月24日</p>')}, 'deadline-unconfirmed'),
            ({ANN: html(body + f'<a href="{RULES}">応募規約</a>'), RULES: html('<p>応募締切：2026年12月25日</p>')},
             'conflicting-official-conditions'),
            ({ANN: FetchError('http-403')}, 'announcement-unavailable: http-403'),
            ({ANN: html(body + f'<a href="{FORM}">応募する</a>'), FORM: FetchError('http-404')}, 'form-unavailable: http-404'),
            ({ANN: Page('https://another.example.org/promo', html(body))}, 'unverified-announcement-redirect'),
            ({ANN: html(body, 'キャンペーン一覧')}, 'not-an-individual-announcement'),
        ]
        for data, reason in cases:
            with self.subTest(reason=reason):
                result, _ = self.evaluate(data)
                self.assertEqual((result['status'], result['reason']), ('held', reason))
        result, _ = self.evaluate({ANN: html(body)})
        self.assertEqual(result['status'], 'needs-review')
        self.assertIn('cost', result['unconfirmed'])
        self.assertIn('sns', result['unconfirmed'])

    def test_no_form_submission_and_budget_exhaustion_resumes_outside_this_layer(self):
        doc = html(f'<p>応募締切：2026年12月25日</p><form method="POST" action="{FORM}"><input type="image" alt="応募する"></form>')
        result, seen = self.evaluate({ANN: doc})
        self.assertEqual((result['reason'], seen, result['form_url']), ('post-only-form', [ANN], FORM))
        with self.assertRaises(FetchBudget):
            self.evaluate({ANN: html(f'<a href="{FORM}">応募する</a>'), FORM: FetchBudget('request-budget')})

    def test_a_numbered_edition_is_preserved_even_with_an_official_deadline(self):
        page = html(f'<p>応募資格は応募規約を確認。</p><a href="{RULES}">応募規約</a>', '第３回 冬のプレゼント')
        result, _ = self.evaluate({ANN: page, RULES: '応募期限：2027年1月4日。'})
        self.assertEqual((result['edition'], result['round_key']), ('3', 'end:2027-01-04'))
        result, _ = self.evaluate({ANN: page, RULES: '応募期間は後日発表。'})
        self.assertEqual((result['edition'], result['round_key']), ('3', 'round:3'))

    def test_unknown_organizer_retains_attribution_for_independent_review(self):
        origin = 'https://new-organizer.example.org/autumn/prize'
        markup = html(f'<p>主催者：株式会社地域企画</p><p>応募締切：2026年12月25日</p><a href="{FORM}">応募フォーム</a>')
        schema = ('<script type="application/ld+json">{"@type":"Organization",'
                  '"name":"株式会社地域企画","url":"https://new-organizer.example.org/"}</script>')
        data = {'url': origin, 'title': '記事の説明'}
        result, seen = self.evaluate({origin: markup.replace('</head>', schema + '</head>')}, data)
        self.assertEqual(seen, [origin])
        self.assertEqual(result['reason'], 'organizer-needs-independent-review')
        self.assertEqual(result['organizer_evidence']['name'], '株式会社地域企画')
        self.assertEqual(result['organizer_evidence']['source_url'], origin)
        self.assertEqual(result['declared_urls']['form'], [FORM])
        self.assertFalse(result['organizer_verified'])
        self.assertFalse(result['conditions'])
        for unsupported in (markup, markup.replace('</head>', schema.replace('地域企画', '異なる会社') + '</head>'),
                            markup.replace('</head>', schema.replace('new-organizer', 'unrelated') + '</head>')):
            with self.subTest(unsupported=unsupported):
                result, seen = self.evaluate({origin: unsupported}, data)
                self.assertEqual((result['reason'], seen), ('unverified-organizer', [origin]))

    def test_optional_social_login_does_not_block_a_normal_entry_route(self):
        doc = html(f'<p>応募締切：2026年12月25日</p><p>LINEからの応募で当選確率2倍。</p>'
                   f'<a href="/line/auth">ご応募はこちら</a><a href="{FORM}">WEBで応募する</a>')
        result, seen = self.evaluate({ANN: doc, FORM: html('応募フォーム')})
        self.assertEqual((result['status'], seen), ('needs-review', [ANN, FORM]))
        self.assertEqual(result['conditions']['sns']['value'], 'optional')

    def test_malformed_html_parser_failure_holds_one_entry(self):
        # Older Python HTMLParser versions raise AssertionError for unknown marked sections.
        invalid = '<![bogus[external data]]>'
        with patch('html.parser.HTMLParser.feed', side_effect=AssertionError('unknown declaration')):
            with self.assertRaisesRegex(FetchError, 'invalid-html'):
                extract_entries(ARTICLE, invalid)
            result, _ = self.evaluate({ANN: invalid})
        self.assertEqual((result['status'], result['reason']), ('held', 'announcement-unavailable: invalid-html'))

    def test_in_page_terms_and_closing_times_are_not_invented(self):
        doc = html('<h2 id="rules">応募規約</h2><a href="#rules">応募規約はこちら</a>'
                   '<p>応募期間：2026年12月1日10時～31日まで</p>')
        result, seen = self.evaluate({ANN: doc})
        self.assertEqual(seen, [ANN])
        self.assertEqual(result['round_key'], '2026-12-01/2026-12-31')
        self.assertEqual(result['rules_url'], ANN + '#rules')
        self.assertIn('deadline_local', result['unconfirmed'])
