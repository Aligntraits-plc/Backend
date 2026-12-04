# AlignTraits backend update, 4 December 2026

Replaces the 3 December zip and every earlier one: it holds all backend changes since the code
now on GitHub. If you already pushed the 3 December zip, this one is still safe to unzip on top.
Unzip at the root of the Backend repository (35 files plus docs/) and push.
Push this BEFORE the frontend. Nothing to delete. Payment code is not changed.

## What happens at the first start after deploy
* New tables are created when first needed: financial_interests, referral_partners,
  partner_referrals, partner_payouts, news_sources, news_items, exam_questions,
  exam_attempts, exam_seen, school_flags, user_last_seen, app_flags.
* One results record per student: duplicates are merged (originals copied to
  academic_records_merged first), then a unique rule stops new duplicates.
* Once only: 50 starter practice questions (English, Mathematics, Physics, Chemistry,
  Biology), 4 news sources and 6 real news stories with summaries are added, and the UTME
  2027 and WASSCE 2027 events get the latest facts. Each runs one time (recorded in app_flags).
* A minute after start, and every 6 hours, the news sources are fetched. New headlines wait
  in Admin, Community, News. Set NEWS_FETCH=off on Railway to stop this.

## New on 4 December
* Practice exams list every Nigerian senior secondary subject the exam offers
  (src/services/practiceExam/subjects.ts). A subject with no questions yet comes back with 0
  and shows as "Coming soon".
* At least 40 questions a subject in every mode. Exam mode keeps the real paper: JAMB 60 for
  Use of English and 40 for each other subject (180 for four), WAEC 50 a subject. Until the
  bank holds that many, a try uses what there is and the setup screen says so.
* The question upload tidies subject names ("Use of English" and "English Language" become
  English, "Principles of Accounts" becomes Financial Accounting, CRS, IRS and so on).

## From 3 December
* Referral partners (src/services/partnerService.ts). Link aligntraits.com/p/SLUG. First link
  wins and never changes; students never see it. 30% of each student's FIRST monthly Local or
  Global payment, read from the transactions table. Payouts recorded by admins. Monthly
  statements.
* Partner school insights (schoolInsightsService.ts): health, alerts, a page per school.
  Counsellor "last seen" is recorded from today (auth middleware, at most hourly).
* Education news (newsService.ts): approved sources, admin publishes with a summary.
* Practice exams (practiceExam/): question bank, shuffled tries, server clock, marking,
  review, and a what-if on course matches with the practice score (nothing saved).
* Ambassador flags (schoolFlagService.ts): a school ambassador flags a message's author in
  the school channel; the counsellor keeps or removes. Only counsellors give school codes.
* From 2 December: financial interest lists, one results record, school code rule, security
  batch, high scorer change.
* All routes are listed at the top of src/routes/growthRoutes.ts.

## Adding practice questions
docs/practice-questions-template.csv shows the columns. The upload route is
POST /api/v1/admin/exams/questions (content team; add ?confirm=1 to save). An admin screen for
it still needs a design: see the review doc.

## Checks run
* Type check: no new errors (the 7 older ones are unchanged).
* Unit tests: practice exam picking, shuffling and marking, CSV and news feed reading
  25 of 25 (new: 40 a subject, the 180 paper, the subject list, name tidying); practice score what-if 6 of 6; course picking 10 of 10; results merge 9 of 9.
* The new tables' SQL ran twice on Postgres 16 with no errors.
