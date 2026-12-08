"""Replay discovery artifacts or build a local preview from an explicit editorial decision."""
import argparse
import os
import shutil
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

from .pipeline import ROOT, STALE, deadline_end, dump, inputs, publish, read, require, stamp, utc
from .publisher_watch import reviewed_monthly_day
from .roundup_intake import merge_queue, remember, registry, registry_match
from .search_intake import known_urls, url_key


def load_queue(reports, rows, sources, editorial):
    links, campaigns, classified = [], [], set()
    article_hosts = set(read(ROOT / 'data/roundup-sources.json')['article_hosts'])
    for report in reports:
        routed = report.get("roundup_review", {})
        classified.update(url_key(p["url"]) for p in routed.get("search_pages", []) if p["route"] != "direct")
        if routed:
            links.extend(routed["direct_leads"])
        else:
            for lead in report.get("source_leads", {}).get("links", []):
                if lead.get("market") == "JP":
                    try:
                        host, path, _ = url_key(lead.get("url"))
                    except ValueError:
                        host, path = '', ''
                    if host in article_hosts or host == 'freebietrail.com' or path == '/':
                        continue  # Replay this artifact to obtain its individual campaign leads.
                links.append(lead)
        for item in routed.get("campaigns", []):
            remember(campaigns, dict(item))
    current = registry(rows, sources, editorial)
    for item in campaigns:
        if registry_match(item, current):
            item["disposition"] = "known"
    direct = []
    for lead in links:
        try:
            if url_key(lead.get("url")) in classified:
                continue
        except (ValueError, TypeError):
            pass  # The original queue reports malformed inputs in its invalid count.
        direct.append(lead)
    return merge_queue(direct, campaigns, known_urls(rows, sources, editorial))


def stage(queue, decision, rows, sources, editorial, now):
    """Only editorial decisions supply publishable fields; hints never do."""
    require(decision.get("approved_for_preview") is True
            and decision.get("official_evidence_checked") is True,
            "Explicit editorial review and preview approval required")
    key = url_key(decision["lead_url"])
    matches = [item for item in queue["items"] if url_key(item["url"]) == key]
    require(matches, "Lead is not in the review queue")
    selected_round = decision.get("round_key")
    if len(matches) > 1 or selected_round:
        matches = [item for item in matches if selected_round and
                   item.get("roundup_evidence", {}).get("round_key") == selected_round]
        require(len(matches) == 1, "Select the official round_key for this URL")
    record = decision["record"]
    genre = decision["genre"]
    prior_rows = rows
    if "replace_ended_round" in decision:
        previous = next((r for r in rows if r["id"] == record["id"]), None)
        require(genre == "giveaway" and previous and previous["category"] == "sweepstakes" and
                previous["published_status"] == "approved" and previous["verification_status"] == "verified" and
                decision["replace_ended_round"] == previous.get("round_id", previous["id"]),
                "Replacement requires the previous giveaway ID and round")
        old_end, new_end = deadline_end(previous), deadline_end(record)
        require(old_end and old_end <= now and new_end and new_end > now,
                "Only an ended giveaway round can be replaced by an open round")
        old_source = sources[previous["source_id"]]
        new_source = decision["source"]
        require(record["source_id"] == previous["source_id"] == new_source["id"] and
                record["official_url"] == previous["official_url"] and
                new_source["official_url"] == old_source["official_url"] and
                record["first_seen_at"] == previous["first_seen_at"] and
                record.get("round_id") and record["round_id"] != decision["replace_ended_round"] and
                record.get("round_added_at"), "Replacement must preserve the source and identify a new round")
        official = matches[0].get("roundup_evidence", {})
        closing = official.get("conditions", {}).get("deadline", {})
        evidence = official.get("round_evidence") or {}
        approved_urls = {url_key(u) for u in (new_source["official_url"], new_source["approved_destination"],
                                              *new_source.get("supporting_urls", []))}
        require(selected_round and official.get("organizer_verified") is True and
                url_key(official["official_url"]) in {url_key(previous["official_url"]), url_key(old_source["official_url"])} and
                evidence.get("kind") in ("period", "deadline", "round") and evidence.get("value") == selected_round and
                evidence.get("source_url") and url_key(evidence["source_url"]) in approved_urls and
                closing.get("value") == reviewed_monthly_day(record) and
                closing.get("source_url") and url_key(closing["source_url"]) in approved_urls,
                "Replacement needs an official round and matching reviewed deadline")
        # All normal checks still apply against every other registered record.
        rows = [r for r in rows if r is not previous]
        require(not any(r["source_id"] == previous["source_id"] for r in rows), "Replacement source is shared")
        sources = {sid: s for sid, s in sources.items() if sid != previous["source_id"]}
    require(record["id"] not in {row["id"] for row in [*rows, *editorial["quests"]]},
            "Duplicate listing ID")
    known = {url_key(url) for url in known_urls(rows, sources, editorial)}
    require(now - STALE < stamp(record["last_checked_at"]) <= now, "Editorial review missing or stale")
    if genre == "skill-competition":
        require(record["status"] == "approved" and set(record["copy"]) == {"ja", "en"}
                and record["review"].get("safe_non_security") is True
                and deadline_end(record) > now, "Contest needs a current bilingual non-security editorial review")
        require(key in {url_key(record["official_url"]), url_key(record["review"]["evidence_url"])},
                "The first-party announcement or rules must match the intake lead")
        require(not {url_key(record["official_url"]), url_key(record["review"]["evidence_url"])} & known,
                "Existing contest URL")
        return rows, sources, {**editorial, "quests": [*editorial["quests"], record]}
    require(genre in ("giveaway", "reward-program"), "Unknown editorial genre")
    source = decision["source"]
    require(source["id"] not in sources and record["source_id"] == source["id"],
            "Duplicate or mismatched source ID")
    require(source["method"] == "manual" and source["active"] is True
            and record["published_status"] == "approved" and record["verification_status"] == "verified"
            and record["affiliate_approval_status"] == "none" and record["affiliate_url"] is None
            and record["required_expense"]["kind"] == "free",
            "Needs an approved, free, non-affiliate editorial record")
    require(record["category"] in ({"sweepstakes"} if genre == "giveaway" else
            {"guaranteed", "points", "survey", "research", "user-test", "gift", "registration"}),
            "Editorial category does not match selected route")
    evidence = {url_key(url) for url in (source["official_url"], source["approved_destination"],
                                        *source.get("supporting_urls", []))}
    require(key in evidence, "The first-party announcement or rules must match the intake lead")
    require(not evidence & known, "Existing source or destination URL")
    staged = ([record if r["id"] == record["id"] else r for r in prior_rows]
              if "replace_ended_round" in decision else [*rows, record])
    return staged, {**sources, source["id"]: source}, editorial


def preview(queue, decision, output, now, *, root=ROOT):
    require(not output.exists(), "Choose a new directory for the local preview")
    rows, sources = inputs(root / "data")
    editorial = read(root / "data/editorial.json")
    rows, sources, editorial = stage(queue, decision, rows, sources, editorial, now)
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".review-preview-", dir=output.parent) as work:
        path = Path(work) / "preview"
        shutil.copytree(root / "data", path / "data")
        shutil.copytree(root / "site", path / "site")
        dump(path / "data/opportunities.json", rows)
        dump(path / "data/sources.json", list(sources.values()))
        dump(path / "data/editorial.json", editorial)
        verified_rows, verified_sources = inputs(path / "data")
        active = publish(verified_rows, verified_sources, {}, path / "var/published.json",
                         path / "var/operations.sqlite", now)
        rid = decision["record"]["id"]
        require(decision["genre"] == "skill-competition" or rid in active,
                "The reviewed record did not pass the publication gate")
        subprocess.run(["node", "site/build.mjs"], cwd=path, check=True,
                       env={"PATH": os.environ["PATH"], "QA_NOW": utc(now)})
        for lang in ("ja", "en"):
            base = path / "dist" / lang / "opportunities"
            require((base / rid / "index.html").exists() and
                    f"/{lang}/opportunities/{rid}/" in (base / "index.html").read_text(encoding="utf-8"),
                    f"Reviewed listing did not reach the {lang} detail and directory")
        path.rename(output)
    return output / "dist"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("queue", "preview"))
    parser.add_argument("reports", nargs="+", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--review", type=Path)
    parser.add_argument("--now", help="Fixed UTC clock for local QA")
    args = parser.parse_args()
    rows, sources = inputs()
    queue = load_queue([read(p) for p in args.reports], rows, sources, read(ROOT / "data/editorial.json"))
    if args.mode == "queue":
        require(not args.output.exists(), "Choose a new output file for the review queue")
        dump(args.output, queue)
        print(f"{len(queue['items'])} search leads pending editorial review")
    else:
        require(args.review, "Supply a separate editor-reviewed --review file")
        print(preview(queue, read(args.review), args.output,
                      stamp(args.now) if args.now else datetime.now(timezone.utc)))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
