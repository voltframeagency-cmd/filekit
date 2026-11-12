# FileKit Pre-Launch Deployment Runbook & Environment Isolation Reference

## 1. Current Launch Status
- **Production Launch**: **ON HOLD** until the production domain is purchased next month.
- **Sandbox Billing Milestone**: **CLOSED & VERIFIED** (`ea3d378`). Do not rebuild or restart sandbox billing work.
- **Live Stripe Payments**: **BLOCKED** (`BILLING_LIVE_PAYMENTS_ENABLED="false"`).

---

## 2. Verified Commits & History
| Commit | Scope | Summary |
|---|---|---|
| `afe92d1` | Production D1 & Worker | Provisioned `filekit-billing-prod` D1 (`0001_billing_job_passes.sql` applied, 0 test rows) and deployed `filekit-office-worker-prod` with fault injection disabled |
| `692da22` | Environment Isolation | Separated `wrangler.toml` (staging) and `wrangler.production.toml` (production) after catching and remediating the `[env.production]` Pages binding collision |
| `ea3d378` | Pinned Deployment Scripts | Added `scripts/deploy_pages.mjs` (`npm run deploy:staging` and `npm run deploy:prod`) with pre-deploy binding assertions |

---

## 3. Environment & Resource Mapping

| Tier | Cloudflare Pages Project | Pages Config File | Bound D1 Database | Bound Office Worker | Live Charging |
|---|---|---|---|---|---|
| **Staging** | `filekit-staging` (`https://filekit-staging.pages.dev`) | `wrangler.toml` | `filekit-billing-d1` (`682e90a1-f70f-41a4-a60c-ecc928c9f057`) | `filekit-office-worker-canary` (`7608b739-4262-40af-af2b-92973684aa39`) | Blocked (`BILLING_LIVE_PAYMENTS_ENABLED="false"`) |
| **Production** | `filekit-prod` (awaiting domain purchase) | `wrangler.production.toml` | `filekit-billing-prod` (`c8890d8e-4632-453c-9a1d-102a0bff0e14`, `0` rows) | `filekit-office-worker-prod` (`624f1857-5855-4e20-bb9c-db380fb6ef43`) | Blocked (`BILLING_LIVE_PAYMENTS_ENABLED="false"`) |

> **Operational Note on `scripts/deploy_pages.mjs`**:
> For `npm run deploy:prod`, the script backs up `wrangler.toml`, copies `wrangler.production.toml` into `wrangler.toml`, runs `wrangler pages deploy out --project-name filekit-prod`, and restores `wrangler.toml` in a `finally` block. A `finally` block restores configuration during normal completion and handled failures; it cannot guarantee restoration after a forced process termination (`SIGKILL`) or machine crash. **Never run concurrent deployments from the same working directory.**

---

## 4. Next-Month Domain Cutover & Launch Checklist

When the production domain is purchased next month, execute these steps in exact sequence:

1. **Bind Custom Domain**:
   - Attach the purchased domain to Cloudflare Pages project `filekit-prod` and Worker route (if applicable).
   - Update `CANARY_WORKER_URL` in `wrangler.production.toml` if custom worker routing is used.
2. **First Production Pages Deployment & Binding Verification**:
   - Run `npm run build` followed by `npm run deploy:prod`.
   - Verify in Cloudflare Dashboard / deployment output that `filekit-prod` is bound to `filekit-billing-prod` (`c8890d8e-4632-453c-9a1d-102a0bff0e14`) and routes Office conversions to `filekit-office-worker-prod`.
   - Confirm `BILLING_LIVE_PAYMENTS_ENABLED` is still `"false"` during initial smoke testing.
3. **Live Stripe Configuration**:
   - Configure `STRIPE_LIVE_SECRET_KEY` and `STRIPE_LIVE_WEBHOOK_SECRET` as encrypted secrets on `filekit-prod` (`npx wrangler pages secret put ... --project-name filekit-prod`).
   - Register the live Stripe webhook endpoint (`https://<production-domain>/api/billing/webhook`) for `checkout.session.completed`, `charge.refunded`, and `charge.dispute.created`.
4. **Controlled Live Payment Cutover**:
   - Set `BILLING_LIVE_PAYMENTS_ENABLED="true"` in `wrangler.production.toml` and redeploy via `npm run deploy:prod`.
   - Execute one real €4.90 live checkout, verify Job Pass issuance in `filekit-billing-prod`, verify one premium conversion, and refund the test charge to verify live webhook revocation.

