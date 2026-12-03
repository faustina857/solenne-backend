# Solenne Backend

REST API for **Solenne**, a single-store fashion shop with two main categories (Clothing Collection and Fashion Accessories). Customers browse, filter, wishlist, add to cart and pay online with Paystack. Admins manage the catalog, stock, delivery zones and orders.

Built to three goals, in order: correct money handling, simple code (KISS and DRY), and clear messages for the customer on every endpoint.

## Tech stack

| Area | Choice |
|---|---|
| Runtime | Node.js 20+ (CommonJS) |
| Framework | Express 5 |
| Database | MongoDB with Mongoose (transactions need a replica set, see below) |
| Validation | Joi |
| Auth | JWT in an HttpOnly cookie, passwords hashed with bcrypt |
| Payments | Paystack (initialize, verify, webhook) |
| Email | Brevo transactional API (plain `fetch`, no SDK) |
| Images | Cloudinary (the frontend uploads, the backend signs and stores the result) |
| Security | helmet, cors, express-rate-limit |
| Logging | pino |
| Scheduled job | node-cron (expires unpaid orders) |
| Tests | Jest, Supertest, mongodb-memory-server |

## Documentation in this repo

| File | What it is |
|---|---|
| `target-backend.md` | The design: rules, models, flows, error and empty-state messages |
| `api-contract.md` | Every endpoint, request and response shape (what the frontend builds against) |
| `coding-standards.md` | How the code is written |
| `build-log.md` | What was built in each step, decisions made, known issues, code map |

If you change behaviour, update the spec files first.

## Getting started

### Requirements

- Node.js 20 or newer
- A MongoDB **replica set**. A free MongoDB Atlas cluster works. A plain local `mongod` does not, because checkout uses transactions and MongoDB only allows those on a replica set.
- Accounts and keys: Paystack (a `sk_test_` key for development), Brevo (API key and a verified sender address), Cloudinary (cloud name, API key and secret)

### Install and run

```
npm install
copy .env.example .env        # macOS/Linux: cp .env.example .env
npm run dev
```

Fill in every value in `.env`. The app checks all variables at startup and exits with a clear message listing anything missing or invalid.

Check that it is running: `http://localhost:5000/api/solenne/v1/health` should return `{ "success": true, "data": { "status": "ok" } }`.

### Seed the database

Run once on a new, empty database, in this order. All seeds are safe to run twice.

```
npm run seed:categories       # 2 main categories and 15 starter sub-categories
npm run seed:zones            # delivery cities; edit the placeholder fees in src/seed/seedZones.js first
npm run seed:admin            # creates the admin; needs ADMIN_EMAIL and ADMIN_PASSWORD in .env
```

Products are added through the admin endpoints (they need gender, sub-category and variants).

## Environment variables

Defined and validated in `src/config/env.js`. The names (no values) are in `.env.example`.

| Variable | Notes |
|---|---|
| `NODE_ENV` | `development`, `test` or `production` |
| `PORT` | Port to listen on (5000 in development) |
| `MONGO_URI` | MongoDB connection string (replica set) |
| `JWT_SECRET` | At least 32 characters |
| `JWT_EXPIRES_IN` | Default `7d` |
| `FRONTEND_URL` | Used for the Paystack callback (`/payment/verify`) and email links |
| `ALLOWED_ORIGINS` | Comma-separated exact origins allowed by CORS |
| `PAYSTACK_SECRET_KEY` | Must start with `sk_test_` or `sk_live_` |
| `BREVO_API_KEY` | Brevo transactional email key |
| `EMAIL_FROM` | A sender address verified in Brevo |
| `EMAIL_FROM_NAME` | Default `Solenne` |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Upload signing |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Used only by `seed:admin`. Keep them out of the production environment |

Never commit `.env`. Rotate any secret that was ever committed or shared.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start with automatic restart |
| `npm start` | Start for production |
| `npm run lint` | ESLint |
| `npm test` | Run the automated tests |
| `npm run seed:categories`, `seed:zones`, `seed:admin` | Seed data (see above) |

Readable logs in development: `npm run dev | npx pino-pretty`.

## Project structure

```
src/
  app.js            Express app: middleware, routes, error handler (does not listen)
  index.js          Connects to the database, starts the server and the expiry job, handles shutdown
  config/           env.js (validates variables), db.js, logger.js
  constants/        Values shared by two or more files (statuses, roles, states, limits)
  middleware/       auth, validate, rateLimit, errorHandler, notFound
  utils/            AppError, messages, sendResponse, pagination, jwt, mailer, paystack, cloudinary
  modules/          auth, users, categories, products, delivery, cart, wishlist,
                    orders, payments, admin, uploads
  seed/             seedAdmin.js, seedZones.js, seedCategories.js
tests/              Jest and Supertest tests and their helpers
```

Each module has `*.routes.js`, `*.controller.js`, `*.service.js`, `*.model.js` and `*.validation.js`.

### The rules that keep it simple

- **routes** declare the path, middleware and controller. **controllers** read validated input, call one service and send the response. **services** hold all business rules and are the only layer that uses models. A service never touches `req` or `res`.
- Each third-party service (Paystack, Brevo, Cloudinary) is wrapped in exactly one file.
- Controllers read only `req.valid` (the cleaned output of the Joi `validate` middleware), never raw `req.body` or `req.query`. Nothing from the request goes straight into a database query.
- Every response uses the shared `sendResponse` helpers and every failure throws an `AppError` built from `utils/messages.js`, so the format and wording are the same everywhere.

## API overview

Base path: `/api/solenne/v1`. Full request and response shapes are in `api-contract.md`.

| Area | Main endpoints |
|---|---|
| Auth | `POST /auth/register`, `login`, `logout`, `verify-email`, `resend-verification`, `forgot-password`, `reset-password`, `change-password` |
| Users | `GET` and `PATCH /users/me`, address book at `/users/me/addresses` |
| Catalog | `GET /categories`, `GET /products` (filters, search, sort, pagination), `GET /products/filters`, `GET /products/:slug` |
| Delivery | `GET /delivery/states`, `GET /delivery/zones` |
| Cart | `POST /cart/preview` (guests), `GET /cart`, `POST /cart/items`, `POST /cart/merge` |
| Wishlist | `POST /wishlist/preview` (guests), `GET /wishlist`, `POST /wishlist/merge` |
| Orders | `GET /orders/summary`, `POST /orders`, `GET /orders`, cancel, cancellation request, retry payment |
| Payments | `POST /payments/verify`, `POST /payments/webhook` (Paystack only) |
| Admin | dashboard, orders, status changes, cancellations, refunds, customers, product and category management, `POST /uploads/signature` |
| Health | `GET /health` |

### Response format

```json
{ "success": true, "data": {}, "message": "optional" }
{ "success": true, "data": [], "meta": { "page": 1, "limit": 20, "total": 0, "totalPages": 0 }, "message": "shown when the list is empty" }
{ "success": false, "code": "OUT_OF_STOCK", "message": "Only 2 left in stock.", "errors": [{ "field": "email", "message": "Enter a valid email address." }] }
```

- `message` is always written for the customer in plain English. `code` is a stable string for frontend logic. `errors` appears only for validation failures and lists every problem at once.
- An empty list is **not** an error: it returns 200 with `data: []` and a helpful message.
- Money is an integer in **kobo** (₦1,500 = `150000`). Dates are ISO strings. Every object has `id` (never `_id`).

## How it works

**Authentication.** Register and login set an HttpOnly, SameSite=Lax cookie named `solenne_token` (Secure in production). The token is never in a response body. On every request the auth middleware loads the user from the database, so the role, deactivation and password changes take effect immediately. A password change or reset raises the user's `tokenVersion`, which ends every older session at once. In production the frontend must call `/api/...` on its own domain (a Vercel rewrite forwards it to this server), which keeps the cookie first-party.

**Money is decided on the server.** The client only says which product, which variant and how many. Prices, delivery fees, totals and payment status are computed or verified here.

**Checkout.**
1. `POST /orders` rebuilds everything from the live cart and the delivery zone. In one database transaction it reserves stock and creates the order as `pending_payment` (valid for 30 minutes).
2. After the transaction commits, it starts a Paystack payment and returns an `authorizationUrl`. Paystack is never called inside a transaction.
3. Payment is confirmed by the Paystack webhook (signature checked over the raw body with a timing-safe comparison) and by `POST /payments/verify`. Both go through one function that is safe to run any number of times: status changes only from `pending` to `paid`, only once, and only if the amount and currency match.
4. A repeated `Idempotency-Key` returns the original order instead of creating a second one.
5. "Try payment again" creates a new payment reference and keeps the old ones, so a late payment on an old reference is still recognised. A second payment on a paid order, or a payment that arrives after the stock is gone, is recorded and flagged `needsRefund`.
6. A job runs every 15 minutes (and once at startup) to cancel expired unpaid orders and put their stock back, exactly once.

**Cancelling.** Unpaid orders are cancelled by the customer directly. Paid orders need a cancellation request that an admin approves or rejects. Shipped and delivered orders cannot be cancelled. Refunds are made by hand in the Paystack dashboard, then recorded with `PATCH /admin/orders/:id/refund`.

**Rate limits.**

| What | Limit |
|---|---|
| Whole API | 100 requests per minute per IP |
| Register, resend-verification, forgot-password, reset-password | 5 per 45 minutes per IP |
| Login | 5 failed attempts per 45 minutes per IP and email (successful logins are not counted) |
| Forgot-password | also 5 per hour per email |
| `POST /orders` | 10 per 15 minutes per customer |
| Guest cart and wishlist previews, product search | stricter per-IP limits |

A blocked request gets 429 `RATE_LIMITED` with a `Retry-After` header.

## Testing

```
npm test
```

Tests are black-box: they call the real endpoints with Supertest and read results from the database. They run on an in-memory MongoDB replica set started by `mongodb-memory-server` (the first run downloads a `mongod` binary, about 100 MB). Paystack and Brevo are faked, so no real payment or email is ever sent, and the tests set their own environment variables and never use your `.env` keys.

Covered: registration and email verification, login, sessions and password changes, rate limiting, server-side pricing, stock reservation (including two buyers for the last item), idempotency, the webhook signature, verify (including a wrong amount), repeated and late payments, order status changes, cancellation requests, and cancelling twice restoring stock only once.

Not covered yet: wishlist, categories, product filters, the admin dashboard and customer endpoints.

Manual testing: use Postman or Thunder Client with its cookie jar (there is no token to copy). On Windows use `curl.exe`, not `curl`.

## Deployment (Vercel frontend, Render backend)

- Set every variable from `.env.example` on the host. Use `sk_live_` Paystack keys only after testing with `sk_test_` keys.
- The Vercel project must proxy `/api/*` to the backend so the login cookie stays first-party.
- The app sets `trust proxy` to 1 for the host's proxy. After deploying, check that different users really appear with different IPs (otherwise the rate limits are shared by everyone).
- Add `<backend URL>/api/solenne/v1/payments/webhook` as the webhook URL in the Paystack dashboard. Paystack cannot reach `localhost`, so the real webhook can only be tested after deploying.
- Verify your own sending domain in Brevo before real customers. The free plan allows 300 emails per day, and Brevo's IP restriction must be off or include the server.
- The server sets keep-alive timeouts of 120 seconds to avoid intermittent 502 errors behind Render's proxy. Watch for 502s after deploying.
- Free hosting plans may put the server to sleep. That is why the expiry job also runs once at startup.
- The server logs and exits on an unhandled error (the host restarts it) and shuts down gracefully on `SIGTERM`.
- Run `npm audit` before each release, and commit `package-lock.json`.

## Windows notes

- If PowerShell says "running scripts is disabled" when you run `npx`, use `npx.cmd`, or run `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned` once.
- If the port is busy (`EADDRINUSE`): `netstat -ano | findstr :5000`, then `taskkill /PID <pid> /F`, or change `PORT` in `.env`.

## Known limitations

- Rate-limit counters and email retries live in memory: a restart resets the counters and loses an email that was mid-retry.
- Search matches whole words only ("shirt" finds "shirt", "shi" does not). Partial matching needs Atlas Search.
- The admin dashboard stock lists show 20 rows with no "see all".
- Full list: see "Known issues" in `build-log.md`.

## Roadmap

- **Phase 2:** reviews and ratings, shipped and delivered emails, refresh tokens, log out of all devices, more dashboard stats, a fuller automated test suite, Cloudinary image cleanup, Atlas Search.
- **Later, only if needed:** coupons, returns, saved payment methods.