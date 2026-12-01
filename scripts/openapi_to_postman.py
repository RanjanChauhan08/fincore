"""Builds docs/api/fincore.postman_collection.json from apps/api/openapi.yaml.

Run from the repository root: python scripts/openapi_to_postman.py
"Sign in (run first)" stores the token (or, for staff, the MFA challenge) for every other request.
"""

import json
import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
spec = yaml.safe_load((ROOT / "apps/api/openapi.yaml").read_text(encoding="utf-8"))
KNOWN_VARS = {"walletId", "transferId", "intentId", "disputeId", "beneficiaryId"}

EXAMPLE_BODIES = {
    ("post", "/auth/login"): {"email": "asha@fincore.test", "password": "Password123!"},
    ("post", "/auth/mfa/verify"): {"challengeId": "{{challengeId}}", "code": "{{devCode}}"},
    ("post", "/auth/refresh"): {"refreshToken": "{{refreshToken}}"},
    ("post", "/auth/reauth"): {"password": "Password123!"},
    ("post", "/wallets"): {"currency": "INR", "name": "Savings"},
    ("post", "/beneficiaries"): {"accountNumber": "FC1000000003", "nickname": "Ravi"},
    ("post", "/transfers/quote"): {"amount": "2005.00", "currency": "INR"},
    ("post", "/transfers"): {"fromWalletId": "{{walletId}}", "beneficiaryId": "{{beneficiaryId}}", "amount": "250.00", "note": "Lunch"},
    ("post", "/transfers/{transferId}/confirm"): {"code": "{{devCode}}"},
    ("post", "/transfers/{transferId}/reverse"): {"reason": "Sent in error (demo)"},
    ("post", "/payment-intents"): {"walletId": "{{walletId}}", "amount": "500.00"},
    ("post", "/payment-intents/{intentId}/confirm"): {"testCard": "4242424242424242"},
    ("post", "/payment-intents/{intentId}/refunds"): {"amount": "100.00", "reason": "Customer request"},
    ("post", "/disputes"): {"transferId": "{{transferId}}", "reason": "unauthorized", "description": "I do not recognise this payment."},
    ("post", "/disputes/{disputeId}/review"): {"version": 1},
    ("post", "/disputes/{disputeId}/resolve"): {"version": 2, "outcome": "customer", "note": "Upheld after review."},
    ("post", "/ops/risk/scan"): {"hours": 24},
    ("post", "/ops/settlements"): {"currency": "INR", "simulateFailure": False},
    ("post", "/ops/reconciliation/runs"): {"currency": "INR"},
}
IDEMPOTENT = {("post", "/transfers"), ("post", "/payment-intents"), ("post", "/payment-intents/{intentId}/refunds")}

SIGN_IN_SCRIPT = [
    "pm.test('signed in', () => pm.response.to.have.status(200));",
    "const d = pm.response.json().data;",
    "if (d.mfaRequired) { pm.collectionVariables.set('challengeId', d.challengeId); pm.collectionVariables.set('devCode', d.devCode || ''); }",
    "else { pm.collectionVariables.set('accessToken', d.accessToken); pm.collectionVariables.set('refreshToken', d.refreshToken); }",
]
REFRESH_SCRIPT = [
    "if (pm.response.code === 200) {",
    "  const d = pm.response.json().data;",
    "  pm.collectionVariables.set('accessToken', d.accessToken);",
    "  pm.collectionVariables.set('refreshToken', d.refreshToken);",
    "}",
]
SHAPE_SCRIPT = [
    "pm.test('has a request id', () => pm.expect(pm.response.headers.get('X-Request-Id')).to.be.ok);",
    "if (pm.response.code >= 400 && (pm.response.headers.get('Content-Type') || '').includes('json')) {",
    "  pm.test('error has the standard shape', () => {",
    "    const e = pm.response.json().error;",
    "    pm.expect(e.code).to.be.a('string');",
    "    pm.expect(e.message).to.be.a('string');",
    "  });",
    "}",
]


def to_postman_path(template: str) -> tuple[str, list[str], list[dict]]:
    variables = []
    segments = []
    for seg in template.strip("/").split("/"):
        m = re.fullmatch(r"\{(\w+)\}", seg)
        if m:
            name = m.group(1)
            segments.append(f":{name}")
            value = "{{%s}}" % name if name in KNOWN_VARS else ""
            variables.append({"key": name, "value": value})
        else:
            segments.append(seg)
    return "{{baseUrl}}/" + "/".join(segments), ["{{baseUrl}}", *segments], variables


folders: dict[str, list] = {}
for template, ops in spec["paths"].items():
    for method in ("get", "post", "patch", "delete"):
        op = ops.get(method)
        if not op:
            continue
        raw, path, variables = to_postman_path(template)
        request: dict = {"method": method.upper(), "header": [], "url": {"raw": raw, "host": [path[0]], "path": path[1:], "variable": variables}}
        name = op.get("summary", f"{method.upper()} {template}")
        item: dict = {"name": name, "request": request}
        body = EXAMPLE_BODIES.get((method, template))
        if body is not None:
            request["header"].append({"key": "Content-Type", "value": "application/json"})
            request["body"] = {"mode": "raw", "raw": json.dumps(body, indent=2), "options": {"raw": {"language": "json"}}}
        if (method, template) in IDEMPOTENT:
            request["header"].append({"key": "Idempotency-Key", "value": "{{$guid}}"})
        if op.get("security") == []:
            request["auth"] = {"type": "noauth"}
        if (method, template) == ("post", "/auth/login"):
            item["name"] = "Sign in (run first)"
            item["event"] = [{"listen": "test", "script": {"type": "text/javascript", "exec": SIGN_IN_SCRIPT}}]
        if (method, template) == ("post", "/auth/mfa/verify"):
            item["event"] = [{"listen": "test", "script": {"type": "text/javascript", "exec": REFRESH_SCRIPT}}]
        if (method, template) == ("post", "/auth/refresh"):
            item["event"] = [{"listen": "test", "script": {"type": "text/javascript", "exec": REFRESH_SCRIPT}}]
        folders.setdefault(op.get("tags", ["Other"])[0], []).append(item)

collection = {
    "info": {
        "name": "FinCore API (simulated funds)",
        "description": "Generated from apps/api/openapi.yaml by scripts/openapi_to_postman.py. Run 'Sign in (run first)'. Staff accounts then need 'Sign in (step 2)', which uses the saved challengeId and devCode. Set walletId, beneficiaryId, transferId and intentId from list responses. Idempotency-Key headers use a fresh {{$guid}} per send; reuse a fixed value to see a replay.",
        "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    "auth": {"type": "bearer", "bearer": [{"key": "token", "value": "{{accessToken}}", "type": "string"}]},
    "event": [{"listen": "test", "script": {"type": "text/javascript", "exec": SHAPE_SCRIPT}}],
    "variable": [{"key": k, "value": v} for k, v in [("baseUrl", "http://localhost:4000/api/v1"), ("accessToken", ""), ("refreshToken", ""), ("challengeId", ""), ("devCode", ""), ("walletId", ""), ("beneficiaryId", ""), ("transferId", ""), ("intentId", ""), ("disputeId", "")]],
    "item": [{"name": tag, "item": items} for tag, items in folders.items()],
}
out = ROOT / "docs/api/fincore.postman_collection.json"
out.write_text(json.dumps(collection, indent=2) + "\n", encoding="utf-8")
print(f"wrote {out.relative_to(ROOT)}: {sum(len(f['item']) for f in collection['item'])} requests in {len(folders)} folders")
