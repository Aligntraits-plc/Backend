# AlignTraits backend update, 2 December 2026 (full day)

This zip holds every backend change from today, so it replaces the morning zip
(aligntraits-backend-2026-12-02.zip). Use this one whether or not you pushed the morning one.
Unzip at the root of the Backend repository (21 files) and push. Push this BEFORE the frontend.
Nothing to delete. No payment code is changed.

## What happens at the first start after deploy
1. One results record per student. Students with two or more academic records are merged
   into one. Every original row is first copied into a new table, academic_records_merged,
   so the merge can be checked or undone. Then a unique rule on userId stops duplicates.
   The server log shows a line like "Results: 3 students had more than one record; 3 merged."
2. A new table, financial_interests, is created when it is first needed.

## What changes
* High scorers always get three courses (morning change).
* Loans and Income share "Register interest" save to financial_interests with a type.
  Admin Requests, Loan interest shows loan entries only. Old waitlist emails stay in Waitlist.
* When a counsellor removes a student ("Not our student?"), the school's code is taken back:
  the school plan ends and the seat returns to the code. Paid plans are never touched.
  A removed student can't use that school's code again unless the school adds them back.
* Security:
  - The visitor survey (POST /career/answers/server) can't overwrite an account that has a
    password; it replies LOGIN_REQUIRED. Limited to 10 per device per hour.
  - POST /users/lookup limited to 20 per device per 10 minutes. GET /users/email/:email removed.
  - Errors with status 500 reply "Something went wrong on our side"; no stack traces unless
    NODE_ENV=development.
  - package.json postinstall no longer runs "prisma db push --accept-data-loss".

## Checks run
* Type check: no new errors (the 7 older ones in eligibilityServices, schoolmodel and
  dashboardService are unchanged).
* Unit tests: course picking 10 of 10, results merge 9 of 9.
* The merge SQL, archive table and unique rule were run on a local Postgres 16.

## Worth knowing
* app.ts has `trust proxy` set to true. Rate limits use the visitor's address, which a
  visitor can fake with that setting. If Railway uses one proxy, set it to 1. I left it,
  because a wrong value would put every visitor behind one address.
