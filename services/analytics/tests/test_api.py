import time

from .conftest import make_token


def test_health_and_ready(client):
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get("/ready").status_code == 200


def test_requires_service_token(client):
    res = client.post("/v1/fees/transfer", json={"amount": "10.00"})
    assert res.status_code == 401
    assert res.json()["error"]["code"] == "UNAUTHENTICATED"


def test_rejects_expired_wrong_audience_and_wrong_scope(client):
    expired = make_token(exp=int(time.time()) - 5)
    assert (
        client.post("/v1/fees/transfer", json={"amount": "10.00"}, headers={"Authorization": f"Bearer {expired}"}).json()["error"]["code"]
        == "TOKEN_EXPIRED"
    )
    wrong_aud = make_token(aud="someone-else")
    assert client.post("/v1/fees/transfer", json={"amount": "10.00"}, headers={"Authorization": f"Bearer {wrong_aud}"}).status_code == 401
    wrong_scope = make_token(scope="read")
    assert client.post("/v1/fees/transfer", json={"amount": "10.00"}, headers={"Authorization": f"Bearer {wrong_scope}"}).status_code == 403


def test_fee_endpoint_returns_strings(client, auth):
    res = client.post("/v1/fees/transfer", json={"amount": "2005.00", "currency": "INR"}, headers=auth)
    assert res.status_code == 200
    assert res.json()["data"] == {"amount": "2005.00", "fee": "10.02", "total": "2015.02", "currency": "INR"}


def test_float_amount_is_refused(client, auth):
    res = client.post("/v1/fees/transfer", json={"amount": 10.5}, headers=auth)
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "VALIDATION_ERROR"


def test_unknown_fields_and_bad_amounts_are_refused(client, auth):
    assert client.post("/v1/fees/transfer", json={"amount": "1.00", "extra": 1}, headers=auth).status_code == 422
    res = client.post("/v1/fees/transfer", json={"amount": "1.001"}, headers=auth)
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "INVALID_AMOUNT"


def test_reconcile_endpoint(client, auth):
    body = {
        "currency": "INR",
        "provider": [{"ref": "a", "amount": "5.00", "status": "succeeded"}],
        "ledger": [{"ref": "a", "amount": "5.00", "status": "succeeded"}],
    }
    res = client.post("/v1/reconcile", json=body, headers=auth)
    assert res.json()["data"]["clean"] is True


def test_risk_endpoint_includes_disclaimer(client, auth):
    txs = [
        {
            "id": f"t{i}",
            "userId": "u",
            "type": "transfer_out",
            "amount": "9500.00",
            "currency": "INR",
            "createdAt": f"2026-11-01T1{i}:00:00Z",
        }
        for i in range(3)
    ]
    res = client.post("/v1/risk/score", json={"transactions": txs}, headers=auth)
    data = res.json()["data"]
    assert "not proof of fraud" in data["disclaimer"]
    assert data["results"][0]["flags"][0]["rule"] == "structuring"


def test_interest_and_statement_endpoints(client, auth):
    res = client.post(
        "/v1/interest/accrue", json={"annualRate": "0.0365", "start": "2026-01-01", "end": "2026-01-10", "opening": "10.00"}, headers=auth
    )
    assert res.json()["data"]["interest"] == "0.01"
    res = client.post(
        "/v1/statements/summary",
        json={
            "opening": "0.00",
            "closing": "5.00",
            "lines": [{"id": "1", "date": "2026-01-01T00:00:00Z", "direction": "credit", "amount": "5.00"}],
        },
        headers=auth,
    )
    assert res.json()["data"]["balanced"] is True


def test_request_id_is_echoed(client, auth):
    res = client.post("/v1/fees/transfer", json={"amount": "1.00"}, headers={**auth, "X-Request-Id": "abcdef123456"})
    assert res.headers["x-request-id"] == "abcdef123456"
