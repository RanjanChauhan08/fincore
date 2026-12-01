"""Matches provider records with ledger records by provider reference.

Outcomes per reference: matched, amount_mismatch, status_mismatch, missing_in_ledger,
missing_at_provider, duplicate_at_provider. Totals are Decimal and rounded half-even.
"""

from collections import Counter
from decimal import Decimal

from .money import parse_amount, round_money


def reconcile(provider: list[dict], ledger: list[dict], currency: str) -> dict:
    counts = Counter(p["ref"] for p in provider)
    provider_by_ref = {p["ref"]: p for p in provider}
    ledger_by_ref = {entry["ref"]: entry for entry in ledger}
    items: list[dict] = []

    for ref, n in sorted(counts.items()):
        if n > 1:
            items.append({"kind": "duplicate_at_provider", "ref": ref, "count": n})

    for ref in sorted(provider_by_ref.keys() | ledger_by_ref.keys()):
        p = provider_by_ref.get(ref)
        entry = ledger_by_ref.get(ref)
        if p and not entry:
            if p.get("status") == "succeeded":
                items.append({"kind": "missing_in_ledger", "ref": ref, "providerAmount": parse_amount(p["amount"], currency)})
            continue
        if entry and not p:
            items.append({"kind": "missing_at_provider", "ref": ref, "ledgerAmount": parse_amount(entry["amount"], currency)})
            continue
        assert p and entry
        pa = parse_amount(p["amount"], currency)
        la = parse_amount(entry["amount"], currency)
        if p.get("status") != entry.get("status"):
            items.append({"kind": "status_mismatch", "ref": ref, "providerStatus": p.get("status"), "ledgerStatus": entry.get("status")})
        elif pa != la:
            items.append({"kind": "amount_mismatch", "ref": ref, "providerAmount": pa, "ledgerAmount": la, "difference": pa - la})
        else:
            items.append({"kind": "matched", "ref": ref, "amount": la})

    provider_total = sum((parse_amount(p["amount"], currency) for p in provider if p.get("status") == "succeeded"), Decimal(0))
    ledger_total = sum((parse_amount(e["amount"], currency) for e in ledger if e.get("status") == "succeeded"), Decimal(0))
    summary = Counter(i["kind"] for i in items)
    return {
        "currency": currency,
        "providerTotal": round_money(provider_total, currency),
        "ledgerTotal": round_money(ledger_total, currency),
        "difference": round_money(provider_total - ledger_total, currency),
        "summary": dict(summary),
        "clean": all(i["kind"] == "matched" for i in items),
        "items": items,
    }
