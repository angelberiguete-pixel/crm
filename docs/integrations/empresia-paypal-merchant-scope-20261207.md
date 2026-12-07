# Empresia Pagos: merchant/seller safety boundary (2026-12-07)

## Current implementation — draft, NOT released
This branch is based on **main**, the newer Empresia checkout implementation; it intentionally does not merge or reuse obsolete PayPal PR #151.

- Shared `supabase/functions/_shared/empresia-paypal-scope.ts`: fail-closed, server-only platform seller & PayPal merchant ID binding; secondary invoice guard, compatible with an invoice linked to a customer's tenant and a platform-billed subscription.
- `empresia-commerce`: checkout obtains platform seller tenant from trusted server config, never user JSON; one-time PayPal order explicitly names `purchase_units[0].payee.merchant_id`, and the GET order's payee is verified **before capture** and again before SQL reconciliation. Recurring plans are still bound to a server-confirmed platform tenant and already checked against their authorized PayPal plan ID.
- `paypal-billing`: verified webhook's tracked Empresia checkout records must match configured seller tenant; one-time captured order must report the expected `purchase_units[0].payee.merchant_id` before a paid invoice/entitlement can be recorded. Family Power-specific webhook reconciliation remains separate/unmodified.
- Existing SQL `empresia_checkout_orders`, entitlements, invoice/payment ledger, and RLS are reused. **No schema or production changes** made.
- `tests/empresia-paypal-scope.test.mjs` and `tests/empresia-paypal-merchant-routing.test.mjs` exercise denial cases and check the checkout/webhook wiring.

## Required deployment secrets, not supplied
```
PAYPAL_ENVIRONMENT=sandbox
EMPRESIA_PAYPAL_PLATFORM_TENANT_ID=<uuid of Empresia's actual platform seller tenant>
EMPRESIA_PAYPAL_MERCHANT_ID=<verified PayPal SANDBOX business merchant ID>
PAYPAL_CLIENT_ID=<PayPal SANDBOX client ID>
PAYPAL_CLIENT_SECRET=<PayPal SANDBOX secret>
PAYPAL_WEBHOOK_ID=<PayPal SANDBOX webhook ID>
```
Use **only** a separate Supabase QA project with synthetic tenants, orders, and invoices, and a non-production deployment with the SANDBOX app. No production webhook, PayPal Live credentials, real buyer, Family Power account or production Supabase database may be used.

**Important:** the platform seller tenant is a **seller**, not the customer tenant. Current production legacy slug `eurevector` must be verified as the correct platform seller by the owner before its UUID is set in a deployment environment. Do not hardcode a slug/ID in the application.

PayPal merchant ID must be copied and verified in the PayPal developer Sandbox **business** account, not guessed from the Buyer ID nor derived from request input.

## Verification gates
1. Check Supabase QA migrations and RLS baseline. The previously observed preview branch had `MIGRATIONS_FAILED`; it is **NOT** an acceptable QA database.
2. Provision an isolated PAYPAL SANDBOX REST application (merchant and buyer test accounts). Record the server-only merchant ID and webhook ID in staging secrets. Never paste secrets into ChatGPT/GitHub.
3. Deploy the branch to QA only and reverify target env, no production endpoints.
4. Run automated contract tests, Node typecheck/build, and an actual paid-order Sandbox E2E with synthetic invoices, separate customer tenant A and B and both merchants.
5. Test one-time: wrong `payee.merchant_id` (must fail before capture); correct merchant, USD amount and offer, approved buyer, completed capture, verified webhook, unique ledger receipt, duplicate webhook, replay, refund/chargeback reconciliation.
6. Test monthly: PayPal plan and seller ownership, explicit buyer authorization, status ACTIVE, monthly sale idempotency, cancellations and failures. **Current code cannot independently prove monthly subscription payee merchant ID from an external API response**; release needs a validated mapping from the actual PayPal Sandbox merchant/application and recurring plan. Treat that verification as pending.
7. Verify seller/tenant separation: a customer tenant's own sales cannot go through the platform PayPal merchant. The secondary `validateEmpresiaPlatformInvoice` function is a reusable pure guard, but the *current public Empresia offer checkout does not create a pre-existing billing_invoices row before PayPal*: its primary protection is the verified seller/order boundary. Do not claim the invoice guard is wired to an obsolete billing route.
8. Only after confirmed E2E, staging RLS, merchant match, webhook/idempotency and refund handling, consider a separate explicit authorization for production rollout. This PR is **not** that authorization.

## Sandbox callback and executable preflight
The checkout now uses `EMPRESIA_PAYPAL_SANDBOX_RETURN_ORIGIN` for PayPal Sandbox and rejects a callback pointing to the public Empresia portal. The buyer UI accepts sandbox authorization URLs only outside the production hostname; the backend only accepts the exact PayPal host for its current mode.

An opt-in, **read-only** external Sandbox preflight script has been added:
```sh
# Run only in a dedicated QA environment with secrets injected securely.
PAYPAL_SANDBOX_PREFLIGHT_ENABLED=true PAYPAL_ENVIRONMENT=sandbox \
  node scripts/paypal-sandbox-preflight.mjs
```
Expected secure environment keys: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `EMPRESIA_PAYPAL_PLATFORM_TENANT_ID`, `EMPRESIA_PAYPAL_MERCHANT_ID`, `EMPRESIA_PAYPAL_SANDBOX_RETURN_ORIGIN`, `PAYPAL_SANDBOX_SUPABASE_URL`. They MUST reference Sandbox and a non-production Supabase QA deployment. The script exchanges an OAuth token with **PayPal Sandbox** and reads the configured webhook, checking its QA URL and subscribed event types. It **creates no order, no subscription, no capture and no charge**. It reports merchant/payee and payment completion as unverified until a real buyer Sandbox test follows.

`tests/paypal-sandbox-preflight.test.mjs` mocks this procedure and explicitly rejects production URLs and live mode. This mocked test is not evidence of a real PayPal API call.

## Real Sandbox proof status
**NOT EXECUTED** as of 2026-12-07. No verified PayPal Sandbox API credentials, webhook and isolated QA deployment were available in the inspected connected surfaces. Local/CI tests use synthetic data; they are not evidence that PayPal accepted a payment.

Official references:
- https://developer.paypal.com/api/orders/v2
- https://developer.paypal.com/api/rest/webhooks/rest/
- https://developer.paypal.com/api/rest/authentication
