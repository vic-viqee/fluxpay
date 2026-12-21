# FluxPay Webhooks

Webhooks are how FluxPay tells your server a payment completed. This is the
reference for the payload shape, delivery behavior, and signature verification
across stacks.

Quickstart: [quickstart.md](quickstart.md#4-handle-the-webhook)
Walkthroughs: [Node](examples-node.md) · [Python](examples-python.md)

## Envelope

Every delivery is a JSON object with a top-level `event`, `timestamp`, and
`data`:

```json
{
  "event": "payment.success",
  "timestamp": "2026-09-08T12:00:00+00:00",
  "data": { "...": "event-specific fields" }
}
```

- `event` — the event type (`payment.success`, `payment.failed`,
  `subscription.created`, `ping`).
- `timestamp` — UTC RFC-3339 instant when FluxPay built the payload.
- `data` — event-specific fields, shown below.

## Events

### `payment.success`

Fired for any successful M-Pesa payment — one-off (API) or subscription.

```json
{
  "event": "payment.success",
  "timestamp": "2026-09-08T12:00:00+00:00",
  "data": {
    "checkoutRequestId": "ws_CO_0910_17123456789012",
    "status": "SUCCESS",
    "amount": 150.0,
    "mpesaReceiptNo": "SGF64HKXPV",
    "phoneNumber": "254708374149",
    "reference": "EDU-ORD-123"
  }
}
```

| Field | Description |
|---|---|
| `checkoutRequestId` | Daraja checkout ID; the id returned by `initiatePayment` |
| `status` | always `"SUCCESS"` |
| `amount` | amount in KES (float) |
| `mpesaReceiptNo` | M-Pesa confirmation code from the SMS |
| `phoneNumber` | paying M-Pesa number, `2547...` |
| `reference` | your `reference` passed at initiate time (reconciliation key) |

### `payment.failed`

Fired when M-Pesa returns a non-zero result (declined, timeout, cancelled).

```json
{
  "event": "payment.failed",
  "timestamp": "2026-09-08T12:10:00+00:00",
  "data": {
    "checkoutRequestId": "ws_CO_0910_17123456789012",
    "status": "FAILED",
    "amount": 150.0,
    "failureReason": "User cancelled the request"
  }
}
```

There is **no** `reference` in `payment.failed` — reconcile by
`checkoutRequestId`.

### `subscription.created`

Fired **in addition to** `payment.success` when the successful payment settles a
recurring subscription.

```json
{
  "event": "subscription.created",
  "timestamp": "2026-09-08T12:00:00+00:00",
  "data": {
    "event": "subscription.created",
    "subscriptionId": "6f1f2f3f...",
    "amount": 150.0,
    "status": "ACTIVE"
  }
}
```

> Note: `data.event` repeats the outer event name — a historical quirk. Handle
> `subscription.created` by `data.subscriptionId`, not the nested `event` field.

### `ping`

Sent by the **Test** button (dashboard) or `POST /api/v1/webhooks/:id/test` — a
health check that your endpoint answers correctly:

```json
{
  "event": "ping",
  "timestamp": "2026-09-08T11:00:00+00:00",
  "data": { "message": "This is a test webhook from FluxPay" }
}
```

## Delivery behavior

- **Per event, per webhook.** When an event fires, FluxPay delivers it to every
  *active* subscribed webhook; each delivery is independent.
- **Headers**:
  - `Content-Type: application/json`
  - `X-Webhook-Signature` — `hex(HMAC-SHA256(webhook_secret, raw_body))`
  - `X-Webhook-Event` — the `event` name (redundant with the body; handy for routing)
- **Timeout**: FluxPay waits 30 s for your response.
- **What counts as failure**: only transport errors — timeout, connection
  refused, DNS, TLS — while it waits for your server. Any HTTP response
  (2xx **or** 4xx/5xx) means the delivery completed and is logged with its
  status code. **Three consecutive transport failures auto-disable the webhook**
  (re-activate it in the dashboard; a manual replay resets the counter).
- **Non-2xx ≠ auto-disable.** If you return `500`, the delivery is recorded as
  failed-looking in the delivery log but does not disable the webhook — however
  you will not be retried automatically either. Respond `2xx` as soon as you have
  the data you need; do slow work after the response if you can.

### Replay

Missed or broken deliveries are redelivered manually —
`POST /api/v1/webhooks/:id/replay` re-sends the **same signed payload** for the
most recent delivery (or a specific one with `{"deliveryId": "..."}`).
Because the signature is identical, replay is a great end-to-end test of your
verification and idempotency handling. `GET /api/v1/webhooks/:id/deliveries`
lists every delivery with status + response body.

## Verify the signature

HMAC-SHA256 over the **exact raw request body bytes** with the webhook secret
(hex output). Never re-serialize parsed JSON — key order/whitespace changes the
bytes and breaks the signature. Compare in constant time.

### Node — `fluxpay-js` (Web Crypto, works in browsers & Node >= 18)

```ts
import { verifyWebhookSignature } from "fluxpay-js";

app.post("/webhooks/fluxpay", raw({ type: "application/json" }), async (req, res) => {
  const signature = req.headers["x-webhook-signature"] as string;
  const valid = await verifyWebhookSignature({
    rawBody: req.body as Buffer,                 // exact bytes
    signature,
    secret: process.env.FLUXPAY_WEBHOOK_SECRET!,
  });
  if (!valid) return res.status(401).end();
  // ...
});
```

### Python — `fluxpay-py`

```python
from fastapi import Depends
from fluxpay import FastAPIWebhook

app.post("/webhooks/fluxpay", dependencies=[Depends(FastAPIWebhook.verify(WEBHOOK_SECRET))])
async def on_webhook(payload: dict):
    ...  # already verified
```

Or raw, without FastAPI: `verify_webhook_signature(raw_body, signature, secret)`
(returns `bool`, constant-time).

### Generic (any language)

```
expected = hex(HMAC_SHA256(key = webhook_secret, message = raw_request_body))
ok = constant_time_compare(expected, headers["X-Webhook-Signature"])
```

> The "raw body capture" rule trips people up in Express (use `express.raw()`),
> Next.js (`await req.text()` before any parsing), and Flask
> (`request.get_data()` before `get_json()`). FastAPI's `FastAPIWebhook` handles
> it for you by reading `request.body()` first.

## Best practices

1. **Store the secret securely.** It's returned once at webhook registration —
   your app's first action should be persisting it and any later `GET /webhooks`
   only returns metadata (no secret).
2. **Verify before trusting.** Unverified data is attacker-controlled.
3. **Fulfill idempotently.** FluxPay retries nothing after a completed request,
   but *you* may replay deliveries, and your own process may see the same webhook
   twice after a crash. Key on `reference` (success) or `checkoutRequestId`
   (all events) and skip if already processed.
4. **Ack fast.** Do DB writes, PDF generation, emails *asynchronously* (queue,
   background task) so the response returns `2xx` well within the 30 s timeout.
5. **Use per-project references** (`EDU-`, `GYM-`, `EVT-`, ...) so you can
   reconcile even if `checkoutRequestId` is lost in your logs.
6. **Register a `ping` subscription?** `ping` is only sent to endpoints that
   subscribe to it explicitly, or by the Test button / test endpoint.
   `payment.success` + `payment.failed` cover most integrations.

## Reference

| Endpoint | Purpose |
|---|---|
| `POST /api/v1/webhooks` | register (returns secret once) |
| `GET /api/v1/webhooks` | list your webhooks |
| `GET /api/v1/webhooks/:id/deliveries` | delivery log, newest first |
| `POST /api/v1/webhooks/:id/replay` | redeliver latest (or a delivery) |
| `POST /api/v1/webhooks/:id/test` | send a `ping` now |
| `DELETE /api/v1/webhooks/:id` | remove |

SDK shortcuts: `registerWebhook` / `listWebhookDeliveries` / `replayWebhook` /
`testWebhook` in [`fluxpay-js`](../../clients/fluxpay-js/README.md) and
`register_webhook` / `list_webhook_deliveries` / `replay_webhook` /
`test_webhook` in [`fluxpay-py`](../../clients/fluxpay-py/README.md).