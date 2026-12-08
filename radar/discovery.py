"""Run the read-only daily watch and write its queue and resumable snapshot."""
import argparse
import os
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from .discovery_leads import discover_leads
from .discovery_watch import collect, load_state
from .net import https_url
from .pipeline import ROOT, dump, inputs, read, utc
from .publisher_watch import build_publisher_report
from .roundup_intake import route_search
from .search_intake import known_urls


def kaggle_token():
    token = os.environ.get('KAGGLE_DISCOVERY_TOKEN') or os.environ.get('KAGGLE_API_TOKEN')
    if token or os.environ.get('GITHUB_ACTIONS') == 'true':
        return token
    token_path = Path.home() / '.kaggle' / 'access_token'
    return token_path.read_text(encoding='utf-8').strip() if token_path.is_file() else None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, default=ROOT / 'var/candidates.json')
    parser.add_argument('--state', type=Path, default=ROOT / 'var/discovery-state.json')
    parser.add_argument('--replay-search', type=Path,
                        help='Route a saved search artifact without running search or feed collection')
    args = parser.parse_args()
    rows, sources = inputs()
    editorial = read(ROOT / 'data/editorial.json')
    reviewed = {url for source in sources.values() for url in (source['official_url'], source['approved_destination'])}
    reviewed.update(row['official_url'] for row in editorial['quests'] if row['status'] == 'approved')
    now = datetime.now(timezone.utc)
    watch = read(ROOT / 'data/discovery-sources.json')
    previous = load_state(args.state)
    config = read(ROOT / 'data/roundup-sources.json')
    if args.replay_search:
        report = read(args.replay_search)
        report['search_replay'] = {'search_observed_at': report['checked_at'], 'pages_checked_at': utc(now),
                                   'new_search_calls': 0}
        previous.setdefault('version', 1)
        previous.setdefault('sources', {})
        previous['roundups'] = route_search(report, previous.get('roundups', {}), rows, sources, editorial, config, now)
        dump(args.output, report)
        dump(args.state, previous)
        return 0
    report, state = collect(watch, reviewed, previous, now,
                            kaggle_token=kaggle_token())
    report['publisher_watch'], state['publisher_watch'] = build_publisher_report(
        read(ROOT / 'data/publisher-watch.json'), rows, sources, editorial,
        read(ROOT / 'data/rss-publications.json'), previous.get('publisher_watch', {}), now,
    )
    review_urls = known_urls(rows, sources, editorial)
    if os.environ.get('FREEBIE_SOURCE_SEARCH_ENABLED') == 'true':
        report['source_leads'] = discover_leads(os.environ.get('OPENAI_API_KEY'),
                                               {https_url(row['endpoint']).hostname for row in watch},
                                               now.astimezone(ZoneInfo('Asia/Tokyo')).date(),
                                               jp_focus=os.environ.get('FREEBIE_JP_SEARCH_FOCUS') or None,
                                               jp_only=os.environ.get('FREEBIE_JP_ONLY') == 'true',
                                               reviewed_urls=review_urls)
    state['roundups'] = route_search(report, previous.get('roundups', {}), rows, sources, editorial, config, now)
    dump(args.output, report)
    dump(args.state, state)
    for key, result in report['feeds'].items():
        if result['status'] != 'ok':
            print(f"::warning::Discovery {key}: {result['status']} ({result.get('error_type', 'see queue metadata')})")
    print(f"Discovery: {len(report['candidates'])} candidate(s) awaiting review")
    return int(all(source['status'] not in ('ok', 'partial') for source in report['feeds'].values()))


if __name__ == '__main__':
    raise SystemExit(main())
