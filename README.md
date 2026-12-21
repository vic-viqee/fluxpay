# FluxPay

FluxPay is a standalone M-Pesa payment gateway and subscription platform for
Kenyan businesses. Use it to accept STK Push payments, manage customers and
recurring plans, and receive verified payment events over signed webhooks.

- **Live API**: <https://fluxpay-backend.onrender.com>
- **Live dashboard**: <https://fluxpay-frontend.onrender.com>
- **API docs**: <https://fluxpay-backend.onrender.com/docs>

## Integrate your application

If you already have an app and only want to accept payments, start here:

- [Integration guide](docs/integration/README.md) — auth, idempotency, webhooks, reconciliation
- [5-minute quickstart](docs/integration/quickstart.md) — works with any stack
- [Node.js examples](docs/integration/examples-node.md) — Express and Next.js
- [Python examples](docs/integration/examples-python.md) — FastAPI
- [Webhook reference](docs/integration/webhooks.md) — payloads and signature verification
- [JavaScript SDK](clients/fluxpay-js/README.md) · [Python SDK](clients/fluxpay-py/README.md)

Never put your API secret or webhook secret in browser code. Keep them on your server.

## Set up credentials in the dashboard

You do not need a terminal to create a merchant account, API key, or webhook.

Use the hosted dashboard at <https://fluxpay-frontend.onrender.com>, or your local
dashboard at <http://localhost:5173> after starting FluxPay locally.

1. **Create an account**
   - Open `/gateway/signup`.
   - Use the hosted URL above, or `http://localhost:5173/gateway/signup` locally.

2. **Create an API key**
   - Open `/gateway/api-keys` → **Create Key**.
   - Copy both the **API key** and **API secret** when they are shown. The secret
     is shown only once.
   - Store them on your server:

     ```env
     FLUXPAY_API_KEY=fpk_...
     FLUXPAY_API_SECRET=...
     FLUXPAY_BASE_URL=https://fluxpay-backend.onrender.com
     ```

     For local development, use `FLUXPAY_BASE_URL=http://localhost:8001`.

3. **Register a webhook**
   - Open `/gateway/webhooks` → **Add Webhook**.
   - Use a public HTTPS URL, for example `https://your-app.example/webhooks/fluxpay`.
   - Select `payment.success` and `payment.failed`.
   - Use the eye icon to reveal and copy the webhook signing secret.
   - Use **Send Test** to ping your endpoint, and the status toggle to enable or
     disable delivery.

4. **Store the webhook secret on your server**

   ```env
   FLUXPAY_WEBHOOK_SECRET=...
   ```

   Verify the `X-Webhook-Signature` header against the **raw request body**, not
   a re-serialized JSON object. The SDKs provide `verifyWebhookSignature` /
   `verify_webhook_signature`.

The dashboard also shows transactions, customers, receipts, payment links, and
dynamic till activity under `/gateway`. Webhook delivery history and replay are
currently API-only; see [Register a webhook with the API](#register-a-webhook-with-the-api).

## What FluxPay provides

- **Consumer gateway** (`/api/v1`) — API-key authenticated STK Push, status,
  reversal, customers, and webhook management
- **Signed webhooks** — HMAC-SHA256 over the exact bytes sent, with delivery
  history and replay
- **Idempotency** — `X-Idempotency-Key` prevents duplicate charges on retries
- **Subscriptions** — service plans, recurring billing, grace period, dunning reminders
- **Customer portal** — separate customer login for invoices and subscriptions
- **Gateway portal** (`/gateway`) — payment links, dynamic till, transactions, API keys, webhooks

## Run locally

### Prerequisites

Choose one path:

- **Docker path (recommended)**: Docker and Docker Compose
- **No-Docker path**: Python 3.12+, Node.js 20+, MongoDB 7+ running locally or
  in MongoDB Atlas, and optional SMTP credentials for email

A [Safaricom Daraja](https://developer.safaricom.co.ke/) account is needed for
real sandbox STK Push. Endpoint-only testing can use the simulated callback
below without Daraja credentials.

### Docker quick start

```bash
git clone https://github.com/vic-viqee/fluxpay.git
cd fluxpay
cp backend/.env.example backend/.env
docker compose up -d --build
```

Edit `backend/.env` before starting. At minimum set `JWT_SECRET` and
`JWT_REFRESH_SECRET` to long random values. For real STK Push, also set your
Daraja values:

```env
MPESA_CONSUMER_KEY=your_consumer_key
MPESA_CONSUMER_SECRET=your_consumer_secret
MPESA_SHORTCODE=174379
MPESA_PASSKEY=your_sandbox_passkey
MPESA_ENVIRONMENT=sandbox
MPESA_CALLBACK_URL=https://your-public-host/api/mpesa/callback
```

Services:

| Service | URL | Notes |
|---|---|---|
| Backend API | <http://localhost:8001> | SDK base URL; raw HTTP is `/api`, gateway is `/api/v1` |
| Dashboard | <http://localhost:5173> | Nginx proxies `/api` to the backend container |
| MongoDB | `localhost:27017` | Database `fluxpay` |
| MailHog | <http://localhost:8025> | Local email inbox |

Health check:

```bash
curl http://localhost:8001/health
# {"status":"healthy",...}
```

Docker Compose loads `backend/.env` through `env_file`, then overrides the
database URI, email host, CORS, and local callback-adjacent URLs. The backend
source is mounted, so restarts pick up code edits:

```bash
docker compose restart backend
docker compose logs -f backend
docker compose down      # stop, keep data
docker compose down -v   # stop and erase local data
```

### M-Pesa callback URL

Daraja must reach your backend over public HTTPS. For local testing:

```bash
ngrok http 8001
```

Then set the printed URL in `backend/.env`:

```env
MPESA_CALLBACK_URL=https://your-ngrok-host.ngrok-free.dev/api/mpesa/callback
```

Recreate the backend so it reloads the value:

```bash
docker compose up -d --force-recreate backend
```

If you skip this, sandbox results go to the configured production URL and your
local transaction will remain `PENDING`.

### No-Docker local run

Use this if Docker is not available.

1. **Start MongoDB**

   - macOS with Homebrew: `brew services start mongodb-community`
   - Ubuntu/Debian with systemd: `sudo systemctl start mongod`
   - Windows with MongoDB installed as a service: `net start MongoDB`
   - Or create a free MongoDB Atlas cluster and use its connection string

2. **Backend**

   ```bash
   cd fluxpay/backend
   python -m venv venv
   source venv/bin/activate          # Windows: venv\Scripts\activate
   pip install -r requirements.txt
   cp .env.example .env
   ```

   Edit `backend/.env`. For a local MongoDB install, the defaults are usually
   enough. Set `JWT_SECRET`, `JWT_REFRESH_SECRET`, and your Daraja values. Email
   is optional for payment testing; configure SMTP only if you want notifications.

   ```bash
   uvicorn app.main:app --host 0.0.0.0 --port 8001 --reload
   ```

3. **Frontend, in a second terminal**

   ```bash
   cd fluxpay/frontend
   npm install
   cp .env.example .env
   npm run dev
   ```

   `frontend/.env.example` sets:

   ```env
   VITE_API_URL=http://localhost:8001/api
   ```

4. **Open the local dashboard**

   - Dashboard: <http://localhost:5173/gateway/signup>
   - Health: <http://localhost:8001/health>
   - API docs: <http://localhost:8001/docs>

The root `.env.example` is only a pointer; the real local config files are
`backend/.env` and `frontend/.env`.

## Use the API or SDK

Use these paths for automation, tests, and server-side integrations. The
dashboard steps above are the simpler equivalent for manual setup.

Set a base URL first:

```bash
BASE=http://localhost:8001   # or https://fluxpay-backend.onrender.com
```

### Create an API key with the API

```bash
curl -X POST "$BASE/api/auth/signup" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "email=you@yourproject.com&password=YourPass123&businessName=Your Project&businessPhoneNumber=254712345678"

TOKEN=$(curl -s -X POST "$BASE/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"you@yourproject.com","password":"YourPass123"}' | python3 -c 'import sys,json; print(json.load(sys.stdin)["token"])')

curl -X POST "$BASE/api/apikeys/" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"my-app"}'
```

The API secret is shown **once**. Save it as `FLUXPAY_API_SECRET`.

Verify the key:

```bash
curl -s "$BASE/api/v1/business" \
  -H "X-API-Key: $FLUXPAY_API_KEY" \
  -H "X-API-Secret: $FLUXPAY_API_SECRET"
```

### Register a webhook with the API

```bash
curl -s -X POST "$BASE/api/v1/webhooks" \
  -H "X-API-Key: $FLUXPAY_API_KEY" \
  -H "X-API-Secret: $FLUXPAY_API_SECRET" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "my-app",
    "url": "https://your-app.example/webhooks/fluxpay",
    "events": ["payment.success", "payment.failed"]
  }'
```

Save the returned `secret` as `FLUXPAY_WEBHOOK_SECRET`. Test and inspect delivery:

```bash
curl -s -X POST "$BASE/api/v1/webhooks/WEBHOOK_ID/test" \
  -H "X-API-Key: $FLUXPAY_API_KEY" -H "X-API-Secret: $FLUXPAY_API_SECRET"

curl -s "$BASE/api/v1/webhooks/WEBHOOK_ID/deliveries?limit=10" \
  -H "X-API-Key: $FLUXPAY_API_KEY" -H "X-API-Secret: $FLUXPAY_API_SECRET"

curl -s -X POST "$BASE/api/v1/webhooks/WEBHOOK_ID/replay" \
  -H "X-API-Key: $FLUXPAY_API_KEY" -H "X-API-Secret: $FLUXPAY_API_SECRET"
```

### Take a payment

```bash
curl -s -X POST "$BASE/api/v1/payments" \
  -H "X-API-Key: $FLUXPAY_API_KEY" \
  -H "X-API-Secret: $FLUXPAY_API_SECRET" \
  -H "Content-Type: application/json" \
  -H "X-Idempotency-Key: order-123-initiate" \
  -d '{
    "amount": 150,
    "phoneNumber": "254708374149",
    "reference": "EDU-ORD-123",
    "description": "Term 1 fees"
  }'
```

The response gives you a `checkoutRequestId`. The final result arrives at your
webhook. You can also poll `GET /api/v1/payments/{checkoutRequestId}`.

Use one stable idempotency key per logical operation, for example
`<your-prefix>-<order-id>-initiate`. Retries with the same key return the
original response instead of sending another STK prompt.

### Simulate a Daraja callback locally

Useful when a sandbox phone does not receive a prompt. Replace the checkout ID
with the one from your initiate response:

```bash
curl -s -X POST http://localhost:8001/api/mpesa/callback \
  -H 'Content-Type: application/json' \
  -d '{"Body":{"stkCallback":{
    "CheckoutRequestID":"ws_CO_...",
    "ResultCode":0,
    "ResultDesc":"Success",
    "CallbackMetadata":{"Item":[
      {"Name":"MpesaReceiptNumber","Value":"LOCAL-REC-1"},
      {"Name":"Amount","Value":150}
    ]}
  }}}'
```

FluxPay updates the transaction and sends `payment.success` to every active webhook.

## Tests

```bash
cd backend
python -m venv venv
source venv/bin/activate
pip install -r requirements.txt
python -m pytest tests/ -q

# Python SDK, including the FastAPI webhook dependency
cd ../clients/fluxpay-py
pip install -e '.[fastapi]'

# JavaScript SDK
cd ../clients/fluxpay-js
npm install
npx tsc -p tsconfig.json
```

## Deployment

Push to `main` to trigger the configured Render auto-deploy. Set all secrets in
the Render dashboard, not in the repository:

- `MONGODB_URI`, `JWT_SECRET`, `JWT_REFRESH_SECRET`
- Daraja credentials and `MPESA_CALLBACK_URL`
- Email provider settings
- Allowed frontend origins

The free tier sleeps after inactivity; the first request can take 30–60 seconds.
`scripts/keepalive.py` pings `/health` every 8 minutes to reduce cold starts.

## Project structure

```
fluxpay/
├── backend/            # FastAPI + Beanie/Motor
│   ├── app/            # routers, services, models, notification channels
│   ├── tests/          # pytest, HTTP-driven with TestClient
│   └── requirements.txt
├── frontend/           # React + Vite dashboard
│   └── .env.example    # VITE_API_URL for a no-Docker local run
├── clients/
│   ├── fluxpay-js/     # zero-dependency TypeScript SDK
│   └── fluxpay-py/     # async Python SDK + FastAPI webhook dependency
├── docs/integration/   # integration guide, quickstart, examples, webhooks
├── scripts/keepalive.py
└── docker-compose.yml
```
