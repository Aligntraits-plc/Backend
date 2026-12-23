# AlignTraits backend update (23 Dec 2026): better career and course picks, Nursing and Pharmacy, Add a career

This replaces aligntraits-backend-careers-2026-12-23.zip, which was not deployed. It includes everything from it.

Copy these files over the same paths in the backend repo and redeploy. Deploy this BEFORE the frontend zip of the same day: the older backend can't score the reworded questions, so students would get weaker career picks. No new Railway variables. One new table (added_careers) is created on its own the first time a report is opened.

## Course picks
- Courses shown for a career now come from that career first, then only from closely related careers. Marketing can no longer show Biomedical Engineering.
- This applies straight away, to old and new reports.

## Career picks (new reports only, reports already made keep their careers)
- Careers are ranked by the student's answers, the subjects they can apply with, and their personality scores.
- Only careers AlignTraits has courses for can appear.
- Nursing and Pharmacy are careers of their own. Healthcare keeps medical laboratory science, physiotherapy, public health, radiography and nutrition.
- With Ally on reports switched on, each strength and area for growth must be based on that student's own answers and scores.

## Add a career
- GET, POST and DELETE /career/report/careers: the list to choose from, add one, take one off.
- Added careers open the same course page, show on the parent link, stay after a retake, and are deleted with the account.

## Survey
- Scores the two new questions: favourite subjects, and the work they would like to do every day.
- The career setback question is no longer asked, but it still scores for anyone part way through the old survey. Consulting now comes from "Leading teams and making decisions".

- 10 questions are reworded for SS2 and SS3 students. The old and new wording score the same, so surveys already open still count.

## Emails
- The sender name is now AlignTraits (was Aligntraits) on welcome, password, payment and other website emails. The address is unchanged. Nothing else about payments changed.

## Files
- New: src/services/careerReport/careerRanking.ts
- Changed: src/routes/careerPathRoutes.ts, src/services/admission/courseMatchService.ts, src/services/automation/allyReports.ts, src/services/careerPathService.ts, src/services/careerReport/careerReportService.ts, src/services/careerReport/reportWriter.ts, src/services/mailServices.ts, src/services/monthlyPaymentService.ts (sender name only), src/types/careerPersonalityData.ts
