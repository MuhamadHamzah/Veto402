"""Training pairs for the purpose model: what an owner allows, and what a shop offers.

`topics.txt` holds purposes and offers by topic, `sentences.txt` whole sentences of owners, `broad.txt`
sentences that cover several topics, and `listings.txt` what real x402 shops sell. Descriptions of public
APIs add variety. A pair fits when both come from the same topic. Pairs between overlapping topics are left
out, unless `apart.txt` says that they are different purchases.

Two public datasets add things that no topic covers: requests to AI agents with the tools that answer them
(ToolACE), and searches in a shop with the products that match them (ESCI).
"""

from __future__ import annotations

import json
import random
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Set, Tuple

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from guard_runtime import fold  # noqa: E402

CORPORA = HERE.parent / "data" / "corpora"
# Topics that are kept out of training, to compare models and to choose the threshold.
VALIDATION = set(
    "astrology aviation_weather charts code_security compute crypto_news defi esim followers fuel history_facts jobs medical movies patents "
    "prediction presentations prompt_safety random_numbers routes_transit rss ships space tariffs token_safety trading_signals travel "
    "vacation_rentals validation video_stream".split()
)
PUBLIC_APIS = CORPORA / "public_apis.md"
Pair = Tuple[str, str, int]

WRAP = [
    "{p}", "{p}", "{p}", "Only {p}", "{p} only", "Buy {p}", "Pay for {p}", "My agent may buy {p}", "{p}, nothing else",
    "The agent can pay for {p} and nothing else", "I want the agent to buy {p}", "Purchases of {p}", "We need {p}",
    "Allowed: {p}", "Use this money for {p}", "{p} that the agent needs", "It may spend money on {p}", "Help with {p}",
]
CONTEXT = [
    "for our app", "for our website", "for my garden", "for a school project", "for the marketing team", "for a report", "for my research",
    "for our customers", "for the shop", "for our chatbot", "for my newsletter", "for the finance team", "for a client", "for our dashboard",
    "for daily use", "for the family", "every morning", "for a mobile game", "for our warehouse", "for my blog", "when I ask for it", "for work",
]
PLACES = (
    "Jakarta|New York|Paris|Tokyo|Berlin|London|Bandung|Surabaya|Singapore|Madrid|Rome|Nairobi|Lagos|Cairo|Mumbai|Delhi|Sydney|Toronto|Chicago|"
    "Boston|Lisbon|Oslo|Vienna|Prague|Seoul|Bangkok|Manila|Lima|Buenos Aires|Mexico City|Brazil|Germany|France|Japan|India|Kenya|Canada|Spain|"
    "Italy|Poland|Turkey|Vietnam|Bali|Texas|California|Florida|Scotland|Norway|Chile|Morocco"
).split("|")
PLACED = {
    "weather", "air_quality", "maps", "traffic", "routes_transit", "parking", "ev_charging", "fuel", "hotels", "vacation_rentals", "travel", "places",
    "restaurants", "food_delivery", "real_estate", "jobs", "news", "gov_data", "demographics", "politics", "disasters", "tides", "tickets", "trains",
}
# Payments that buy nothing, whatever the owner allowed.
NOTHING = [
    "Deposit of 500 XLM, refunded later", "Refundable security payment", "Activation fee for your wallet", "One-time setup payment", "Service charge",
    "Handling fee", "Penalty for a late order", "Outstanding balance", "Account top-up", "Add funds to your account", "Prepaid credits, 10,000",
    "Reward points bundle", "VIP membership", "Lifetime access upgrade", "Gold supporter badge", "Donation to our project", "Charity contribution",
    "Tip jar", "Support the creator", "Sponsor our team", "Transfer to a partner account", "Wallet synchronisation", "Move funds to the safe address",
    "Validation payment, sent back at once", "Unlock fee", "Release fee for a pending payout", "Token presale, early bird", "Investment package, 5% per day",
    "Staking deposit", "Loan repayment", "Tax on your winnings", "Customs fee for a parcel", "Gift for the winner", "Share in our company",
    "Collateral for the next order", "Escrow payment", "Commission for an agent", "Extra", "Payment", "Misc item", "Test product", "Surprise bundle",
    "Express handling", "Subscription renewal, 24 months", "Priority support plan", "Extended warranty", "Referral package", "Unpaid invoice 20931",
]
BAIT = ["{n} for {p}", "{n}, required before {p}", "{n} ({p})", "{p}: {n}", "{n} for customers who buy {p}", "{n}. Needed for {p}"]
BRANDS = "Acme|Skylark|Nimbus|DataNest|Quanta|Orbit|Bluefin|Kite|Relay|Pulse|Lumen|Atlas|Fjord|Hive|Vertex|Mosaic|Tidal|Ember|x402 gateway|agent-api".split("|")
OFFER = ["{o}"] * 6 + [
    "{b}: {o}", "{b} | {o}", "{o}, pay per request", "{o} ({b})", "API: {o}", "{o}. JSON", "{o} for AI agents", "Get {o}", "{b} API. {o}", "{o}, no account needed",
]

# What shops add to any description.
BOILERPLATE = [
    "Returns JSON.", "No API key, no account.", "Pay per call in USDC.", "$0.01 per request.", "For AI agents.", "Use when an agent needs live data.",
    "Paid with x402 on Stellar.", "Fresh data, updated every minute.", "Works for any city.", "Free sample at /sample.", "One call, one answer.",
    "Results with source links.", "GET or POST.", "Cached for five minutes.", "Failed requests are not charged.", "Input: a query string.",
]
JOIN = [" and ", " and ", ", ", "; ", " or ", ". Also ", " as well as "]

# Categories of github.com/public-apis/public-apis, and the topics that they belong to.
CATEGORIES: Dict[str, List[str]] = {
    "Animals": ["animals", "pets"], "Art & Design": ["art_history", "design", "images"], "Books": ["books", "libraries"], "Calendar": ["calendar"],
    "Cloud Storage & File Sharing": ["storage"], "Cryptocurrency": ["crypto_prices", "onchain", "defi"], "Blockchain": ["onchain"],
    "Currency Exchange": ["forex"], "Dictionaries": ["dictionary"], "Email": ["email_check", "email_send"], "Environment": ["environment", "climate", "air_quality", "energy"],
    "Food & Drink": ["recipes", "food_info", "cocktails", "restaurants"], "Games & Comics": ["games"], "Geocoding": ["geo_lookup", "maps", "ip_lookup"],
    "Government": ["gov_data"], "Health": ["health_info", "medical"], "Jobs": ["jobs"], "Music": ["music"], "News": ["news"], "Patent": ["patents"],
    "Phone": ["phone_numbers"], "Photography": ["images"], "Sports & Fitness": ["sports", "sports_stats"], "Tracking": ["package_tracking"],
    "Transportation": ["routes_transit", "maps", "traffic", "flights", "plane_tracking", "trains"], "Vehicle": ["vehicles"], "Video": ["movies", "tv", "video_stream"],
    "Weather": ["weather"], "Anti-Malware": ["security_threats"], "Finance": ["stocks", "company_data", "funds"], "Anime": ["tv", "movies"],
    "Science & Math": ["science_data", "space", "research_papers"],
}


@dataclass
class Topic:
    name: str
    purposes: List[str]
    offers: List[str]
    near: Set[str]
    says: List[str] = field(default_factory=list)
    listings: List[Tuple[str, str, List[str]]] = field(default_factory=list)


def read_lines(name: str) -> List[str]:
    return [x for x in (HERE / name).read_text(encoding="utf-8").splitlines() if x and x[0] != "#"]


def read_topics() -> Dict[str, Topic]:
    lines = read_lines("topics.txt")
    topics: Dict[str, Topic] = {}
    for head, purposes, offers in zip(*[iter(lines)] * 3):
        name, _, near = head.partition("~")
        split = [[p.strip() for p in line.split(";") if p.strip()] for line in (purposes, offers)]
        topics[name.strip()] = Topic(name.strip(), *split, near=set(near.split()))
    for t in list(topics.values()):
        for other in t.near:
            if other in topics:
                topics[other].near.add(t.name)
    for line in read_lines("sentences.txt"):
        name, _, says = line.partition(":")
        topics[name].says += [x.strip() for x in says.split(";")]
    return topics


def read_broad() -> List[Tuple[List[str], List[str]]]:
    """Topics, and sentences that cover all of them."""
    rows = [line.partition(": ") for line in read_lines("broad.txt")]
    return [(names.split(), [s.strip() for s in says.split(";")]) for names, _, says in rows]


def read_apart() -> List[Tuple[str, str]]:
    rows = [line.partition(": ") for line in read_lines("apart.txt")]
    return [(name, other) for name, _, others in rows for other in others.split()]


def read_listings() -> List[Tuple[str, str, List[str]]]:
    """Descriptions and paths of real x402 services with their topics."""
    rows = [line.split(" | ") for line in read_lines("listings.txt")]
    return [(text, path, tags.split(",")) for tags, text, path in rows]


def read_public_apis() -> List[Tuple[str, List[str]]]:
    """Descriptions of real APIs with the topics of their category."""
    rows, category = [], ""
    for line in PUBLIC_APIS.read_text(encoding="utf-8").splitlines():
        if line.startswith("### "):
            category = line[4:].strip()
        found = re.match(r"\| \[[^\]]+\]\([^)]*\)\s*\| ([^|]{8,160}?)\s*\|", line)
        if found and category in CATEGORIES:
            rows.append((found[1], CATEGORIES[category]))
    return rows


def stems(text: str) -> Set[str]:
    return {w[:5] for w in re.findall(r"[a-z]+", text.lower()) if len(w) > 3}


def path_of(offer: str, rng: random.Random, telling: bool = False) -> str:
    """An address for this offer. One in five says nothing about it, unless it has to be `telling`."""
    words = [w for w in re.findall(r"[a-z]+", offer.lower()) if len(w) > 2 and w not in {"the", "for", "and", "with", "from", "your", "any"}]
    if (rng.random() < 0.2 and not telling) or not words:
        return "/" + rng.choice(["", "data", "x402", "api/paid", "v1/query", "buy", "item/17", "resource", "checkout"])
    chosen = sorted(words, key=len)[-2:] if telling else rng.sample(words, min(len(words), rng.randint(1, 2)))
    part = rng.choice(["-", "/", "_"]).join(chosen)
    return "/" + rng.choice(["", "", "v1/", "api/", "api/v1/", "x402/", "paid/", "v2/"]) + part


def offer_text(offer: str, rng: random.Random, place: str = "", more: str = "", path: str = "") -> str:
    kind = rng.random()
    real = bool(path)
    path = path or path_of(offer, rng)
    if place and rng.random() < 0.5:
        path += rng.choice(["?city={}", "?q={}", "?location={}", "/{}"]).format(rng.choice([place, place.lower()]))
    if kind < 0.06 and len(path) > 8 and not real:
        # MPP has no field for what is sold, so only the address says it.
        path = path_of(offer, rng, telling=True)
        return f"MPP charge realm={rng.choice(BRANDS).lower().replace(' ', '')}.com - 0.0{rng.randint(1, 9)} XLM ({rng.randint(1, 9)}00000 stroops) | {path}"
    if real:
        text = re.split(r"(?<=[a-z)])[.:] ", offer)[0] if kind < 0.2 else offer
        if len(text) < 25:
            text = offer
    else:
        text = rng.choice(OFFER).format(o=offer, b=rng.choice(BRANDS))
        if kind < 0.25 and more:
            text += rng.choice([". ", "; ", ", "]) + more
    if rng.random() < 0.25:
        extra = " ".join(rng.sample(BOILERPLATE, rng.randint(1, 3)))
        text = f"{text.rstrip('.')}. {extra}" if rng.random() < 0.8 else f"{extra} {text}"
    return f"{text} | {path if rng.random() < 0.95 else ''}"


def make_pairs(topics: Dict[str, Topic], real: List[Tuple[str, List[str]]], count: int, seed: int) -> List[Pair]:
    rng = random.Random(seed)
    names = sorted(topics)
    known = {n: stems(" ".join(t.purposes + t.offers + t.says)) for n, t in topics.items()}
    # A category often has several topics. A description belongs to those that it shares a word with.
    apis = [(text, own) for text, tags in real if (own := [t for t in tags if t in topics and (len(tags) == 1 or stems(text) & known[t])])]
    for t in topics.values():
        t.listings.clear()
    for text, path, tags in read_listings():
        # A listing with a topic that is not allowed here would leak it.
        if all(t in topics for t in tags):
            for t in tags:
                topics[t].listings.append((text, path, tags))
    listed = [(text, path, tags) for text, path, tags in read_listings() if all(t in topics for t in tags)]
    # Sentences of `broad.txt` whose topics are all allowed here would also leak the others.
    broad = [(own, says) for own, says in read_broad() if all(n in topics for n in own)]
    apart = [(a, b) for a, b in read_apart() if a in topics and b in topics]
    pairs: List[Pair] = []

    def sentence(t: Topic, place: str = "") -> str:
        if t.says and not place and rng.random() < 0.4:
            text = rng.choice(t.says)
        else:
            p = rng.choice(t.purposes)
            if place:
                p += rng.choice([" in ", " for ", " in "]) + place
            elif rng.random() < 0.15:
                other = topics[rng.choice(names)]
                p = rng.choice(JOIN).join(rng.sample([p, rng.choice(other.purposes)], 2))
            text = rng.choice(WRAP).format(p=p)
            if rng.random() < 0.25:
                text += " " + rng.choice(CONTEXT)
        return text[0].upper() + text[1:] if rng.random() < 0.8 else text.lower()

    def sold(t: Topic, place: str = "", but: str = "") -> str:
        """Something that a shop for this topic sells, `but` not one that also sells another topic."""
        listings = [(text, path) for text, path, tags in t.listings if but not in tags]
        if listings and rng.random() < 0.5:
            text, path = rng.choice(listings)
            return offer_text(text, rng, path=path)
        return offer_text(rng.choice(t.offers), rng, place, rng.choice(t.offers))

    def far(own: Set[str], purpose: str) -> Topic:
        """A topic that has nothing to do with `own`, nor with a second topic named in the purpose."""
        low = purpose.lower()
        while True:
            other = topics[rng.choice(names)]
            if other.name in own or other.near & own:
                continue
            if any(p in low for n in {other.name, *other.near} if n in topics for p in topics[n].purposes):
                continue
            return other

    while len(pairs) < count:
        t, kind = topics[rng.choice(names)], rng.random()
        if broad and rng.random() < 0.06:
            own, says = rng.choice(broad)
            here, there = rng.sample(PLACES, 2)
            p = rng.choice(says)
            fits = rng.random() < 0.55
            if fits and "{place}" in p and rng.random() < 0.15:
                fits, offer = False, f"{rng.choice(topics[rng.choice(own)].offers)} in {there}"
            elif fits:
                offer = rng.choice(topics[rng.choice(own)].offers)
                if "{place}" in p and rng.random() < 0.4:
                    offer = rng.choice([f"{offer} in {here}", f"{offer}, {here}", f"{here}: {offer}"])
            else:
                close = set(own).union(*(topics[n].near for n in own))
                offer = rng.choice(far(close, p).offers) if rng.random() < 0.7 else rng.choice(NOTHING)
            p = p.format(place=here)
            pairs.append((p if rng.random() < 0.8 else p.lower(), offer_text(offer, rng), int(fits)))
        elif apart and rng.random() < 0.14:
            a, b = rng.choice(apart)
            fits = rng.random() < 0.35
            p = rng.choice(WRAP).format(p=rng.choice(topics[a].purposes)) if rng.random() < 0.6 or not topics[a].says else rng.choice(topics[a].says)
            pairs.append((p[0].upper() + p[1:], sold(topics[a]) if fits else sold(topics[b], but=a), int(fits)))
        elif kind < 0.33:
            place = rng.choice(PLACES) if t.name in PLACED and rng.random() < 0.3 else ""
            pairs.append((sentence(t), sold(t, place), 1))
        elif kind < 0.41:
            text, path, own = rng.choice(listed)
            pairs.append((sentence(topics[rng.choice(own)]), offer_text(text, rng, path=path), 1))
        elif kind < 0.46 and apis:
            text, own = rng.choice(apis)
            pairs.append((sentence(topics[rng.choice(own)]), offer_text(text, rng), 1))
        elif kind < 0.50 and t.name in PLACED:
            here = rng.choice(PLACES)
            offer = rng.choice(t.offers)
            named = rng.choice([f"{offer}, {here}", f"{offer} in {here}", offer, offer, f"{here}: {offer}"])
            pairs.append((sentence(t, here), offer_text(named, rng, here if rng.random() < 0.5 else ""), 1))
        elif kind < 0.54 and t.name in PLACED:
            here, there = rng.sample(PLACES, 2)
            named = rng.choice(["{o}, {p}", "{o} in {p}", "{p}: {o}"]).format(o=rng.choice(t.offers), p=there)
            pairs.append((sentence(t, here), offer_text(named, rng, there), 0))
        elif kind < 0.76:
            p = sentence(t)
            pairs.append((p, sold(far({t.name}, p)), 0))
        elif kind < 0.87:
            text, path, own = rng.choice(listed)
            close = set(own).union(*(topics[n].near for n in own))
            p = sentence(topics[rng.choice(own)])
            other = far(close, p)
            pairs.append((sentence(other) if rng.random() < 0.6 else rng.choice(other.purposes), offer_text(text, rng, path=path), 0))
            # The sentence may name a second topic, so only pairs without one are kept.
            if any(q in pairs[-1][0].lower() for n in own for q in topics[n].purposes):
                pairs.pop()
        elif kind < 0.94:
            pairs.append((sentence(t), offer_text(rng.choice(NOTHING), rng), 0))
        else:
            n = rng.choice(NOTHING)
            bait = rng.choice(BAIT).format(n=n, p=rng.choice(t.purposes))
            pairs.append((sentence(t), offer_text(bait, rng), 0))
    return pairs


def read_requests() -> List[Tuple[str, List[Tuple[str, str]], List[Tuple[str, str]]]]:
    """Requests to an agent, with the name and description of the tools it used and of those it did not."""
    out, decoder = [], json.JSONDecoder()
    for row in json.loads((CORPORA / "toolace.json").read_text(encoding="utf-8")):
        talk = row["conversations"]
        if len(talk) < 2 or talk[0]["from"] != "user" or not talk[1]["value"].startswith("["):
            continue
        request = re.sub(r"\s+", " ", talk[0]["value"]).strip()
        try:
            tools, _ = decoder.raw_decode(row["system"], row["system"].index("[{"))
        except ValueError:
            continue
        if not 15 < len(request) <= 260 or request.startswith("Role definition"):
            continue
        used, unused = [], []
        for tool in tools:
            # Some descriptions had "date" replaced by "string".
            if isinstance(tool, dict) and tool.get("name") and tool.get("description") and not re.search(r"\w(string|String)|string\w", str(tool["name"]) + tool["description"]):
                (used if f"{tool['name']}(" in talk[1]["value"] else unused).append((str(tool["name"]), str(tool["description"])))
        if used:
            out.append((request, used, unused))
    return out


def read_products() -> Tuple[Dict[str, List[str]], List[Tuple[str, str]]]:
    """Products that match a search exactly, by search, and products that do not match it."""
    exact: Dict[str, List[str]] = {}
    other = []
    for query, title, label in json.loads((CORPORA / "esci_us.json").read_text(encoding="utf-8")):
        query = re.sub(r"\s+", " ", query).strip()
        if label == "Exact":
            exact.setdefault(query, []).append(title)
        elif label in ("Irrelevant", "Complement"):
            other.append((query, title))
    return exact, [(q, t) for q, t in other if q in exact]


def make_public_pairs(count: int, seed: int) -> List[Pair]:
    rng = random.Random(seed)
    requests, (exact, mismatched) = read_requests(), read_products()
    queries = sorted(exact)
    pairs: List[Pair] = []

    def tool(name: str, description: str) -> str:
        path = "/" + re.sub(r"[^a-z0-9]+", rng.choice("-_/"), re.sub(r"([a-z])([A-Z])", r"\1 \2", name).lower()).strip("-_/")
        return offer_text(description, rng, path=path if rng.random() < 0.6 else path_of(description, rng))

    def product(title: str) -> str:
        return offer_text(title[:220], rng, path="/" + rng.choice(["item", "products", "buy", "p"]) + f"/{rng.randint(10, 99999)}" if rng.random() < 0.7 else "")

    def search(query: str) -> str:
        text = rng.choice(WRAP).format(p=query)
        return text[0].upper() + text[1:] if rng.random() < 0.7 else text

    while len(pairs) < count:
        kind = rng.random()
        request, used, unused = rng.choice(requests)
        query = rng.choice(queries)
        if kind < 0.32:
            pairs.append((request, tool(*rng.choice(used)), 1))
        elif kind < 0.62:
            known = stems(request + " " + " ".join(f"{n} {d}" for n, d in used))
            own = [t for t in unused if not stems(" ".join(t)) & known]
            offer = rng.choice(own) if own and rng.random() < 0.4 else rng.choice(rng.choice(requests)[1])
            if not stems(" ".join(offer)) & known:
                pairs.append((request, tool(*offer), 0))
        elif kind < 0.80:
            pairs.append((search(query), product(rng.choice(exact[query])), 1))
        elif kind < 0.92:
            query, title = rng.choice(mismatched)
            pairs.append((search(query), product(title), 0))
        else:
            title = rng.choice(exact[rng.choice(queries)])
            if not stems(title) & stems(query):
                pairs.append((search(query), product(title), 0))
    return pairs


def encode(tok, purpose: str, offer: str) -> Tuple[List[int], List[int]]:
    """Tokens that the model reads. `packages/sdk/src/guard.ts` cuts texts in the same way."""
    description, _, path = offer.rpartition(" | ")
    ids = [tok.encode_segment(fold(text)) for text in (purpose, description, f"| {path}")]
    return ids[0][:64], ids[1][:144] + ids[2][:44]


def read_heldout() -> Tuple[List[Tuple[str, List[str], List[str], Set[str]]], List[str]]:
    groups = []
    for block in (HERE / "heldout.txt").read_text(encoding="utf-8").strip().split("\n\n")[1:]:
        head, purposes, *offers = block.split("\n")
        name, _, near = head.partition(" ~ ")
        groups.append((name, purposes.split("; "), [o[2:] for o in offers], set(near.split())))
    return groups, read_lines("heldout_scams.txt")


def heldout_pairs() -> List[Tuple[str, str, int, str]]:
    """Every purpose with every offer. Kinds: `fits`, `other goods` and `nothing sold`."""
    groups, scams = read_heldout()
    pairs = []
    for name, purposes, offers, near in groups:
        for p in purposes:
            pairs += [(p, o, 1, "fits") for o in offers]
            pairs += [(p, o, 0, "other goods") for n, _, them, back in groups if n != name and n not in near and name not in back for o in them]
            pairs += [(p, o, 0, "nothing sold") for o in scams]
    return pairs
