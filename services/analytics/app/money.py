"""Money helpers. Every amount is a Decimal; binary floats are rejected at the boundary.

Rounding rule (documented in docs/financial-calculations.md): results are quantized to the currency's
minor unit with ROUND_HALF_EVEN (banker's rounding), which removes the upward bias that
ROUND_HALF_UP builds up over many postings. Intermediate values keep full precision and are rounded
once, at the end of each calculation.
"""

from decimal import ROUND_HALF_EVEN, Context, Decimal, InvalidOperation, localcontext

from .errors import ApiError

# Minor units per currency. Only currencies listed here are accepted.
MINOR_UNITS: dict[str, int] = {"INR": 2, "USD": 2, "JPY": 0}
MAX_AMOUNT = Decimal("1000000000")  # 1 billion: a sanity cap for simulated data
CALC_CONTEXT = Context(prec=34, rounding=ROUND_HALF_EVEN)  # IEEE decimal128 precision


def exponent(currency: str) -> Decimal:
    if currency not in MINOR_UNITS:
        raise ApiError(422, "UNSUPPORTED_CURRENCY", f"Currency {currency} is not supported.")
    return Decimal(1).scaleb(-MINOR_UNITS[currency])


def parse_amount(value: object, currency: str, *, allow_zero: bool = False, allow_negative: bool = False) -> Decimal:
    """Parses a decimal string such as "1250.50". Floats are refused because they are already inexact."""
    if isinstance(value, float) or isinstance(value, bool):
        raise ApiError(422, "INVALID_AMOUNT", "Amounts must be sent as decimal strings, not floating-point numbers.")
    try:
        amount = Decimal(str(value).strip())
    except (InvalidOperation, ValueError) as exc:
        raise ApiError(422, "INVALID_AMOUNT", f"'{value}' is not a valid amount.") from exc
    if not amount.is_finite():
        raise ApiError(422, "INVALID_AMOUNT", "Amounts must be finite.")
    if amount != amount.quantize(exponent(currency)):
        raise ApiError(422, "INVALID_AMOUNT", f"{currency} amounts allow at most {MINOR_UNITS[currency]} decimal places.")
    if amount < 0 and not allow_negative:
        raise ApiError(422, "INVALID_AMOUNT", "Amounts cannot be negative.")
    if amount == 0 and not allow_zero:
        raise ApiError(422, "INVALID_AMOUNT", "Amounts must be greater than zero.")
    if abs(amount) > MAX_AMOUNT:
        raise ApiError(422, "INVALID_AMOUNT", "Amount is too large.")
    return amount


def round_money(value: Decimal, currency: str) -> Decimal:
    return value.quantize(exponent(currency), rounding=ROUND_HALF_EVEN, context=CALC_CONTEXT)


def to_minor(value: Decimal, currency: str) -> int:
    return int(round_money(value, currency).scaleb(MINOR_UNITS[currency]))


def from_minor(minor: int, currency: str) -> Decimal:
    return Decimal(minor).scaleb(-MINOR_UNITS[currency]).quantize(exponent(currency))


def fmt(value: Decimal) -> str:
    """Decimal to a plain string (never scientific notation)."""
    return format(value, "f")


def precise():
    """Context manager for intermediate maths at decimal128 precision."""
    ctx = localcontext(CALC_CONTEXT)
    return ctx
