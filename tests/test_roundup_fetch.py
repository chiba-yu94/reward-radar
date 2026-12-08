import socket
import unittest
from unittest.mock import patch

from radar.roundup_fetch import FetchBudget, FetchError, Page, PublicPages

HOST = 'https://maker.example.org'
ROBOTS = '/robots.txt'
ARTICLE = '/campaign/december'


class Response:
    def __init__(self, status, body=b'', media='text/html', location=None):
        self.status = status
        self.body = body
        self.headers = {'Content-Type': media, 'Location': location}

    def getheader(self, key, default=None):
        return self.headers.get(key) or default

    def read(self, size):
        return self.body[:size]


class FetchTests(unittest.TestCase):
    def setup_pages(self, responses, **kwargs):
        clients = self.enterContext(patch('radar.roundup_fetch.PinnedHTTPS'))
        calls = []
        def connect(host, **tls):
            client = unittest.mock.Mock()
            def request(method, path, *, headers):
                self.assertEqual(method, 'GET')
                self.assertEqual(set(headers), {'User-Agent', 'Accept-Encoding'})
                calls.append('https://' + host + path)
                client.getresponse.return_value = responses[calls[-1]]
            client.request.side_effect = request
            return client
        clients.side_effect = connect
        return PublicPages(**kwargs), calls

    def test_relative_redirects_and_origin_checks_precede_every_page(self):
        www = 'https://www.maker.example.org'
        rules = Response(200, b'User-agent: *\nDisallow: /member/*\n', 'text/plain')
        pages, calls = self.setup_pages({
            HOST + ROBOTS: rules, www + ROBOTS: rules,
            HOST + ARTICLE: Response(301, location=www + '/event/'),
            www + '/event/': Response(302, location='rules'),
            www + '/event/rules': Response(200, '公式の案内'.encode('cp932'), 'text/html; charset=shift_jis')
        })
        self.assertEqual(pages(HOST + ARTICLE + '#prize'), Page(www + '/event/rules', '公式の案内'))
        self.assertEqual(pages(www + '/event/rules'), pages(HOST + ARTICLE))
        self.assertEqual(calls, [HOST + ROBOTS, HOST + ARTICLE, www + ROBOTS, www + '/event/', www + '/event/rules'])

    def test_disallowed_redirects_and_robots_fail_before_followup(self):
        rules = Response(200, b'User-agent: *\nDisallow: /member/*\n', 'text/plain')
        for target, reason in [('/member/form','robots-disallowed'), ('/login','redirect-to-login-or-action'),
                               ('https://other.example.org/form','redirect-host-unverified'),
                               ('https://127.0.0.1/local','invalid-redirect'),
                               ('https://[broken','invalid-redirect'), (ARTICLE,'redirect-loop')]:
            with self.subTest(target=target):
                pages, calls = self.setup_pages({HOST + ROBOTS: rules, HOST + ARTICLE: Response(302, location=target)})
                with self.assertRaisesRegex(FetchError, reason):
                    pages(HOST + ARTICLE)
                self.assertEqual(calls, [HOST + ROBOTS, HOST + ARTICLE])

    def test_hosted_form_canonical_redirect_still_checks_destination_robots(self):
        short = 'https://forms.gle/abc'
        form = 'https://docs.google.com/forms/d/e/public/viewform'
        pages, calls = self.setup_pages({
            'https://forms.gle' + ROBOTS:Response(404),short:Response(302,location=form),
            'https://docs.google.com' + ROBOTS:Response(200,b'User-agent: *\nDisallow: /forms/','text/plain')})
        with self.assertRaisesRegex(FetchError, 'robots-disallowed'):
            pages(short)
        self.assertNotIn(form,calls)

    def test_public_url_get_only_and_dns_pinning(self):
        pages = PublicPages()
        for path in [HOST + '/oauth/authorize', HOST + '/form?access_token=omitted', HOST + '/form?action=submit',
                     HOST.replace('https://','https://alice@') + '/', 'https://localhost/private']:
            with self.subTest(path=path), self.assertRaises(FetchError):
                pages(path)
        self.assertEqual(pages.requests, 0)
        mixed = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', (ip,443)) for ip in ['8.8.8.8','192.168.0.1']]
        with patch('radar.net.socket.getaddrinfo', return_value=mixed), patch('radar.net.socket.socket') as sock:
            with self.assertRaisesRegex(FetchError, 'dns-rejected'):
                pages(HOST + ARTICLE)
            sock.assert_not_called()

    def test_request_and_clock_limits_also_apply_to_robots_and_redirects(self):
        pages, calls = self.setup_pages({HOST + ROBOTS:Response(404)}, max_requests=1)
        with self.assertRaisesRegex(FetchBudget, 'request-budget'):
            pages(HOST + ARTICLE)
        self.assertEqual(calls, [HOST + ROBOTS])
        pages, calls = self.setup_pages({}, time_limit=0)
        with self.assertRaisesRegex(FetchBudget, 'time-budget'):
            pages(HOST + ARTICLE)
        self.assertFalse(calls)

    def test_denied_unreadable_and_oversized_documents_do_not_supply_evidence(self):
        for status, media, reason in [(403, 'text/plain', 'robots-http-403'), (503, 'text/plain', 'robots-http-503'),
                                      (200, 'text/plain', 'robots-unverified'), (200,'text/html','unsupported-content-type')]:
            with self.subTest(reason=reason):
                pages, calls = self.setup_pages({HOST + ROBOTS: Response(status, b'unknown', media)})
                with self.assertRaisesRegex(FetchError, reason):
                    pages(HOST + ARTICLE)
                self.assertEqual(calls, [HOST + ROBOTS])
        for response, reason in [(Response(200, b'x' * 101), 'response-too-large'), (Response(404), 'http-404'),
                                 (Response(200, media='application/octet-stream'), 'unsupported-content-type')]:
            with self.subTest(reason=reason), patch('radar.roundup_fetch.PAGE_LIMIT',100):
                pages, _ = self.setup_pages({HOST + ROBOTS:Response(404),HOST + ARTICLE:response})
                with self.assertRaisesRegex(FetchError, reason):
                    pages(HOST + ARTICLE)

    def test_robots_specific_group_wildcards_and_query_paths(self):
        robots = b'User-agent: *\nDisallow: /\nUser-agent: RewardRadar\nDisallow: /*?private=*\nAllow: /campaign/\n'
        pages, calls = self.setup_pages({HOST + ROBOTS:Response(200,robots,'text/plain'),
                                        HOST + ARTICLE:Response(200,b'public')})
        self.assertEqual(pages(HOST + ARTICLE).text, 'public')
        with self.assertRaisesRegex(FetchError, 'robots-disallowed'):
            pages(HOST + '/entry?private=yes')
        self.assertEqual(calls, [HOST + ROBOTS,HOST + ARTICLE])
