"""Transfer fee schedule. The Node API implements the same rule in integer minor units; both are
checked against fixtures/fee-vectors.json so the two can never drift apart silently.

Rule: transfers up to the free threshold cost nothing. Above it the fee is FEE_BPS basis points of
the amount, rounded half-even to the minor unit, then clamped to [MIN_FEE, MAX_FEE].
"""

from dataclasses import dataclass
from decimal import Decimal

from .money import parse_amount, precise, round_money


@dataclass(frozen=True)
class FeeSchedule:
    free_up_to: Decimal = Decimal("1000.00")
    bps: int = 50  # 0.50 %
    min_fee: Decimal = Decimal("5.00")
    max_fee: Decimal = Decimal("250.00")


DEFAULT_SCHEDULE = FeeSchedule()


def transfer_fee(amount: Decimal, currency: str, schedule: FeeSchedule = DEFAULT_SCHEDULE) -> Decimal:
    amount = parse_amount(amount, currency)
    if amount <= schedule.free_up_to:
        return round_money(Decimal(0), currency)
    with precise():
        raw = amount * Decimal(schedule.bps) / Decimal(10_000)
    fee = round_money(raw, currency)
    return min(max(fee, schedule.min_fee), schedule.max_fee)
