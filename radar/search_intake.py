"""Route search leads to editorial review, never to the public dataset."""
from collections import Counter

from .net import https_url
from .pipeline import require

GENRES = {
    "giveaway": "opportunities",
    "skill-competition": "editorial",
    "reward-program": "opportunities",
    "unclassified": None,
}
CHECKS = {
    "giveaway": ["organizer", "official-rules", "accepting", "eligibility",
                 "entry-cost", "web-sns-account", "entry-and-claim-privacy", "prize", "deadline", "ja-en-copy"],
    "skill-competition": ["organizer", "official-rules", "accepting", "eligibility",
                          "entry-cost", "prize-and-payment", "entry-deadline", "ai-rules", "ja-en-copy"],
    "reward-program": ["organizer", "official-rules", "availability", "eligibility",
                       "cost-and-reward-trigger", "redemption", "privacy", "ja-en-copy"],
    "unclassified": ["find-first-party-campaign-and-classify"],
}


def url_key(raw):
    """Reconcile fragment, www and trailing slash variants without conflating queries."""
    url = https_url(raw)
    if not url.path or url.path == "/":
        path = "/"
    else:
        path = url.path.rstrip("/")
    return url.hostname.removeprefix("www."), path, url.query


def review_queue(links, known=()):
    seen = {url_key(url) for url in known}
    counts, items = Counter(), []
    # Classifications from source-backed lines win over unclassified
    # snippets, but conflicting classifications require editorial review.
    groups = {}
    for lead in links:
        try:
            key = url_key(lead.get("url"))
        except (TypeError, ValueError):
            counts["invalid"] += 1
            continue
        if key in seen:
            counts["known"] += 1
            continue
        groups.setdefault(key, []).append(lead)
    for group in groups.values():
        counts["duplicate"] += len(group) - 1
        genres = {lead.get("genre") for lead in group
                  if lead.get("genre") in GENRES and lead.get("genre") != "unclassified"}
        genre, = genres if len(genres) == 1 else {"unclassified"}
        lead = group[0]
        market = lead.get("market")
        items.append({
            "url": https_url(lead["url"])._replace(fragment="").geturl(),
            "source": "openai-web-search",
            "search_market": market if market in ("JP", "GB", "US") else None,
            "genre_hint": genre,
            "review_route": GENRES[genre],
            "status": "needs-review",
            "pending_checks": CHECKS[genre],
        })
    order = {"giveaway": 0, "reward-program": 1, "skill-competition": 2, "unclassified": 3}
    items.sort(key=lambda row: (row["search_market"] != "JP", order[row["genre_hint"]], row["url"]))
    return {"received": len(links), "known": counts["known"], "duplicates": counts["duplicate"],
            "invalid": counts["invalid"], "by_genre": dict(Counter(row["genre_hint"] for row in items)),
            "items": items}


def known_urls(rows, sources, editorial):
    urls = {url for source in sources.values()
            for url in (source["official_url"], source["approved_destination"], *source.get("supporting_urls", []))}
    urls.update(row["official_url"] for row in rows)
    for row in editorial["quests"]:
        urls.add(row["official_url"])
        if row.get("review", {}).get("evidence_url"):
            urls.add(row["review"]["evidence_url"])
    return urls
