# FluxPay Quickstart (any stack)

Get a payment live in about 5 minutes. These steps are language-agnostic —
`curl` is used to show the raw HTTP API, and the same calls map to
[`fluxpay-js`](../../clients/fluxpay-js/README.md) (Node/browser) and
[`fluxpay-py`](../../clients/fluxpay-py/README.md) (Python/FastAPI).

Full per-framework walkthroughs:

- **Node.js**: [Express and Next.js examples](examples-node.md)
- **Python**: [FastAPI example](examples-python.md)
- **Webhooks**: [payload reference and verification](webhooks.md)

## 0. What you need

- A phone that can receive STK push — use the sandbox phone `254708374149`
  (approve/decline pushes in the [Daraja test app](https://developer.safaricom.co.ke/)).
- An HTTP client. Keys are used server-side only — never ship them to a browser.

Base URL for sandbox: `https://fluxpay-backend.onrender.com/api/v1`
(Local dev: `http://localhost:8000/api/v1`; see the
[keep-alive note](README.md#base-urls) — first request can take 30-60 s on Render free tier).

## 1. Bootstrap: merchant + API key (once)

Sign up (form-encoded), log in (JSON), create a key (Bearer JWT):

```bash
# 1a. Merchant signup — form-encoded
curl -X POST https://fluxpay-backend.onrender.com/api/auth/signup \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "email=you@yourproject.com&password=YourPass123&businessName=Your Project&businessPhoneNumber=254712345678"

# 1b. Merchant login — returns a JWT (token field) + sets cookies
curl -X POST https://fluxpay-backend.onrender.com/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"you@yourproject.com","password":"YourPass123"}'

# 1c. Create an API key — response shows secret ONCE
curl -X POST https://fluxpay-backend.onrender.com/api/apikeys/ \
  -H "Authorization: Bearer <merchant_jwt>" \
  -H "Content-Type: application/json" \
  -d '{"name":"production"}'
```

Save both values from step 1c as environment variables:

```env
FLUXPAY_API_KEY=fpk_...      # 16 hex chars after fpk_
FLUXPAY_API_SECRET=...       # 64 hex chars, shown only once
FLUXPAY_BASE_URL=https://fluxpay-backend.onrender.com
```

Verify the key round-trips:

```bash
curl -s https://fluxpay-backend.onrender.com/api/v1/business \
  -H "X-API-Key: $FLUXPAY_API_KEY" -H "X-API-Secret: $FLUXPAY_API_SECRET"
```

## 2. Register a webhook (so you learn the result)

```bash
curl -s -X POST https://fluxpay-backend.onrender.com/api/v1/webhooks \
  -H "X-API-Key: $FLUXPAY_API_KEY" -H "X-API-Secret: $FLUXPAY_API_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "production endpoint",
    "url": "https://yourproject.com/webhooks/fluxpay",
    "events": ["payment.success", "payment.failed"]
  }'
```

The response contains the webhook `secret` — shown **once**. It signs every
delivery. Save it as `FLUXPAY_WEBHOOK_SECRET`. (`url` needs to be publicly
reachable by Render — use your deployed endpoint, `ngrok`, or webhook.site.)

## 3. Initiate a payment (STK push)

```bash
curl -s -X POST https://fluxpay-backend.onrender.com/api/v1/payments \
  -H "X-API-Key: $FLUXPAY_API_KEY" -H "X-API-Secret: $FLUXPAY_API_SECRET" \
  -H "Content-Type: application/json" \
  -H "X-Idempotency-Key: order-123-initiate" \
  -d '{"amount": 150, "phoneNumber": "254708374149", "reference": "EDU-ORD-123", "description": "Term 1 fees"}'
```

Response:

```json
{
  "success": true,
  "message": "STK push initiated",
  "data": {
    "checkoutRequestId": "ws_CO_...",
    "amount": 150.0,
    "phoneNumber": "254708374149",
    "reference": "EDU-ORD-123",
    "status": "PENDING"
  }
}
```

The payer approves the push on their phone; the result arrives at your webhook
(~5-30 s later in sandbox). `X-Idempotency-Key` guarantees retries with the same
value return the original response instead of charging twice — use one stable
value per logical operation, e.g. `order-<id>-initiate`.

### Same call with the official SDKs

```ts
// npm install fluxpay-js
import { initiatePayment } from "fluxpay-js";

const { data } = await initiatePayment({
  apiKey: process.env.FLUXPAY_API_KEY!,
  apiSecret: process.env.FLUXPAY_API_SECRET!,
}, {
  amount: 150,
  phoneNumber: "254708374149",
  reference: "EDU-ORD-123",
  idempotencyKey: "order-123-initiate",
});
console.log(data.checkoutRequestId);
```

```python
# pip install -e ./clients/fluxpay-py
from fluxpay import FluxClient, FluxConfig

async with FluxClient(FluxConfig(api_key=..., api_secret=...)) as fp:
    result = await fp.initiate_payment(
        amount=150, phone_number="254708374149",
        reference="EDU-ORD-123", idempotency_key="order-123-initiate",
    )
    checkout_id = result["data"]["checkoutRequestId"]
```

## 4. Handle the webhook

FluxPay POSTs this signed envelope to your webhook URL:

```json
{
  "event": "payment.success",
  "timestamp": "2026-09-08T12:00:00+00:00",
  "data": {
    "checkoutRequestId": "ws_CO_...",
    "status": "SUCCESS",
    "amount": 150.0,
    "mpesaReceiptNo": "SGF64HKXPV",
    "phoneNumber": "254708374149",
    "reference": "EDU-ORD-123"
  }
}
```

**Verify the signature before trusting anything.** Compute HMAC-SHA256 over the
exact raw request body with `FLUXPAY_WEBHOOK_SECRET` (hex-encoded) and compare
to the `X-Webhook-Signature` header. Then:

1. Match by `checkoutRequestId`/`reference` to your order.
2. If `event == "payment.success"` — fulfill (activate/issue the purchase).
3. If `event == "payment.failed"` — mark failed, offer retry.
4. Respond `2xx` fast. Return non-2xx to mark the delivery failed and replay it
   later from the dashboard or `/api/v1/webhooks/:id/replay`.

Code for Node (Express/Next.js), Python (FastAPI), and other frameworks:
see [webhooks.md](webhooks.md).

## 5. Poll status (fallback, not primary)

Webhooks are the source of truth; use polling only as a safety net:

```bash
curl -s https://fluxpay-backend.onrender.com/api/v1/payments/<checkoutRequestId> \
  -H "X-API-Key: $FLUXPAY_API_KEY" -H "X-API-Secret: $FLUXPAY_API_SECRET"
```

Returns the full transaction (`status` in `PENDING | SUCCESS | FAILED`),
`amountKes`, `phoneNumber`, `reference`, `mpesaReceiptNo`, timestamps.

## Next steps

- **Consistent reconciliation**: prefix `reference` with your project code
  (`EDU-`, `GYM-`, `EVT-`, ...) — see the README's
  [reference conventions](README.md#6-reference-prefixes-reconciliation).
- **Reverse a payment** (refunds): `POST /api/v1/payments/:id/reverse`.
- **Reversals & sandbox limits**: [README sandbox notes](README.md#7-sandbox-vs-live-notes).
- **Error handling**: FluxPay returns `{"detail": "..."}` with an appropriate
  HTTP status; the SDKs throw typed errors on non-2xx.