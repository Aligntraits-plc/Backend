# AlignTraits backend update, 24 December 2026: Google Play payments

For the Play Store version of the app only. Paystack, the website and the test app do not change.
Upload the `src` folder at the root of the Backend repository (6 files) and push. Railway redeploys by itself.

**It is off until you add a key.** Pushing it now is safe: nothing is sold through Google until then.
No database steps: one small table, play_purchases, is added by itself with the first Google payment.

## What it does

1. `GET /monthly/payment/google` tells the app whether Google payments are on.
2. `POST /monthly/payment/google/confirm` checks a payment with Google, then switches the plan on once.
   Another student cannot use the same payment, and a made up one is refused.
3. Every hour: finishes any payment that was cut off, reads Google's fee, and takes a plan's time back
   when Google refunds it. Time from other payments stays.
4. Admin, Finance lists these payments as "Google play", with Google's fee.

## Later, when the company Play Console account is ready

1. In Play Console, make two one-time products, for Nigeria: `full_year` at 9,900 naira and `three_months`
   at 3,700 naira. The names must be exactly these. They can never be changed.
2. In Google Cloud, make a service account and download its JSON key. In Play Console, invite that account
   with permission to view financial data and manage orders.
3. On Railway, add the variable `GOOGLE_PLAY_KEY` and paste the whole file. Never put it in the code, in
   the app or in a chat.

To stop selling through Google at any time, delete `GOOGLE_PLAY_KEY`. But first let waiting payments
finish: Google refunds any payment we do not confirm within 3 days.

## Files

- src/services/googlePlay.ts (new)
- src/services/monthlyPaymentService.ts
- src/services/finance/financeService.ts
- src/jobs/financeJob.ts
- src/controllers/monthlyPaymentCtl.ts
- src/routes/monthlyPaymentRoutes.ts
