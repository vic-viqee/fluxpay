# FluxPay × Node.js

Full worked examples for **Express** and **Next.js (App Router)** using
[`fluxpay-js`](../../clients/fluxpay-js/README.md) (zero runtime dependencies,
works on Node >= 18 and in browsers).

- Setup: `npm install fluxpay-js` (published) or, if you're consuming FluxPay from
  its monorepo, `npm install <path>/clients/fluxpay-js` or a built `file:` reference.
- SDK functions used below: `initiatePayment`, `getPaymentStatus`,
  `registerWebhook`, `replayWebhook`, `verifyWebhookSignature`.
- All examples assume these env vars:
  `FLUXPAY_API_KEY`, `FLUXPAY_API_SECRET`, `FLUXPAY_BASE_URL`, `FLUXPAY_WEBHOOK_SECRET`.

> **Never** put `apiSecret` or `webhookSecret` anywhere the browser can read them
> (process env on the server only). For browser usage, proxy through your own API.

## Express

### 1. Initiate a payment (STK push)

```ts
import express from "express";
import { initiatePayment, getPaymentStatus } from "fluxpay-js";

const fluxConfig = {
  apiKey: process.env.FLUXPAY_API_KEY!,
  apiSecret: process.env.FLUXPAY_API_SECRET!,
  baseURL: process.env.FLUXPAY_BASE_URL ?? "https://fluxpay-backend.onrender.com",
};

const app = express();
app.use(express.json());

// POST /api/orders/:orderId/pay  →  pushes STK prompt to the customer's phone
app.post("/api/orders/:orderId/pay", async (req, res) => {
  const { orderId } = req.params;
  const { phoneNumber } = req.body; // e.g. "254708374149"

  try {
    const { data } = await initiatePayment(fluxConfig, {
      amount: 150_00 / 100,          // FluxPay amounts are in KES (number)
      phoneNumber,
      reference: `EDU-${orderId}`,   // visible on the customer's M-Pesa SMS
      description: "Term 1 fees",
      idempotencyKey: `order-${orderId}-initiate`, // retries won't double-charge
    });

    const checkoutRequestId = (data as any).checkoutRequestId;
    // Persist checkoutRequestId against orderId so your webhook can reconcile.
    res.json({ success: true, checkoutRequestId });
  } catch (err) {
    res.status(500).json({ success: false, message: (err as Error).message });
  }
});

// GET /api/orders/:orderId/status  →  fallback poll (DB-driven in production)
app.get("/api/orders/:orderId/status", async (req, res) => {
  const checkoutRequestId = await loadCheckoutId(req.params.orderId);
  const { data } = await getPaymentStatus(fluxConfig, checkoutRequestId);
  res.json(data);
});
```

### 2. Receive the webhook (raw body → verify → fulfill)

You must verify the HMAC over the **exact raw bytes** Express received — use
`express.raw()` for this route (or `raw-body`), never the JSON-parsed body.

```ts
import express, { raw } from "express";
import { verifyWebhookSignature } from "fluxpay-js";

// express.raw keeps req.body a Buffer so we can sign the exact bytes
app.post("/webhooks/fluxpay", raw({ type: "application/json" }), async (req, res) => {
  const signature = req.headers["x-webhook-signature"] as string;
  if (!signature) {
    res.status(401).end();
    return;
  }

  const valid = await verifyWebhookSignature({
    rawBody: req.body as Buffer,       // exact bytes received
    signature,
    secret: process.env.FLUXPAY_WEBHOOK_SECRET!,
  });
  if (!valid) {
    res.status(401).end();             // forged or corrupt — drop it
    return;
  }

  const payload = JSON.parse(req.body.toString("utf8")); // safe to parse now
  console.log("event", payload.event, "data", payload.data);

  if (payload.event === "payment.success") {
    // 1. Look up your order by payload.data.reference or checkoutRequestId.
    // 2. IMPORTANT: make fulfillment idempotent — skip if already PAID
    //    (FluxPay retries timed-out deliveries and supports manual replay).
    // 3. Grant access / issue the ticket / activate the account.
    await fulfillOrder(payload.data);
  } else if (payload.event === "payment.failed") {
    await markOrderFailed(payload.data); // failureReason is in data
  }

  res.status(200).end(); // ack fast; non-2xx marks the delivery failed
});
```

Failure to respond `2xx` marks the delivery failed (and after the timeouts plus a
manual replay, the webhook auto-disables at 3 failures in a row — see
[webhooks.md](webhooks.md)).

## Next.js (App Router)

Route handlers do everything Express did, with `export const runtime = "nodejs"`
(Web Crypto is required for `verifyWebhookSignature`).

### `src/lib/fluxpay.ts`

```ts
import { initiatePayment } from "fluxpay-js";

export const fluxConfig = {
  apiKey: process.env.FLUXPAY_API_KEY!,
  apiSecret: process.env.FLUXPAY_API_SECRET!,
  baseURL:
    process.env.FLUXPAY_BASE_URL ?? "https://fluxpay-backend.onrender.com",
} as const;

export function createFluxPayment(input: {
  amount: number;
  phoneNumber: string;
  reference: string;
  idempotencyKey: string;
  description?: string;
}) {
  return initiatePayment(fluxConfig, input);
}
```

### `src/app/api/orders/[orderId]/pay/route.ts` (initiate)

```ts
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createFluxPayment } from "@/lib/fluxpay";

export const runtime = "nodejs";

const bodySchema = z.object({
  phoneNumber: z.string().min(10),
  amount: z.number().positive(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ orderId: string }> },
) {
  const { orderId } = await params;
  const parsed = bodySchema.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json(
      { detail: "Invalid phone number or amount" },
      { status: 400 },
    );
  }

  try {
    const { data } = await createFluxPayment({
      ...parsed.data,
      reference: `EVT-${orderId}`,
      idempotencyKey: `order-${orderId}-initiate`,
    });
    // Persist data.checkoutRequestId on the order for reconciliation + polling.
    return NextResponse.json({ success: true, data });
  } catch (err) {
    return NextResponse.json(
      { detail: (err as Error).message },
      { status: 502 },
    );
  }
}
```

### `src/app/api/webhooks/fluxpay/route.ts` (receive → verify → fulfill)

```ts
import { NextRequest, NextResponse } from "next/server";
import { verifyWebhookSignature } from "fluxpay-js";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const signature = req.headers.get("x-webhook-signature");
  if (!signature) return new Response("Unauthorized", { status: 401 });

  const rawBody = await req.text(); // exact bytes — do NOT re-parse before verifying

  const valid = await verifyWebhookSignature({
    rawBody,
    signature,
    secret: process.env.FLUXPAY_WEBHOOK_SECRET!,
  });
  if (!valid) return new Response("Unauthorized", { status: 401 });

  const payload = JSON.parse(rawBody);

  if (payload.event === "payment.success") {
    await fulfillOrder(payload.data); // idempotent, keyed by reference
  } else if (payload.event === "payment.failed") {
    await markOrderFailed(payload.data);
  }

  return new Response("OK", { status: 200 }); // ack fast
}
```

> **Register the webhook** — either manually once from your dashboard, with curl
> (see [quickstart.md](quickstart.md#2-register-a-webhook-so-you-learn-the-result)),
> or one-time from a script: `registerWebhook(fluxConfig, { url: "https://.../api/webhooks/fluxpay", events: ["payment.success", "payment.failed"] })`.
> In local dev, put `ngrok` in front of your server so Render can reach it.

## Full SDK reference

| Function | HTTP | Purpose |
|---|---|---|
| `initiatePayment(config, {amount, phoneNumber, reference?, description?, idempotencyKey?})` | `POST /api/v1/payments` | STK push |
| `getPaymentStatus(config, checkoutRequestId)` | `GET /api/v1/payments/:id` | status (PENDING/SUCCESS/FAILED) |
| `reversePayment(config, checkoutRequestId, initiatorName?)` | `POST /api/v1/payments/:id/reverse` | refund a SUCCESS payment |
| `registerWebhook(config, {url, name?, events?})` | `POST /api/v1/webhooks` | returns signing secret once |
| `listWebhooks(config)` / `deleteWebhook(config, id)` | `GET` / `DELETE /api/v1/webhooks/:id` | manage endpoints |
| `testWebhook(config, webhookId)` | `POST /api/v1/webhooks/:id/test` | send a `ping` event now |
| `listWebhookDeliveries(config, webhookId, limit?)` | `GET /api/v1/webhooks/:id/deliveries` | delivery log, newest first |
| `replayWebhook(config, webhookId, deliveryId?)` | `POST /api/v1/webhooks/:id/replay` | redeliver latest / a delivery |
| `verifyWebhookSignature({rawBody, signature, secret})` | — | HMAC-SHA256 constant-time verify |
| `getBusiness(config)` / `ping(config)` | `GET /api/v1/business` / `GET /health` | credential check / liveness |