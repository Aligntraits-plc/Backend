# AlignTraits backend update: Career path, 1 December 2026

This replaces the career path backend zip of 30 November. If you already pushed that one,
pushing this on top is fine. Push the backend first, then the frontend zip.

## How to apply
1. Unzip at the root of the Backend repository and let it replace the files (17 files under src).
2. Commit and push. Railway rebuilds as usual.

No new packages and no Prisma migration. Tables are created on first use:
career_reports, career_report_feedback, school_admission_data, predicted_results.

## What changed since 30 November
* Feedback: question 1 is now rated 1 to 4 (no middle number). The pop-up can open on up
  to 3 visits per report until it is answered.
  POST /career/report/feedback/shown replaces /career/report/feedback/skip.
* Admission report: the three courses saved on the student's dashboard (Reach, Realistic
  match, Safety net) with today's estimated chance, for the parent link and the printout.
  * New: GET /career/saved-courses
  * The parent report now includes `admission` with a status:
    * noResults: no JAMB or predicted results yet
    * locked: not subscribed, so only a count is sent
    * noneSaved: subscribed, but no courses saved yet
    * ready: the saved courses
* An expired parent link answers with code EXPIRED, which the frontend sends to the home page.

## Everything else in the career path (unchanged since 30 November)
Survey part 1 and the personality report written without AI, 7 day retake, course matches with
estimated chance (95% cap) and three tiers, predicted results, the parent "Unlock for <name>",
and the Admin admission data upload.

## After it is live
Upload both research spreadsheets in Admin, Admission data.

## Checks run
* The type check shows no new errors.
* Every changed module loads.
* Unit tests: admission rules 12 of 12, report writer 15 of 15, chance and predicted results 24 of 24.
