# AlignTraits backend update, 6 December 2026

Builds on the 4 December update, which is already on GitHub. Unzip at the root of the Backend
repository (15 files) and push. Push this before the frontend. Nothing to delete.
This note is named README-UPDATE-2026-12-06.md so it doesn't replace the repository's own README.md.
(The 4 December zip's README did replace it: restore yours from GitHub history if you want it back.)

## University partners (new)

Tosin's decisions, 5 December 2026:
* Universities see the email, state and date of every student a course was recommended to.
* Easy apply needs the student's own consent only (no parent step).
* Partner courses show to subscribed students only.
* The full career report goes with an application only when the student ticks it.

### How it works
* A partner university is linked to its university in the course catalogue. Its staff sign in at
  /university/login with a new role, UNIVERSITY: OWNER, OFFICER (admissions officer) or VIEWER.
* A university's courses can be shown when it is ACTIVE, the owner has accepted the data
  agreement, a plan is running with recommendations left, and no applicant has waited more than
  9 days for a reply. Otherwise its courses stop showing on their own.
* Course matches: a live partner course among a subscribed student's matches gets the
  "Partner university" label. At most one per tier, never one of the top three, shows in the
  "Partner universities you fit" row with Easy apply. A course above the student's yearly budget
  (Financing) is not offered. Tiers and chances are never changed by a plan.
* A qualified recommendation counts once per student, per course, per plan, only after the card
  was on the student's screen (the page reports it; the server checks an offer was made in the
  last 48 hours).
* Easy apply saves a copy of exactly what the student agreed to share. The university's owners
  and admissions officers get an email. Opening a profile is recorded.
* Universities add courses and fee changes; AlignTraits checks each one. Approving links it to a
  catalogue course and sets that course's yearly price to tuition plus other compulsory fees.
  A live course keeps showing the approved version while a change is checked.
* Plans (from the proposal): Pilot 100 for ₦50,000, Growth 500 for ₦200,000, Partner 1,500 for
  ₦525,000. Paid by bank transfer; an admin starts the plan with the transfer reference.
  The payment code is not touched.

### New tables (made at start up, safe to run again)
partner_universities, uni_staff, uni_plans, uni_courses, uni_offers, uni_recommendations,
uni_course_opens, uni_applications, uni_profile_views; role_invites gains universityId and
uniRole; the Roles enum gains UNIVERSITY. The SQL is in src/services/university/universityTables.ts
and matches prisma/schema.prisma.

### Routes
All listed at the top of src/routes/universityRoutes.ts (students, university portal, admin).

## Files
New: src/routes/universityRoutes.ts, src/services/university/ (core, studentSide, portalSide,
adminSide, universityTables).
Changed: prisma/schema.prisma, src/api/index.ts, src/app.ts, src/middlewares/auth.ts,
src/services/admission/courseMatchService.ts, src/services/authService.ts,
src/services/inviteService.ts, src/services/roles.ts, src/services/rolesTables.ts.

## Checks
* Type check: no new errors (the same 7 older ones remain).
* The table SQL ran twice on Postgres 16 and every column matches the Prisma models.
* Unit tests: university rules 7 of 7; earlier suites 25, 6, 10 and 9 still pass.
* Not tested against a real database or real emails here: try it first with one test university.
