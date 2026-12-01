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
from .search_intake import known_urls, review_queue, url_key


def load_queue(reports, rows, sources, editorial):
    links = [lead for report in reports for lead in report.get("source_leads", {}).get("links", [])]
    return review_queue(links, known_urls(rows, sources, editorial))


def stage(queue, decision, rows, sources, editorial, now):
    """Only editorial decisions supply publishable fields; hints never do."""
    require(decision.get("approved_for_preview") is True
            and decision.get("official_evidence_checked") is True,
            "Explicit editorial review and preview approval required")
    key = url_key(decision["lead_url"])
    require(any(url_key(item["url"]) == key for item in queue["items"]), "Lead is not in the review queue")
    record = decision["record"]
    require(record["id"] not in {row["id"] for row in [*rows, *editorial["quests"]]},
            "Duplicate listing ID")
    known = {url_key(url) for url in known_urls(rows, sources, editorial)}
    genre = decision["genre"]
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
    return [*rows, record], {**sources, source["id"]: source}, editorial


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
