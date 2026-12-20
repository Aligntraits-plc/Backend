# AlignTraits backend update #2 (20 Dec 2026): plans, practice exams, guardian prompt

Deploy this after the first backend zip of today (aligntraits-backend-2026-12-20.zip) and before the frontend zip. The new plan names are added to the database automatically the first time someone opens a plan. There's nothing to run by hand.

## What's in it

1. **Two new plans: 3 months for ₦3,700 and a full year for ₦9,900**
   - src/services/monthlyPaymentService.ts, src/controllers/monthlyPaymentCtl.ts, src/services/paymentServices.ts, prisma/schema.prisma
   - One payment, no automatic renewal. Paystack offers card, bank transfer and USSD. Paystack only renews cards automatically, so these plans don't renew.
   - Paying again before the plan ends adds the new time on top of the time left.
   - A payment is only counted once, even if Paystack sends it twice. A payment smaller than the price is refused.
   - The receipt email goes out as before.
   - People already on a monthly plan keep it until it ends. Their renewals still work.
   - Any other plan name is refused with "Choose 3 months or a full year."

2. **A parent can pay from the parent report**
   - src/services/monthlyPaymentService.ts, src/services/studentHomeService.ts
   - The parent picks 3 months or a full year (full year is selected first), then pays with Paystack.
   - The receipt goes to the parent's email. The plan goes on the student's account.

3. **Practice exams are for subscribers**
   - src/services/practiceExam/practiceExamService.ts
   - Starting a paper needs an active plan: 3 months, full year, monthly or a school plan.
   - A free student gets "Subscribe to start practice exams." The frontend shows the plans at that point.
   - Staff accounts can still start papers to check questions.

4. **Ask for a parent or guardian after results**
   - src/services/studentHomeService.ts
   - The dashboard data now says when to show "Add a parent or guardian". That's once the student has added results, until a parent or guardian email is saved.

5. **New plan names everywhere plans are checked**
   - src/services/schoolCodeService.ts, src/services/partnerService.ts
   - A student on 3 months or a full year is treated as paid when they enter a school code, and in the university portal ("3 months", "Full year").

## Checked
- 16 new checks pass for the plans: prices, one payment, adding time, paid twice, paid too little, failed payment, parent payment, refused plan names.
- Practice exams 68 of 68 (5 new for subscribers only).
- Today's earlier checks 33 of 33, course page 37 of 37, sign in 11 of 11.
- Type check: no new errors.

## Deploy
Copy the files to the same paths, commit and push. Railway redeploys.
