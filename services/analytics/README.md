# FinCore finance engine

Stateless FastAPI service: Decimal fee/interest/statement/reconciliation calculations and risk analytics.
`pip install -r requirements-dev.txt`, `pytest`, `python bench.py`, run with
`SERVICE_TOKEN_SECRET=... uvicorn app.main:app --port 8000`. Endpoints and rules: docs/financial-calculations.md,
docs/risk-analytics.md. Samples in `samples/`.
