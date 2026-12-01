from datetime import date
from decimal import Decimal

import pytest

from app.errors import ApiError
from app.interest import accrue, expand_balances
from app.reconcile import reconcile
from app.statements import summarize


def test_interest_rounds_once_at_the_end():
    # 100.00 at 3.65% for 1 day = 0.01 exactly; 10 days of 10.00 at 3.65% = 0.001/day -> 0.01 total.
    balances = expand_balances(date(2026, 1, 1), date(2026, 1, 10), [], Decimal("10.00"), "INR")
    result = accrue(balances, Decimal("0.0365"), "INR")
    assert result["days"] == 10
    assert result["interest"] == Decimal("0.01")  # daily rounding would have produced 0.00


def test_interest_follows_balance_changes():
    balances = expand_balances(date(2026, 1, 1), date(2026, 1, 31), [(date(2026, 1, 16), Decimal("1000.00"))], Decimal("1000.00"), "INR")
    assert balances[date(2026, 1, 15)] == Decimal("1000.00")
    assert balances[date(2026, 1, 16)] == Decimal("2000.00")
    result = accrue(balances, Decimal("0.05"), "INR")
    # 15 days * 1000 + 16 days * 2000 = 47000 balance-days * 0.05 / 365 = 6.438...
    assert result["interest"] == Decimal("6.44")


def test_interest_rejects_bad_rate_and_period():
    with pytest.raises(ApiError):
        accrue({}, Decimal("0.9"), "INR")
    with pytest.raises(ApiError):
        expand_balances(date(2026, 2, 1), date(2026, 1, 1), [], Decimal("0"), "INR")
    with pytest.raises(ApiError):
        expand_balances(date(2025, 1, 1), date(2026, 6, 1), [], Decimal("0"), "INR")


def test_statement_balances_to_the_minor_unit():
    lines = [
        {"id": "1", "direction": "credit", "amount": "1000.00"},
        {"id": "2", "direction": "debit", "amount": "250.10"},
        {"id": "3", "direction": "debit", "amount": "0.01"},
    ]
    result = summarize(Decimal("10.00"), lines, "INR", closing=Decimal("759.89"))
    assert result["closing"] == Decimal("759.89")
    assert result["balanced"] is True
    assert result["lines"][-1]["runningBalance"] == Decimal("759.89")


def test_statement_detects_a_difference():
    result = summarize(Decimal("0"), [{"id": "1", "direction": "credit", "amount": "5.00"}], "INR", closing=Decimal("5.01"))
    assert result["balanced"] is False
    assert result["difference"] == Decimal("0.01")


def test_reconcile_classifies_every_case():
    provider = [
        {"ref": "pi_1", "amount": "100.00", "status": "succeeded"},
        {"ref": "pi_2", "amount": "50.00", "status": "succeeded"},
        {"ref": "pi_3", "amount": "75.00", "status": "succeeded"},
        {"ref": "pi_4", "amount": "20.00", "status": "failed"},
        {"ref": "pi_5", "amount": "10.00", "status": "succeeded"},
        {"ref": "pi_5", "amount": "10.00", "status": "succeeded"},
    ]
    ledger = [
        {"ref": "pi_1", "amount": "100.00", "status": "succeeded"},
        {"ref": "pi_2", "amount": "49.99", "status": "succeeded"},
        {"ref": "pi_4", "amount": "20.00", "status": "succeeded"},
        {"ref": "pi_5", "amount": "10.00", "status": "succeeded"},
        {"ref": "pi_9", "amount": "5.00", "status": "succeeded"},
    ]
    result = reconcile(provider, ledger, "INR")
    kinds = {(i["kind"], i["ref"]) for i in result["items"]}
    assert ("matched", "pi_1") in kinds
    assert ("amount_mismatch", "pi_2") in kinds
    assert ("missing_in_ledger", "pi_3") in kinds
    assert ("status_mismatch", "pi_4") in kinds
    assert ("duplicate_at_provider", "pi_5") in kinds
    assert ("missing_at_provider", "pi_9") in kinds
    assert result["clean"] is False


def test_reconcile_clean_run():
    records = [{"ref": "pi_1", "amount": "1.00", "status": "succeeded"}]
    result = reconcile(records, records, "INR")
    assert result["clean"] is True
    assert result["difference"] == Decimal("0.00")
