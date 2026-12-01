import json
from decimal import Decimal
from pathlib import Path

import pytest

from app.errors import ApiError
from app.fees import transfer_fee
from app.money import from_minor, parse_amount, round_money, to_minor

VECTORS = json.loads((Path(__file__).parents[3] / "fixtures" / "fee-vectors.json").read_text())


@pytest.mark.parametrize("vector", VECTORS["vectors"], ids=lambda v: v["amount"])
def test_fee_matches_shared_vectors(vector):
    assert str(transfer_fee(Decimal(vector["amount"]), "INR")) == vector["fee"]


def test_half_even_rounding_boundaries():
    assert round_money(Decimal("0.005"), "INR") == Decimal("0.00")  # tie -> even (0)
    assert round_money(Decimal("0.015"), "INR") == Decimal("0.02")  # tie -> even (2)
    assert round_money(Decimal("0.025"), "INR") == Decimal("0.02")
    assert round_money(Decimal("0.0250001"), "INR") == Decimal("0.03")  # not a tie
    assert round_money(Decimal("2.5"), "JPY") == Decimal("2")


def test_float_would_have_been_wrong_but_decimal_is_exact():
    # 0.1 + 0.2 in binary floating point is 0.30000000000000004
    assert 0.1 + 0.2 != 0.3
    assert parse_amount("0.10", "INR") + parse_amount("0.20", "INR") == Decimal("0.30")


def test_minor_unit_round_trip():
    assert to_minor(Decimal("1250.50"), "INR") == 125050
    assert from_minor(125050, "INR") == Decimal("1250.50")
    assert to_minor(Decimal("1250"), "JPY") == 1250


@pytest.mark.parametrize(
    "bad, code",
    [
        (0.1, "INVALID_AMOUNT"),
        ("abc", "INVALID_AMOUNT"),
        ("1.234", "INVALID_AMOUNT"),
        ("-5", "INVALID_AMOUNT"),
        ("0", "INVALID_AMOUNT"),
        ("NaN", "INVALID_AMOUNT"),
        ("2000000000", "INVALID_AMOUNT"),
    ],
)
def test_invalid_amounts_are_rejected(bad, code):
    with pytest.raises(ApiError) as exc:
        parse_amount(bad, "INR")
    assert exc.value.code == code


def test_unknown_currency_rejected():
    with pytest.raises(ApiError) as exc:
        parse_amount("1.00", "XYZ")
    assert exc.value.code == "UNSUPPORTED_CURRENCY"
