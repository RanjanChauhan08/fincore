from datetime import UTC, datetime, timedelta

from app.risk import operations_report, score_transactions

T0 = datetime(2026, 11, 1, 10, 0, tzinfo=UTC)


def tx(i, amount, minutes, type_="transfer_out", user="u1", **extra):
    return {
        "id": f"t{i}",
        "userId": user,
        "type": type_,
        "amount": amount,
        "currency": "INR",
        "createdAt": T0 + timedelta(minutes=minutes),
        **extra,
    }


def rules(results, user="u1"):
    return {f["rule"] for r in results if r["userId"] == user for f in r["flags"]}


def test_quiet_customer_is_not_flagged():
    assert score_transactions([tx(1, "100.00", 0), tx(2, "120.00", 300)]) == []


def test_velocity_flag():
    results = score_transactions([tx(i, "10.00", i * 5) for i in range(7)])
    assert "velocity" in rules(results)
    assert results[0]["disclaimer"].startswith("Decision support")


def test_structuring_flag():
    results = score_transactions([tx(i, "9500.00", i * 120) for i in range(3)])
    assert "structuring" in rules(results)
    assert results[0]["severity"] in {"medium", "high"}


def test_large_vs_usual_and_new_beneficiary():
    data = [
        tx(1, "100.00", 0),
        tx(2, "120.00", 100),
        tx(3, "110.00", 200),
        tx(4, "8000.00", 300, beneficiaryAddedAt=T0 + timedelta(minutes=290)),
    ]
    found = rules(score_transactions(data))
    assert {"large_vs_usual", "new_beneficiary"} <= found


def test_rapid_in_out():
    data = [tx(1, "5000.00", 0, type_="topup"), tx(2, "4500.00", 10)]
    assert "rapid_in_out" in rules(score_transactions(data))


def test_users_scored_separately():
    data = [tx(i, "10.00", i, user="busy") for i in range(8)] + [tx(99, "10.00", 0, user="calm")]
    results = score_transactions(data)
    assert {r["userId"] for r in results} == {"busy"}


def test_operations_report_counts_and_hourly_buckets():
    now = T0 + timedelta(hours=2)
    report = operations_report([tx(1, "10.00", 0), tx(2, "5.50", 90, type_="topup")], now)
    assert report["counts"] == {"transfer_out": 1, "topup": 1}
    assert str(report["volume"]["topup"]["INR"]) == "5.50"
    assert sum(report["hourly"]) == 2
