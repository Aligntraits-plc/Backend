# AlignTraits backend update: Career path rebuild

Push this one first, then the frontend zip.

## How to apply
1. Unzip at the root of the Backend repository and let it replace the files. Only changed and new files are inside (17 files under src).
2. Commit and push. Railway rebuilds as usual.

No new packages. No Prisma migration. The new tables are created on first use:
career_reports, career_report_feedback, school_admission_data, predicted_results.

## What it adds
* Career survey part 1: 15 personality statements, scored into five traits (0 to 100).
* The personality report, written without any AI model. Each student gets their own wording from a seeded mix of sentence libraries, their scores and their careers.
* One retake every 7 days (429 with the date if they try sooner).
* Course matches per career: GET /career/courses?career=IT
  * Estimated chance: 50% at the cut off, 95% ("Very likely") at 25% above it, never 100%. Reach 10 to 49%, Realistic match 50 to 79%, Safety net 80% and above.
  * Effective cut off: the course cut off (sum of JAMB subject scores) plus a demand margin for popular courses (halved at private universities) and a school margin from applicants per place.
  * Always three tiers: other careers on the report fill a gap ("From a related career"), a high scorer gets their most competitive course as Reach, and an empty Safety net becomes "Ways to a safe option".
  * Locked until subscribed: only counts leave the server. The first unlocked visit fills EMPTY dashboard slots only.
* Predicted results for students without WAEC or JAMB: GET and POST /career/predicted. Average of two terms gives a WAEC grade, predicted UTME is average x 0.85 shown as a range of plus or minus 15, and matches use the low end.
* Dashboard and school portal tiers now use the same chance rules as the course page.
* Parent link: GET /reports/parent/:token/courses and POST /reports/parent/:token/unlock ("Unlock for <name>"). The parent pays the student's Local plan on Paystack and comes back to the same career.
* Admin: GET /admission-data, POST /admission-data/upload (preview first, then ?confirm=1), GET /admission-data/report-feedback.

## Optional setting
PREDICTED_UTME_FACTOR, default 0.85 (allowed 0.5 to 1).

## After it is live
Open Admin, Admission data and upload the public universities file and the cut offs and demand file exactly as they are. Check the preview, then save. Until then, courses show no ranking and no school margin.

## Worth knowing
* The parent unlock is the normal Local plan subscription, so it renews monthly on the parent's card until cancelled. The page says so.
* xlsx reaches the server through @types/xlsx, the same way the existing bulk upload uses it. If you ever install with dev packages left out, add xlsx to dependencies.
* Departmental aggregate cut offs (UTME plus Post UTME) are not used yet. They wait for your per course cut offs.

## Checks run
Type check at the existing baseline, every new module loads, and unit tests: admission rules 12 of 12, report writer 15 of 15, chance, predicted results and rankings 24 of 24.
