# FluxPay × Python / FastAPI

Full worked example using [`fluxpay-py`](../../clients/fluxpay-py/README.md)
(async `httpx` client + a FastAPI webhook dependency).

- Install: `pip install fluxpay-py` (published) or, from the monorepo,
  `pip install -e ./clients/fluxpay-py` — add `[fastapi]` if you want the
  `FastAPIWebhook` dependency helper.
- Environment: `FLUXPAY_API_KEY`, `FLUXPAY_API_SECRET`, `FLUXPAY_BASE_URL`,
  `FLUXPAY_WEBHOOK_SECRET`.

> Keep keys server-side only. `fluxpay-py` is async; in a FastAPI app call it
> directly from async handlers. For sync codebases run it via `asyncio.run(...)`
> or an event loop bridge.

## 1. Initiate a payment (STK push)

```python
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from fluxpay import FluxClient, FluxConfig

app = FastAPI(title="My FastAPI app")

FLUX_CONFIG = FluxConfig(
    api_key=os.environ["FLUXPAY_API_KEY"],
    api_secret=os.environ["FLUXPAY_API_SECRET"],
    base_url=os.environ.get("FLUXPAY_BASE_URL", "https://fluxpay-backend.onrender.com"),
)


class PayRequest(BaseModel):
    phone_number: str = Field(min_length=10, description="e.g. 254708374149")
    amount: float


@app.post("/orders/{order_id}/pay")
async def pay(order_id: str, body: PayRequest):
    async with FluxClient(FLUX_CONFIG) as fp:
        try:
            result = await fp.initiate_payment(
                amount=body.amount,
                phone_number=body.phone_number,
                reference=f"EDU-{order_id}",   # visible on the customer's M-Pesa SMS
                description="Term 1 fees",
                idempotency_key=f"order-{order_id}-initiate",  # retries won't double-charge
            )
        except FluxPayError as e:  # e.status_code, e.detail
            return JSONResponse({"detail": e.detail or str(e)}, status_code=502)

    data = result["data"]
    # Persist data["checkoutRequestId"] against order_id for reconciliation.
    return {"success": True, "data": data}
```

## 2. Receive the webhook (`FastAPIWebhook`)

```python
from fluxpay import FastAPIWebhook

WEBHOOK_SECRET = os.environ["FLUXPAY_WEBHOOK_SECRET"]


@app.post("/webhooks/fluxpay", dependencies=[Depends(FastAPIWebhook.verify(WEBHOOK_SECRET))])
async def on_webhook(payload: dict):
    # Signature already verified — payload == {"event", "timestamp", "data"}
    event = payload["event"]
    data = payload["data"]

    if event == "payment.success":
        # 1. Look up your order by data["reference"] or data["checkoutRequestId"].
        # 2. Make fulfillment idempotent — skip if already PAID (FluxPay
        #    retries timed-out deliveries and supports manual replay).
        await fulfill_order(data)
    elif event == "payment.failed":
        await mark_order_failed(data)  # data["failureReason"] explains why

    return {"ok": True}
```

`FastAPIWebhook.verify(secret)` captures the **raw body** before FastAPI parses
JSON, computes `HMAC-SHA256(secret, raw_body)` and compares it against the
`X-Webhook-Signature` header — returning `401` on mismatch. If you prefer to
handle raw bytes yourself:

```python
@app.post("/webhooks/fluxpay/raw")
async def on_webhook_raw(request: Request):
    raw = await request.body()   # exact bytes — do NOT parse before verifying
    signature = request.headers.get("x-webhook-signature", "")
    if not await run_in_threadpool(
        verify_webhook_signature, raw, signature, WEBHOOK_SECRET
    ):
        raise HTTPException(status_code=401, detail="Invalid webhook signature")
    return JSONResponse({"ok": True})
```

> **Flask / plain WSGI** — capture the raw request body (Flask:
> `request.get_data()`) before `get_json()`, then use
> `verify_webhook_signature(raw, signature, secret)` directly.

## 3. Poll status (fallback) and reverse (refund)

```python
@app.get("/orders/{order_id}/status")
async def status(order_id: str):
    checkout_id = await load_checkout_id(order_id)
    async with FluxClient(FLUX_CONFIG) as fp:
        result = await fp.get_payment_status(checkout_id)
    return result["data"]  # status: PENDING | SUCCESS | FAILED


@app.post("/orders/{order_id}/reverse")
async def reverse(order_id: str):
    checkout_id = await load_checkout_id(order_id)
    async with FluxClient(FLUX_CONFIG) as fp:
        result = await fp.reverse_payment(checkout_id)
    return result["data"]
```

## Setup extras (register + ping)

```python
# Register (returns the signing secret ONCE — store it):
async with FluxClient(FLUX_CONFIG) as fp:
    res = await fp.register_webhook(
        "https://myapp.com/webhooks/fluxpay",
        name="production",
        events=["payment.success", "payment.failed"],
    )
    secret = res["data"]["secret"]  # save as FLUXPAY_WEBHOOK_SECRET

# Sanity-check a registered endpoint from your dashboard/CLI:
async with FluxClient(FLUX_CONFIG) as fp:
    await fp.test_webhook(webhook_id)          # fires a "ping" event
    deliveries = await fp.list_webhook_deliveries(webhook_id)
    await fp.replay_webhook(webhook_id)        # redeliver latest delivery
```

## Client reference

| Method | HTTP | Purpose |
|---|---|---|
| `initiate_payment(amount, phone_number, reference?, description?, idempotency_key?)` | `POST /api/v1/payments` | STK push |
| `get_payment_status(checkout_request_id)` | `GET /api/v1/payments/:id` | transaction record |
| `reverse_payment(checkout_request_id, initiator_name?)` | `POST /api/v1/payments/:id/reverse` | refund a SUCCESS payment |
| `register_webhook(url, name?, events?)` | `POST /api/v1/webhooks` | secret returned once |
| `list_webhooks()` / `delete_webhook(webhook_id)` | `GET`/`DELETE /api/v1/webhooks/:id` | manage endpoints |
| `test_webhook(webhook_id)` | `POST /api/v1/webhooks/:id/test` | send a `ping` event |
| `list_webhook_deliveries(webhook_id, limit=20)` | `GET /api/v1/webhooks/:id/deliveries` | delivery log |
| `replay_webhook(webhook_id, delivery_id?)` | `POST /api/v1/webhooks/:id/replay` | redeliver |
| `get_business()` / `ping()` | `GET /api/v1/business` / `GET /health` | credential/liveness |
| `verify_webhook_signature(raw_body, signature, secret)` | — | HMAC-SHA256 constant-time verify |
| `FastAPIWebhook.verify(secret)` | — | FastAPI dependency; 401 on mismatch |

Non-2xx responses raise `FluxPayError` with `.status_code` and `.detail`.
`webhook_events()` returns the deliverable event names
(`payment.success`, `payment.failed`, `subscription.created`).