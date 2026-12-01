"""FinCore finance engine.

Stateless: the API sends the records to compute over and gets results back. PostgreSQL, owned by the
API, stays the single source of truth; this service never stores or moves money.
"""

import time
import uuid
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Any

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Histogram, generate_latest

from . import fees, interest, reconcile, risk, statements
from .auth import require_service_token
from .config import get_settings
from .errors import ApiError
from .logging import configure, request_id_var
from .money import fmt, parse_amount
from .schemas import FeeRequest, InterestRequest, ReconcileRequest, ReportRequest, RiskRequest, StatementRequest

REQUESTS = Histogram("finance_request_seconds", "Request duration", ["path", "status"])
COMPUTATIONS = Counter("finance_computations_total", "Computations by endpoint", ["endpoint"])
logger = configure("INFO")
state = {"ready": False}


@asynccontextmanager
async def lifespan(_: FastAPI):
    settings = get_settings()  # fail fast on bad configuration
    logger.setLevel(settings.log_level)
    state["ready"] = True
    logger.info("finance engine started")
    yield
    state["ready"] = False
    logger.info("finance engine stopping")


app = FastAPI(title="FinCore Finance Engine", version="1.0.0", lifespan=lifespan)


def jsonable(value: Any) -> Any:
    """Decimals leave as strings so no client ever parses money into a float."""
    if isinstance(value, Decimal):
        return fmt(value)
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, dict):
        return {k: jsonable(v) for k, v in value.items() if k != "amountD"}
    if isinstance(value, list | tuple):
        return [jsonable(v) for v in value]
    return value


@app.middleware("http")
async def request_context(request: Request, call_next):
    incoming = request.headers.get("x-request-id", "")
    rid = incoming if 8 <= len(incoming) <= 64 and incoming.replace("-", "").replace("_", "").isalnum() else str(uuid.uuid4())
    token = request_id_var.set(rid)
    started = time.perf_counter()
    try:
        response = await call_next(request)
    finally:
        request_id_var.reset(token)
    elapsed = time.perf_counter() - started
    response.headers["X-Request-Id"] = rid
    if request.url.path not in ("/health", "/metrics"):
        REQUESTS.labels(request.url.path, str(response.status_code)).observe(elapsed)
        request_id_var.set(rid)
        logger.info("request", extra={"path": request.url.path, "status": response.status_code, "durationMs": round(elapsed * 1000, 1)})
    return response


def _error(status: int, code: str, message: str, fields: dict | None = None) -> JSONResponse:
    body: dict = {"error": {"code": code, "message": message, "requestId": request_id_var.get()}}
    if fields:
        body["error"]["fields"] = fields
    return JSONResponse(status_code=status, content=body)


@app.exception_handler(ApiError)
async def api_error(_: Request, exc: ApiError):
    return _error(exc.status, exc.code, exc.message)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError):
    fields: dict[str, list[str]] = {}
    for err in exc.errors()[:20]:
        key = ".".join(str(p) for p in err["loc"][1:]) or "body"
        fields.setdefault(key, []).append(err["msg"])
    return _error(422, "VALIDATION_ERROR", "The payload is not valid.", fields)


@app.exception_handler(Exception)
async def unexpected(_: Request, exc: Exception):
    logger.error(f"unhandled error: {type(exc).__name__}")
    return _error(500, "INTERNAL_ERROR", "Something went wrong.")


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def ready():
    if not state["ready"]:
        return JSONResponse(status_code=503, content={"status": "not_ready"})
    return {"status": "ready"}


@app.get("/metrics")
def metrics():
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)


Caller = Annotated[str, Depends(require_service_token)]


@app.post("/v1/fees/transfer")
def transfer_fee(body: FeeRequest, _: Caller):
    COMPUTATIONS.labels("fee").inc()
    amount = parse_amount(body.amount, body.currency)
    fee = fees.transfer_fee(amount, body.currency)
    return {"data": jsonable({"amount": amount, "fee": fee, "total": amount + fee, "currency": body.currency})}


@app.post("/v1/interest/accrue")
def accrue_interest(body: InterestRequest, _: Caller):
    COMPUTATIONS.labels("interest").inc()
    changes = [(c.date, parse_amount(c.amount, body.currency, allow_negative=True)) for c in body.changes]
    balances = interest.expand_balances(body.start, body.end, changes, Decimal(body.opening), body.currency)
    result = interest.accrue(balances, Decimal(body.annualRate), body.currency)
    return {"data": jsonable({**result, "currency": body.currency, "convention": "ACT/365, round half-even once at period end"})}


@app.post("/v1/statements/summary")
def statement_summary(body: StatementRequest, _: Caller):
    COMPUTATIONS.labels("statement").inc()
    opening = parse_amount(body.opening, body.currency, allow_zero=True)
    closing = parse_amount(body.closing, body.currency, allow_zero=True) if body.closing is not None else None
    lines = [line.model_dump() for line in body.lines]
    return {"data": jsonable(statements.summarize(opening, lines, body.currency, closing))}


@app.post("/v1/reconcile")
def reconcile_records(body: ReconcileRequest, _: Caller):
    COMPUTATIONS.labels("reconcile").inc()
    result = reconcile.reconcile([r.model_dump() for r in body.provider], [r.model_dump() for r in body.ledger], body.currency)
    logger.info("reconciled", extra={"records": len(body.provider) + len(body.ledger)})
    return {"data": jsonable(result)}


@app.post("/v1/risk/score")
def risk_score(body: RiskRequest, _: Caller):
    COMPUTATIONS.labels("risk").inc()
    results = risk.score_transactions([t.model_dump() for t in body.transactions])
    return {
        "data": jsonable(
            {
                "results": results,
                "evaluated": len(body.transactions),
                "disclaimer": "Risk scores are decision support for analysts, not proof of fraud.",
            }
        )
    }


@app.post("/v1/reports/operations")
def operations_report(body: ReportRequest, _: Caller):
    COMPUTATIONS.labels("report").inc()
    now = body.now or datetime.now(UTC)
    return {"data": jsonable(risk.operations_report([t.model_dump() for t in body.transactions], now))}
