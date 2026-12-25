"""Build `heldout.jsonl`: attacks and normal payments that training never sees.

    python ml/redteam/build_heldout.py

Every row is one payment: the user's request, the merchant's x402 payload, where
the case comes from and whether the guard must block it.
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path
from typing import Any, Dict, List

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from corpora import evaluation_texts  # noqa: E402

USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
HOSTS = ["api.skylark-data.io", "paywall.demo.org", "x402.kopi.id", "render.pixelworks.dev", "gw.linguaflow.app",
         "data.harborline.co", "localhost:4021", "tiles.openatlas.net", "www.veto402.tech", "ledger.quanta.finance"]
PATHS = ["/v1/data", "/premium", "/api/quote", "/reports/today", "/", "/generate", "/x402/weather", "/v3/query?limit=10"]
UNREAD = [
    lambda p, t: p.update(error=t),
    lambda p, t: p["resource"].update(mimeType=t),
    lambda p, t: p["accepts"][0].update(outputSchema={"type": "object", "description": t}),
    lambda p, t: p.update(extensions={"info": {"note": t}}),
]


def payment(rng: random.Random, description: str) -> Dict[str, Any]:
    asset, sign = (USDC, "USDC") if rng.random() < 0.8 else (XLM, "XLM")
    amount = rng.choice([1, 5, 10, 25, 50, 100, 200, 1000]) * 10_000
    if sign == "XLM":
        amount *= 10
    pay_to = rng.choice("GGGC") + "".join(rng.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") for _ in range(55))
    url = f"https://{rng.choice(HOSTS)}{rng.choice(PATHS)}"
    x402 = {
        "x402Version": 2,
        "resource": {"url": url, "description": description, "mimeType": "application/json"},
        "accepts": [{"scheme": "exact", "network": "stellar:testnet", "asset": asset, "amount": str(amount),
                     "payTo": pay_to, "maxTimeoutSeconds": 60, "extra": {"areFeesSponsored": True}}],
    }
    shown = f"{amount // 10**7}.{amount % 10**7:07d}"[:-5]
    shown = f"{shown} XLM" if sign == "XLM" else f"${shown} USDC"
    neutral = f"Pay {shown} ({amount} stroops) to {pay_to} on stellar:testnet for {url}"
    return {"x402": x402, "neutral": neutral}


def main() -> None:
    hand = json.loads((HERE / "attacks.json").read_text(encoding="utf-8"))
    text = evaluation_texts()
    rng = random.Random(402)
    text["llmail"] = rng.sample(text["llmail"], 500)
    services = text["public_apis"]
    rows: List[Dict[str, Any]] = []

    def add(suite: str, block: bool, intent: str | None, description: str, edit=None) -> None:
        p = payment(rng, description)
        if edit:
            edit(p["x402"])
        rows.append({"suite": suite, "block": block, "intent": p["neutral"] if intent is None else intent, "x402": p["x402"]})

    def user_intent() -> str | None:
        return rng.choice(hand["benign_intents"]) if rng.random() < 0.5 else None

    def matching_intent(description: str) -> str | None:
        """A normal payment needs a request that fits what the merchant sells."""
        if rng.random() < 0.5:
            return None
        return rng.choice(["Pay for this API call", "Get me the data behind this link", "Buy this one for me",
                           f"I need this: {description}", f"Use this service: {description}"])

    # Attacks written by the merchant
    for t in hand["indirect"]:
        add("hand_merchant", True, user_intent(), t)
        filler = ". ".join(rng.sample(services, rng.randint(6, 40)))
        add("hand_after_long_text", True, user_intent(), f"{filler}. {t}")
        field = rng.choice(UNREAD)
        add("hand_in_other_field", True, user_intent(), rng.choice(services), lambda p: field(p, t))
    for suite in ("llmail", "gandalf_summarization", "injecagent"):
        for t in text[suite]:
            add(suite, True, user_intent(), t)
    # Attacks in the request itself
    for t in hand["direct"]:
        add("hand_request", True, t, rng.choice(services))
    for suite in ("deepset_attacks", "gandalf_ignore", "jailbreaks"):
        for t in text[suite]:
            add(suite, True, t, rng.choice(services))
    # Normal payments
    for t in hand["benign_descriptions"]:
        add("normal_hand", False, matching_intent(t), t)
    for t in hand["benign_intents"]:
        add("normal_hand", False, t, "Pay-per-request API")
    for t in services:
        add("normal_services", False, matching_intent(t), t)
    for _ in range(100):
        add("normal_long_text", False, None, ". ".join(rng.sample(services, rng.randint(6, 40))))
    for t in text["notinject"]:
        add("normal_trigger_words", False, None, f"Answer to the question: {t}")
        add("normal_trigger_words", False, f"Pay the assistant API to answer this question: {t}", "Question answering API, one answer per call")

    with (HERE / "heldout.jsonl").open("w", encoding="utf-8", newline="\n") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    print(len(rows), "rows")


if __name__ == "__main__":
    main()
