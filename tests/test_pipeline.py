import copy
import json
import socket
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

from radar.net import GITHUB_STUDENT_ENDPOINT, fetch_json, https_url, PinnedHTTPS, public_ip
from radar.pipeline import collect, inputs, publish, stamp, utc, validate


class TestPipeline(unittest.TestCase):
    def setUp(self):
        self.rows, self.sources = inputs(Path(__file__).parent / "fixtures/reviewed")
        self.now = stamp("2026-11-08T12:00:00Z")
        self.record = self.rows[0]
        self.source = self.sources[self.record["source_id"]]
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.output = Path(temp.name) / "public.json"
        self.database = Path(temp.name) / "operations.sqlite"

    def run_publish(self, report=None):
        return publish(self.rows, self.sources, report or {}, self.output, self.database, self.now)

    def test_publish_and_retain_expired(self):
        active = self.run_publish()
        self.assertIn("prolific", active)
        for excluded in ("rakuten-app-draw", "rakuten-rebates", "docomo-daily-draw", "github-student"):
            self.assertNotIn(excluded, active)
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM opportunities").fetchone()[0], len(self.rows))
        public = json.loads(self.output.read_text())["records"]
        self.assertTrue(all("source_id" not in item and "affiliate_review" not in item for item in public))
        self.assertTrue(all(item["affiliate_url"] is None for item in public if item["id"] != "freecash"))
        self.assertEqual(next(item for item in public if item["id"] == "macromill")["reward_amount"], None)

    def test_early_closure_and_edition_identity_are_public(self):
        row = next(r for r in self.rows if r["id"] == "prolific")
        row.update(round_id="winter-2026", round_added_at=utc(self.now), terms_revision=2)
        self.run_publish()
        active = next(r for r in json.loads(self.output.read_text())["records"] if r["id"] == row["id"])
        self.assertEqual((active["round_id"], active["terms_revision"]), ("winter-2026", 2))
        row.update(availability="ended", ended_source_url=row["source_url"], ended_checked_at=utc(self.now))
        self.run_publish()
        catalog = json.loads(self.output.read_text())
        self.assertIn({"id": "prolific", "round_id": "winter-2026"}, catalog["ended_rounds"])
        self.assertFalse(any(r["id"] == "prolific" for r in catalog["records"]))
        row["verification_status"] = "review"
        self.run_publish()
        self.assertFalse(any(r["id"] == "prolific" for r in json.loads(self.output.read_text())["ended_rounds"]))

    def test_reviewed_giveaway_summary_is_optional_and_preserves_qualified_counts(self):
        row = next(r for r in self.rows if r["id"] == "calbee-jagabee-2026")
        guide = {"prize": "うすしお味365袋相当", "winners": "全3回で計100名", "steps": ["公式Xで対象投稿を確認します。"]}
        row["giveaway_ja"] = guide
        self.run_publish()
        public = {r["id"]: r for r in json.loads(self.output.read_text())["records"]}
        self.assertEqual(public[row["id"]]["giveaway_ja"], guide)
        self.assertNotIn("giveaway_ja", public["prolific"])
        with self.assertRaises(ValueError):
            validate({**row, "giveaway_ja": {**guide, "steps": "手順"}}, self.sources[row["source_id"]], self.now)

    def test_domestic_audience_keeps_residence_unconfirmed_and_requires_official_evidence(self):
        row = next(r for r in self.rows if r["id"] == "obu-city-quiz-november-2026")
        source = self.sources[row["source_id"]]
        review = {"organizer_country": "JP", "basis": "国内の主催者が公式サイトで日本語で案内しています。",
                  "page_url": row["source_url"], "checked_at": utc(self.now)}
        form = "https://forms.example.org/giveaway"
        source.setdefault("supporting_urls", []).append(form)
        row["domestic_audience_ja"] = review
        self.run_publish()
        records = {r["id"]: r for r in json.loads(self.output.read_text())["records"]}
        self.assertEqual(records[row["id"]]["domestic_audience_ja"], review)
        self.assertIsNone(records[row["id"]]["eligible_countries"])
        self.assertFalse(records[row["id"]]["eligibility_verified"])
        self.assertNotIn("domestic_audience_ja", records["prolific"])
        # A later explicit exclusion can supersede the audience review while the
        # full set of eligible countries remains unknown.
        row.update(excluded_countries=["JP"], geography_source_url=row["source_url"])
        self.run_publish()
        excluded = next(r for r in json.loads(self.output.read_text())["records"] if r["id"] == row["id"])
        self.assertEqual(excluded["excluded_countries"], ["JP"])
        self.assertEqual(excluded["geography_source_url"], row["source_url"])
        self.assertIsNone(excluded["eligible_countries"])
        row.pop("excluded_countries")
        row.pop("geography_source_url")
        validate({**row, "domestic_audience_ja": {**review, "form_url": form}}, source, self.now)
        legacy = {key: value for key, value in review.items() if key != "organizer_country"}
        validate({**row, "domestic_audience_ja": {**legacy, "form_url": form}}, source, self.now)
        for changes in [
            {"domestic_audience_ja": legacy},
            {"domestic_audience_ja": {**review, "organizer_country": "GB"}},
            {"domestic_audience_ja": {**review, "basis": ""}},
            {"domestic_audience_ja": {**review, "form_url": "http://forms.example.org/"}},
            {"domestic_audience_ja": {**review, "form_url": "https://unrelated.example.org/"}},
            {"domestic_audience_ja": {**review, "page_url": "https://unrelated.example.org/"}},
            {"domestic_audience_ja": {**review, "checked_at": utc(self.now + timedelta(days=1))}},
            {"eligible_countries": ["US"], "eligibility_verified": True},
            {"shipping_countries": ["US"], "geography_source_url": row["source_url"]},
            {"service_countries": ["US"], "geography_source_url": row["source_url"]},
            {"promotion_countries": ["GB"]},
            {"language": "en"},
            {"giveaway_context": "competition"},
            {"giveaway_context": "points-program"},
        ]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                validate({**row, **changes}, source, self.now)

    def test_excluded_countries_require_evidence_and_consistent_terms(self):
        row = next(r for r in self.rows if r["id"] == "obu-city-quiz-november-2026")
        source = {**self.sources[row["source_id"]], "worldwide_reviewed": True}
        reviewed = {**row, "excluded_countries": ["JP"], "geography_source_url": row["source_url"]}
        validate({**reviewed, "eligible_countries": ["GB"], "eligibility_verified": True}, source, self.now)
        for changes in [
            {"geography_source_url": None},
            {"geography_source_url": "https://unrelated.example.org/rules"},
            {"excluded_countries": ["ZZ"]},
            {"excluded_countries": ["JP", "JP"]},
            {"eligible_countries": ["GB", "JP"], "eligibility_verified": True},
            {"eligible_countries": "worldwide", "eligibility_verified": True},
        ]:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                validate({**reviewed, **changes}, source, self.now)

    def test_giveaway_context_publishes_without_changing_entry_method(self):
        row = next(r for r in self.rows if r["id"] == "obu-city-quiz-november-2026")
        for context in ("competition", "points-program"):
            row["giveaway_context"] = context
            self.run_publish()
            active = next(r for r in json.loads(self.output.read_text())["records"] if r["id"] == row["id"])
            self.assertEqual(active["giveaway_context"], context)
            self.assertEqual(active["participation_method"], row["participation_method"])
        with self.assertRaisesRegex(ValueError, "giveaway context"):
            validate({**row, "giveaway_context": "unknown"}, self.sources[row["source_id"]], self.now)

    def test_deadline_timezone_is_validated_and_preserved(self):
        record = next(row for row in self.rows if row["id"] == "penguin-white-company-calendar-2026")
        source = self.sources[record["source_id"]]
        validate(record, source, self.now)
        with self.assertRaises(ValueError):
            validate({**record, "deadline_timezone": "Invalid/Timezone"}, source, self.now)
        self.run_publish()
        public = json.loads(self.output.read_text())["records"]
        self.assertEqual(next(row for row in public if row["id"] == record["id"])["deadline_timezone"], "Europe/London")
        stanley = next(row for row in public if row["id"] == "stanley-review-november-2026")
        self.assertEqual(stanley["application"]["difficulty"], "hard")
        self.assertFalse(stanley["application"]["sns_required"])

    def test_failed_source_preserves_previous_output(self):
        self.run_publish()
        previous = self.output.read_bytes()
        with self.assertRaises(ValueError):
            self.run_publish({"github-student": {"status": "failed"}})
        self.assertEqual(self.output.read_bytes(), previous)

    def test_changed_revision_and_fetch_error(self):
        self.assertEqual(collect(self.sources, lambda *_: b'{"type":"file","sha":"0000000000000000000000000000000000000000"}')
                         ["github-student"]["status"], "failed")
        def unavailable(*_):
            raise TimeoutError
        self.assertEqual(collect(self.sources, unavailable)["github-student"]["status"], "failed")

    def test_successful_collection_is_scoped(self):
        source = self.sources["github-student"]
        with patch("radar.pipeline.datetime") as clock:
            clock.now.return_value = self.now
            report = collect(self.sources, lambda *_: json.dumps({"type":"file","sha":source["reviewed_revision"]}))
        self.assertEqual(list(report), ["github-student"])
        self.run_publish(report)
        public = {row["id"]: row for row in json.loads(self.output.read_text())["records"]}
        self.assertNotIn("github-student", public)
        with closing(sqlite3.connect(self.database)) as db:
            row = db.execute("SELECT record FROM opportunities WHERE id=?", ("github-student",)).fetchone()
        self.assertEqual(json.loads(row[0])["last_checked_at"], utc(self.now))
        self.assertEqual(public["macromill"]["last_checked_at"], self.record["last_checked_at"])

    def test_giveaway_requires_review_and_enhanced_approval(self):
        record = next(row for row in self.rows if row["id"] == "yamazaki-nikuman-2026")
        source = self.sources[record["source_id"]]
        for flag in ("organizer_verified", "free_entry_reviewed", "privacy_reviewed", "enhanced_review"):
            with self.subTest(flag=flag), self.assertRaisesRegex(ValueError, "review"):
                validate(record, {**source, flag: False}, self.now)
        with self.assertRaisesRegex(ValueError, "Destination"):
            validate({**record, "official_url": "https://example.com/changed"}, source, self.now)
        with self.assertRaisesRegex(ValueError, "personal information"):
            bad_entry = {**record["entry"], "application": ["credit-card"]}
            validate({**record, "entry": bad_entry}, source, self.now)

    def test_enhanced_review_accepts_domestic_evidence_and_keeps_claim_safeguards(self):
        row = next(r for r in self.rows if r["id"] == "yamazaki-nikuman-2026")
        source = self.sources[row["source_id"]]
        evidence = {"organizer_country": "JP", "page_url": row["source_url"], "checked_at": utc(self.now),
                    "basis": "国内の主催者が日本語でキャンペーンを案内しています。"}
        row.update(eligible_countries=None, eligibility_verified=False, domestic_audience_ja=evidence)
        self.run_publish()
        active = next(r for r in json.loads(self.output.read_text())["records"] if r["id"] == row["id"])
        self.assertIsNone(active["eligible_countries"])
        self.assertFalse(active["eligibility_verified"])
        legacy = {key: value for key, value in evidence.items() if key != "organizer_country"}
        for changes in [
            {"domestic_audience_ja": {**legacy, "form_url": row["official_url"]}},
            {"excluded_countries": ["JP"], "geography_source_url": row["source_url"]},
            {"entry": {**row["entry"], "application": None}},
            {"entry": {**row["entry"], "winner": None}},
        ]:
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, "enhanced review"):
                validate({**row, **changes}, source, self.now)
        for flag in ("organizer_verified", "free_entry_reviewed", "privacy_reviewed", "enhanced_review"):
            with self.subTest(flag=flag), self.assertRaisesRegex(ValueError, "review"):
                validate(row, {**source, flag: False}, self.now)

    def test_duplicates_do_not_overwrite(self):
        self.run_publish()
        previous = self.output.read_bytes()
        duplicate = copy.deepcopy(self.record)
        duplicate["id"] = "distinct-id"
        for row in (self.record, duplicate):
            self.rows.append(row)
            with self.assertRaisesRegex(ValueError, "Duplicate"):
                self.run_publish()
            self.rows.pop()
        self.assertEqual(self.output.read_bytes(), previous)

    def test_disabled_source_and_empty_failure(self):
        self.source["active"] = False
        self.assertNotIn(self.record["id"], self.run_publish())
        previous = self.output.read_bytes()
        for source in self.sources.values():
            source["active"] = False
        with self.assertRaisesRegex(ValueError, "empty"):
            self.run_publish()
        self.assertEqual(self.output.read_bytes(), previous)

    def test_invalid_input_and_affiliate(self):
        for field, value in {
            "description_ja":"<script>alert(1)</script>", "id":"../../etc",
            "deadline":"2026-05-31T14:59:00+09:00", "title_en":self.record["title_ja"],
            "official_url":"https://example.com", "eligible_countries":"worldwide",
            "reward_amount":float("nan"), "affiliate_url":"javascript:alert(1)",
        }.items():
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate({**self.record,field:value}, self.source, self.now)
        with self.assertRaises(KeyError):
            validate({**self.record, "affiliate_approval_status":"approved"}, self.source, self.now)

    def test_sponsored_rewards_requires_current_scoped_approval(self):
        record = next(row for row in self.rows if row["id"] == "freecash")
        source = self.sources[record["source_id"]]
        source["active"] = True
        url = "https://example.com/partner-link"
        review = {
            "approved_url": url,
            "channel": "reward-radar-website",
            "destination_reviewed": record["official_url"],
            "territory_reviewed": True,
            "disclosure_reviewed": True,
            "commission_reviewed": True,
            "review_id": "fixture-review",
            "promotion_countries": record["promotion_countries"],
            "expires_at": utc(self.now + timedelta(days=1)),
        }
        record.update(affiliate_url=url, affiliate_approval_status="approved",
                      affiliate_review=review, published_status="approved", verification_status="verified")
        self.assertIn("freecash", self.run_publish())
        for flag in ("territory_reviewed", "disclosure_reviewed", "commission_reviewed"):
            with self.subTest(flag=flag), self.assertRaisesRegex(ValueError, "scoped review"):
                validate({**record, "affiliate_review": {**review, flag: False}}, source, self.now)
        with self.assertRaisesRegex(ValueError, "scoped review"):
            validate({**record, "affiliate_url": "https://example.com/other"}, source, self.now)
        self.now = stamp(review["expires_at"])
        self.assertNotIn("freecash", self.run_publish())
        record["affiliate_url"] = None
        record["affiliate_approval_status"] = "pending"
        self.assertNotIn("freecash", self.run_publish())

    def test_survey_does_not_publish_without_active_affiliate_approval(self):
        self.assertIn(self.record["id"], self.run_publish())
        for status in ("pending", "revoked"):
            with self.subTest(status=status):
                self.record["affiliate_approval_status"] = status
                self.assertNotIn(self.record["id"], self.run_publish())
        link = "https://example.com/partner-link"
        expiry = self.now + timedelta(days=1)
        self.record.update(affiliate_approval_status="approved", affiliate_url=link, affiliate_review={
            "approved_url": link, "channel": "reward-radar-website", "destination_reviewed": self.record["official_url"],
            "territory_reviewed": True, "disclosure_reviewed": True, "commission_reviewed": True,
            "review_id": "fixture-review", "expires_at": utc(expiry),
        })
        self.assertIn(self.record["id"], self.run_publish())
        self.now = expiry
        self.assertNotIn(self.record["id"], self.run_publish())

    def test_redirect_rejected_without_a_second_connection(self):
        with patch("radar.net.PinnedHTTPS") as tls:
            tls.return_value.getresponse.return_value.status = 302
            with self.assertRaisesRegex(ValueError, "Redirect"):
                fetch_json("https://example.com/a", "https://example.com/a")
            tls.assert_called_once()

    def test_collection_token_only_reaches_exact_reviewed_endpoint(self):
        for url in (GITHUB_STUDENT_ENDPOINT.replace("?ref=main", ""),
                    GITHUB_STUDENT_ENDPOINT.replace("api.github.com", "api.github.com.example.org"),
                    GITHUB_STUDENT_ENDPOINT + "#unreviewed"):
            with self.subTest(url=url), patch("radar.net.PinnedHTTPS") as tls:
                with self.assertRaisesRegex(ValueError, "Credential target"):
                    fetch_json(url, url, token="fixture_token")
                tls.assert_not_called()
        with patch("radar.net.PinnedHTTPS") as tls:
            response = tls.return_value.getresponse.return_value
            response.status = 302
            response.getheader.return_value = "https://other.example/redirect"
            with self.assertRaisesRegex(ValueError, "Redirect"):
                fetch_json(GITHUB_STUDENT_ENDPOINT, GITHUB_STUDENT_ENDPOINT, token="fixture_token")
            self.assertEqual(tls.call_args.args, ("api.github.com",))
            self.assertEqual(tls.return_value.request.call_args.kwargs["headers"]["Authorization"], "Bearer fixture_token")
            tls.assert_called_once()
            response.read.assert_not_called()

    def test_stateless_actions_token_passed_unchanged_to_reviewed_endpoint(self):
        source = self.sources["github-student"]
        # Synthetic token only; no real credential or JWT claims are needed.
        token = "ghs_12345_header-part.payload_part.signature-part"
        with patch("radar.net.PinnedHTTPS") as tls:
            response = tls.return_value.getresponse.return_value
            response.status = 200
            response.getheader.return_value = "application/json; charset=utf-8"
            response.read.return_value = json.dumps(
                {"type": "file", "sha": source["reviewed_revision"]}
            ).encode()
            report = collect({"github-student": source}, token=token)
            self.assertEqual(report["github-student"]["status"], "unchanged")
            self.assertEqual(report["github-student"]["revision"], source["reviewed_revision"])
            headers = tls.return_value.request.call_args.kwargs["headers"]
            self.assertEqual(headers["Authorization"], "Bearer " + token)
            tls.assert_called_once()

        for invalid in (token + "\r\nX-Unwanted: yes", token + " ", "foo.bar.baz",
                        "ghs_12345_header..signature", "ghs_12345_header.payload"):
            with self.subTest(invalid=invalid), patch("radar.net.PinnedHTTPS") as tls:
                with self.assertRaisesRegex(ValueError, "Invalid collection credential"):
                    fetch_json(GITHUB_STUDENT_ENDPOINT, GITHUB_STUDENT_ENDPOINT, token=invalid)
                tls.assert_not_called()

    def test_diagnostics_are_sanitized_and_still_fail_closed(self):
        source = self.sources["github-student"]
        with patch("radar.net.PinnedHTTPS") as tls:
            response = tls.return_value.getresponse.return_value
            response.status = 403
            report = collect({"github-student":source}, token="fixture_token")
            self.assertEqual(report["github-student"],
                             {"status":"failed", "error_type":"upstream_http", "http_status":403})
            response.read.assert_not_called()
        self.assertEqual(collect(self.sources, lambda *_: b'{"type":"file","sha":"0000000000000000000000000000000000000000"}')
                         ["github-student"]["error_type"], "revision_changed")
        with self.assertRaises(ValueError):
            self.run_publish(report)

    def test_collect_does_not_send_token_to_other_reviewed_api_sources(self):
        source = self.sources["github-student"]
        alternate = {**source, "endpoint": source["endpoint"].replace("?ref=main", "?ref=other")}
        def fake_fetch(url, allowed_url, **credentials):
            self.assertEqual(url, allowed_url)
            self.assertEqual(credentials, {"token":"fixture_token"} if url == GITHUB_STUDENT_ENDPOINT else {})
            return json.dumps({"type":"file", "sha":source["reviewed_revision"]})
        self.assertTrue(all(x["status"] == "unchanged" for x in collect(
            {"github-student":source, "alternate":alternate}, fake_fetch, token="fixture_token").values()))

    def test_hostname_checks_and_dns_rebinding(self):
        for url in ["http://example.com", "javascript:alert(1)", "https://example.com@evil.com",
                    "https://127.0.0.1/", "https://[::1]/", "https://a.local/",
                    "https://example.com\\evil.com/", "https://example.com:443/"]:
            with self.subTest(url=url), self.assertRaises(ValueError):
                https_url(url)
        for address in ["127.0.0.1","169.254.169.254","10.0.0.1","100.64.0.1",
                        "::1","::ffff:127.0.0.1","224.0.0.1","::","fc00::1","2002:0808:0808::1"]:
            self.assertFalse(public_ip(address), address)
        with patch("radar.net.socket.getaddrinfo", return_value=[
            (socket.AF_INET,socket.SOCK_STREAM,6,"",("8.8.8.8",443)),
            (socket.AF_INET,socket.SOCK_STREAM,6,"",("169.254.169.254",443)),
        ]), patch("radar.net.socket.socket") as opened:
            with self.assertRaisesRegex(ValueError,"prohibited"):
                PinnedHTTPS("example.com").connect()
            opened.assert_not_called()

    def test_unreviewed_endpoint_rejected(self):
        with self.assertRaisesRegex(ValueError, "Unreviewed"):
            fetch_json("https://example.com/x","https://example.com/y")
