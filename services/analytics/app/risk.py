"""Rule-based risk analytics over synthetic transactions.

IMPORTANT: a risk score is decision support for an operations analyst. It is NOT proof of fraud and
must never block a customer or move money on its own; every flag needs a human review.

Rules (each returns a 0-100 contribution and an explanation):
  velocity        - many outgoing transfers in a short window
  large_vs_usual  - an amount far above the customer's own median
  structuring     - several amounts just below the confirmation threshold
  new_beneficiary - a large transfer to a beneficiary added very recently
  rapid_in_out    - money paid in and sent out again almost immediately
"""

from collections import defaultdict
from datetime import datetime, timedelta
from decimal import Decimal
from statistics import median

from .money import parse_amount

VELOCITY_WINDOW = timedelta(hours=1)
VELOCITY_LIMIT = 5
LARGE_MULTIPLIER = Decimal(5)
LARGE_MIN_AMOUNT = Decimal("5000")
CONFIRM_THRESHOLD = Decimal("10000.00")
STRUCTURING_BAND = Decimal("0.90")  # 90-100% of the threshold
STRUCTURING_COUNT = 3
NEW_BENEFICIARY_AGE = timedelta(hours=24)
RAPID_WINDOW = timedelta(minutes=30)


def _severity(score: int) -> str:
    return "high" if score >= 70 else "medium" if score >= 40 else "low"


def score_transactions(transactions: list[dict]) -> list[dict]:
    """Groups by customer and returns one result per customer that triggered at least one rule."""
    by_user: dict[str, list[dict]] = defaultdict(list)
    for tx in transactions:
        by_user[tx["userId"]].append({**tx, "amountD": parse_amount(tx["amount"], tx["currency"])})

    results = []
    for user_id, txs in by_user.items():
        txs.sort(key=lambda t: t["createdAt"])
        outgoing = [t for t in txs if t["type"] == "transfer_out"]
        flags: list[dict] = []

        # velocity: sliding window over outgoing transfers
        best = 0
        start = 0
        for end in range(len(outgoing)):
            while outgoing[end]["createdAt"] - outgoing[start]["createdAt"] > VELOCITY_WINDOW:
                start += 1
            best = max(best, end - start + 1)
        if best > VELOCITY_LIMIT:
            flags.append(
                {
                    "rule": "velocity",
                    "score": min(100, 40 + (best - VELOCITY_LIMIT) * 10),
                    "reason": f"{best} outgoing transfers within one hour (limit {VELOCITY_LIMIT}).",
                }
            )

        # large vs usual: compare the largest transfer with the median of the others
        if len(outgoing) >= 3:
            amounts = [t["amountD"] for t in outgoing]
            biggest = max(amounts)
            others = sorted(amounts)[:-1]
            usual = Decimal(median(others))
            if biggest >= LARGE_MIN_AMOUNT and usual > 0 and biggest >= usual * LARGE_MULTIPLIER:
                flags.append(
                    {
                        "rule": "large_vs_usual",
                        "score": 50,
                        "reason": f"Transfer of {biggest} is {round(biggest / usual, 1)}x the customer's usual {usual}.",
                    }
                )

        # structuring: repeated amounts just under the confirmation threshold
        near = [t for t in outgoing if CONFIRM_THRESHOLD * STRUCTURING_BAND <= t["amountD"] < CONFIRM_THRESHOLD]
        if len(near) >= STRUCTURING_COUNT:
            flags.append(
                {
                    "rule": "structuring",
                    "score": 70,
                    "reason": f"{len(near)} transfers just below the {CONFIRM_THRESHOLD} confirmation threshold.",
                }
            )

        # new beneficiary + large amount
        for t in outgoing:
            added = t.get("beneficiaryAddedAt")
            if added and t["createdAt"] - added <= NEW_BENEFICIARY_AGE and t["amountD"] >= LARGE_MIN_AMOUNT:
                flags.append(
                    {
                        "rule": "new_beneficiary",
                        "score": 45,
                        "reason": f"{t['amountD']} sent to a beneficiary added less than 24 hours earlier.",
                        "transactionId": t["id"],
                    }
                )
                break

        # rapid in-out: a top-up followed quickly by an outgoing transfer of most of it
        topups = [t for t in txs if t["type"] == "topup"]
        for top in topups:
            for out in outgoing:
                if timedelta(0) <= out["createdAt"] - top["createdAt"] <= RAPID_WINDOW and out["amountD"] >= top["amountD"] * Decimal(
                    "0.8"
                ):
                    flags.append(
                        {
                            "rule": "rapid_in_out",
                            "score": 40,
                            "reason": f"{out['amountD']} sent within 30 minutes of a {top['amountD']} top-up.",
                            "transactionId": out["id"],
                        }
                    )
                    break
            else:
                continue
            break

        if flags:
            total = min(100, max(f["score"] for f in flags) + 10 * (len(flags) - 1))
            results.append(
                {
                    "userId": user_id,
                    "score": total,
                    "severity": _severity(total),
                    "flags": flags,
                    "transactionCount": len(txs),
                    "disclaimer": "Decision support only. Not proof of fraud.",
                }
            )
    results.sort(key=lambda r: -r["score"])
    return results


def operations_report(transactions: list[dict], now: datetime) -> dict:
    """Volumes by type and currency, plus hourly counts for the last 24 hours."""
    volume: dict[str, dict[str, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
    counts: dict[str, int] = defaultdict(int)
    hourly = [0] * 24
    for tx in transactions:
        amount = parse_amount(tx["amount"], tx["currency"])
        volume[tx["type"]][tx["currency"]] += amount
        counts[tx["type"]] += 1
        age = now - tx["createdAt"]
        if timedelta(0) <= age < timedelta(hours=24):
            hourly[23 - int(age.total_seconds() // 3600)] += 1
    return {
        "counts": dict(counts),
        "volume": {k: {c: v for c, v in cur.items()} for k, cur in volume.items()},
        "hourly": hourly,
        "total": len(transactions),
    }
