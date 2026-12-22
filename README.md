# AlignTraits backend update (22 Dec 2026): data check twice a year, changed courses, Ally on reports

Copy these files over the same paths in the backend repo and redeploy on Railway. Deploy after every earlier zip of 20, 21 and 22 Dec (the last one was aligntraits-backend-automatefix-2026-12-21.zip). Then deploy the matching frontend zip. New tables (course_changes, course_suggestions, course_change_seen, school_ranking_updates, ally_course_picks) are created by themselves on first use. Nothing to run by hand.

## 1. Course and university data check (replaces the weekly fee check)
- The year, West Africa Time: round 1 from 1 January to 31 March and round 2 from 1 July to 30 September check every university. A catch-up week follows each round (1 to 7 April, 1 to 7 October). Off the rest of the year.
- It runs every day at 3:00 a.m. during a round. Each run checks the universities left divided by the days left, so the round always finishes, even after days with Automate off. A university that fails is tried again the next day. The catch-up week finishes anything left over and looks for new universities again.
- For each university it checks tuition, acceptance fee, cut-off (the total of the UTME subject scores), UTME subjects (with options such as Chemistry or Biology), O'level subjects and grades, the course page link, and courses no longer offered. It also looks for courses we don't have, and the Times Higher Education and uniRank positions in Nigeria.
- Once a round it looks for NUC-licensed universities we don't have. When you approve one, its courses are looked for straight away and arrive as New course drafts.
- Sources: the university's own site first, then JAMB, NUC and well-known education sites. Drafts from other sites are labelled "Unofficial source". Course page links and "no longer offered" only count from the university's own site. Rankings only count from the ranking body's own site.
- Requirement, cut-off, new course, new university and "no longer offered" drafts always need a person, even with Auto approve on. Fees, course page links and rankings can go live on their own if you switch Auto approve on.
- Data check drafts now wait 90 days in the Review queue (others still 14). A draft you reject isn't drafted again for 4 months.
- Rankings stay admin only until the first full round has checked every university. Then the approved ones show on course cards with the ranking body and year.
- Run now outside a round is an extra check and doesn't use up the next round.
- Cost: about $0.05 a university, so roughly $14 to $25 a round, depending on how many courses each university has.

## 2. "This course changed"
- Every change to a course's fees, cut-off or requirements is recorded, whether you approve a draft or edit the course in Schools and courses or the admission logic upload.
- A student who saved the course, or was shown it as one of their top picks, sees one note on the dashboard and on the course page, until they tap "Re-check my matches" or "Not now".
- New routes: GET /career/changes and POST /career/changes/seen. The course page now sends changedAt and changedWhat; saved courses send changedAt.

## 3. Ally on reports
- A new Automate feature with three switches: personality report, career picks, course picks.
- Report and careers: when a student finishes the survey, Ally writes the report and picks the 4 careers from the careers AlignTraits has courses for. No name or email is sent. The older career record and the survey reply are kept in step with Ally's careers.
- Course picks: Ally chooses the Reach, Realistic match and Safety net picks for a career, only from the courses the rules put in that tier, each at a different university, with a one line reason. The admission check, chances, costs and labels stay with the rules. A practice score what-if always uses the rules. The parent link only uses picks already made.
- Every answer is kept, so the page, the parent link and the printout match. If Automate or the part is off, the credit or budget runs out, or Ally takes longer than 8 seconds (ALLY_REPORT_TIMEOUT_MS), the rules decide.
- Students see no AI label, as you decided on the design.

## Files
- New: src/services/automation/dataCheck.ts, courseChanges.ts, allyReports.ts.
- Changed: automation/features.ts, service.ts, store.ts; admission/courseMatchService.ts, coursePageService.ts; careerReport/careerReportService.ts; careerPathService.ts; schoolService.ts and admissionLogicServices.ts (record admin course edits); routes/careerPathRoutes.ts.

## Checks
Typecheck: no new errors. Tests: data check, changed courses and Ally on reports 50 of 50 (new); Automate 67 of 67; Ally in team messages 23 of 23; course page 37, matching, rules and report writer suites all pass.
