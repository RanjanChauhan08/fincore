"""Simple daily interest on wallet balances (simulated savings feature).

Convention: ACT/365 day count. Interest for each day is computed at full precision from that day's
closing balance and summed; the total is rounded half-even once at the end. Rounding every day
instead would lose or gain up to half a minor unit per day, which over a year is material.
"""

from datetime import date, timedelta
from decimal import Decimal

from .errors import ApiError
from .money import parse_amount, precise, round_money

DAYS_IN_YEAR = Decimal(365)


def accrue(daily_balances: dict[date, Decimal], annual_rate: Decimal, currency: str) -> dict:
    if annual_rate < 0 or annual_rate > Decimal("0.5"):
        raise ApiError(422, "INVALID_RATE", "Annual rate must be between 0 and 0.5 (50%).")
    total = Decimal(0)
    with precise():
        for balance in daily_balances.values():
            if balance > 0:  # no interest on zero balances; wallets cannot be negative
                total += balance * annual_rate / DAYS_IN_YEAR
    return {"interest": round_money(total, currency), "unrounded": total, "days": len(daily_balances)}


def expand_balances(start: date, end: date, changes: list[tuple[date, Decimal]], opening: Decimal, currency: str) -> dict[date, Decimal]:
    """Turns an opening balance and dated net changes into a closing balance for every day in [start, end]."""
    if end < start:
        raise ApiError(422, "INVALID_PERIOD", "The period end must not be before its start.")
    if (end - start).days > 366:
        raise ApiError(422, "INVALID_PERIOD", "The period can be at most 366 days.")
    by_day: dict[date, Decimal] = {}
    for day, delta in changes:
        by_day[day] = by_day.get(day, Decimal(0)) + delta
    balances: dict[date, Decimal] = {}
    running = parse_amount(opening, currency, allow_zero=True)
    day = start
    while day <= end:
        running += by_day.get(day, Decimal(0))
        balances[day] = running
        day += timedelta(days=1)
    return balances
