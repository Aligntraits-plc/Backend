# AlignTraits backend update (23 Dec 2026): launch fixes

Copy these files over the same paths in the backend repo and redeploy. It works with the website that is live now, so it can go up today. The website zip follows once the designs are approved. No new Railway settings and no database changes.

## Ally on reports
- New reports and picks: Ally answers straight away instead of using up its limit on thinking first, has more room to write, and gets up to 20 seconds for a report and 12 for course picks (was 8).
- If one part of Ally's answer can't be used, only that part comes from the template.
- Reports already made are not rewritten.
- The other Automate features had the same short limits and are fixed too. If ALLY_REPORT_TIMEOUT_MS is set on Railway, remove it.

## Payments
- A payment is marked done and the plan switched on together, so a student can't pay and stay locked.
- A failed payment no longer charges another saved card or a direct debit.
- New: POST /monthly/payment/check { reference } tells the page after Paystack whether a payment is paid, waiting or failed, and switches the plan on if Paystack's notice is late. The current website doesn't use it yet.

## Security and privacy
- Upload history sends only the names of staff.
- Visitors and students get the course list without admission requirements, cut-offs and admin rules. Staff still get everything. GET /school/courses?short=1 is a smaller list for the search page.
- Profile photos: images only, up to 5 MB.
- The old /survey addresses are switched off.
- Limits per network address are higher, because many students on one mobile network or in one school lab share an address. The 5 wrong codes and 1 hour sign in lock per email are unchanged.

## Files
- src/controllers/monthlyPaymentCtl.ts
- src/controllers/schoolController.ts
- src/middlewares/rateLimit.ts
- src/middlewares/uploads.ts
- src/routes/authRoutes.ts
- src/routes/careerPathRoutes.ts
- src/routes/monthlyPaymentRoutes.ts
- src/routes/schoolRoutes.ts
- src/routes/surveryRoutes.ts
- src/routes/userRoutes.ts
- src/services/automation/allyReports.ts
- src/services/automation/claude.ts
- src/services/careerReport/careerReportService.ts
- src/services/monthlyPaymentService.ts
- src/services/schoolService.ts
