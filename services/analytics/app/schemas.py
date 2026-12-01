"""Request models. Amounts are strings so they reach Decimal without passing through a float."""

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Currency = Literal["INR", "USD", "JPY"]
AmountStr = Field(pattern=r"^-?\d{1,12}(\.\d{1,4})?$", description="Decimal string, e.g. '1250.50'")


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class FeeRequest(Strict):
    amount: str = AmountStr
    currency: Currency = "INR"


class BalanceChange(Strict):
    date: date
    amount: str = AmountStr


class InterestRequest(Strict):
    currency: Currency = "INR"
    annualRate: str = Field(pattern=r"^\d(\.\d{1,6})?$")
    start: date
    end: date
    opening: str = AmountStr
    changes: list[BalanceChange] = Field(default_factory=list, max_length=10_000)


class StatementLine(Strict):
    id: str = Field(max_length=64)
    date: datetime
    direction: Literal["credit", "debit"]
    amount: str = AmountStr
    description: str | None = Field(default=None, max_length=200)


class StatementRequest(Strict):
    currency: Currency = "INR"
    opening: str = AmountStr
    closing: str | None = AmountStr
    lines: list[StatementLine] = Field(max_length=20_000)


class ReconRecord(Strict):
    ref: str = Field(min_length=1, max_length=100)
    amount: str = AmountStr
    status: Literal["succeeded", "failed", "processing", "refunded", "pending"]


class ReconcileRequest(Strict):
    currency: Currency = "INR"
    provider: list[ReconRecord] = Field(max_length=50_000)
    ledger: list[ReconRecord] = Field(max_length=50_000)


class RiskTransaction(Strict):
    id: str = Field(max_length=64)
    userId: str = Field(max_length=64)
    type: Literal["transfer_out", "transfer_in", "topup", "refund"]
    amount: str = AmountStr
    currency: Currency
    createdAt: datetime
    beneficiaryAddedAt: datetime | None = None


class RiskRequest(Strict):
    transactions: list[RiskTransaction] = Field(max_length=50_000)


class ReportRequest(Strict):
    transactions: list[RiskTransaction] = Field(max_length=50_000)
    now: datetime | None = None
