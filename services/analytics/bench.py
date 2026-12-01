"""Correctness and performance benchmark for the Decimal calculations.

Run: python bench.py
1. Correctness: sums one million 0.10 fees with Decimal and with float and shows the float drift.
2. Performance: times fee calculation and a 50,000-record reconciliation.
"""

import time
from decimal import Decimal

from app.fees import transfer_fee
from app.reconcile import reconcile

N = 1_000_000
float_total = 0.0
decimal_total = Decimal(0)
for _ in range(N):
    float_total += 0.10
    decimal_total += Decimal("0.10")
print(f"correctness: {N:,} x 0.10 -> float {float_total!r} (drift {float_total - 100000:.10f}), Decimal {decimal_total}")

started = time.perf_counter()
for i in range(100_000):
    transfer_fee(Decimal(1000 + i % 90_000), "INR")
elapsed = time.perf_counter() - started
print(f"performance: 100,000 fee calculations in {elapsed:.2f}s ({100_000 / elapsed:,.0f}/s)")

records = [{"ref": f"pi_{i}", "amount": f"{1 + i % 5000}.{i % 100:02d}", "status": "succeeded"} for i in range(1, 50_001)]
started = time.perf_counter()
result = reconcile(records, records, "INR")
elapsed = time.perf_counter() - started
print(f"performance: reconciled 50,000 + 50,000 records in {elapsed:.2f}s, clean={result['clean']}")
