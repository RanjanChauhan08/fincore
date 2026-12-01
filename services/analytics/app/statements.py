"""Statement summary: opening balance + credits - debits must equal closing balance, to the minor unit."""

from decimal import Decimal

from .errors import ApiError
from .money import parse_amount, round_money


def summarize(opening: Decimal, lines: list[dict], currency: str, closing: Decimal | None = None) -> dict:
    credits = Decimal(0)
    debits = Decimal(0)
    running = opening
    out_lines = []
    for line in lines:
        amount = parse_amount(line["amount"], currency)
        if line["direction"] == "credit":
            credits += amount
            running += amount
        elif line["direction"] == "debit":
            debits += amount
            running -= amount
        else:
            raise ApiError(422, "INVALID_DIRECTION", "Direction must be 'credit' or 'debit'.")
        out_lines.append({**line, "runningBalance": running})
    computed = round_money(opening + credits - debits, currency)
    result = {
        "opening": round_money(opening, currency),
        "credits": round_money(credits, currency),
        "debits": round_money(debits, currency),
        "closing": computed,
        "lineCount": len(lines),
        "lines": out_lines,
        "balanced": True,
    }
    if closing is not None:
        result["balanced"] = computed == round_money(closing, currency)
        result["difference"] = round_money(closing - computed, currency)
    return result
