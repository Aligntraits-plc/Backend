# AlignTraits backend update (22 Dec 2026): delete account, students on the team, Team activity

Copy these files over the same paths in the backend repo and redeploy on Railway. Deploy after aligntraits-backend-datacheck-2026-12-22.zip, then deploy the matching frontend zip. New tables (account_deletions, team_activity, staff_students) are created by themselves on first use. Nothing to run by hand.

After deploying, remove WETRO_API_KEY from Railway. Nothing uses it now.

## 1. Deleting an account
- A student deletes their own account in Settings, Password and security, with their password. Students who signed up with Google and never set a password type DELETE instead.
- The account is deleted 3 days later unless they tap Keep my account. Until then everything works as usual. A check runs every 10 minutes and deletes accounts whose 3 days are over.
- Two emails: "will be deleted on ..." (with Keep my account) when they ask, and "has been deleted" when it is done.
- Admins see a pending deletion on the student's profile and can cancel it. Super admins can delete a student's account straight away, with a reason and the student's email typed to confirm.
- What is deleted: results, reports, career and course matches, saved courses, applications, profile, parents and guardians, school link, private chats and Team messages. Parent report links stop working because the report is gone.
- What is kept: payment records and partner referral records, without the name or email. They move to one shared "Deleted student" account that can never sign in and is hidden from the Students list. Community posts stay and show as "Deleted student".
- The deletion record keeps only the account id, the dates, who asked and the reason.
- Everything happens in one database transaction, so a failure leaves the account as it was.
- Only student accounts can be deleted this way. A team member must be removed from the team first.
- New routes: GET, POST and DELETE /account/deletion; GET /admin/students/:id/account; POST /admin/students/:id/deletion/cancel (admins); POST /admin/students/:id/delete (super admins).
- To pause the 10 minute check, set ACCOUNT_DELETION_SCHEDULE=off.

## 2. Students on the team
- A super admin can now invite an email that already has a student account as admin, super admin or content manager. The success message says they keep their results, plan and payments.
- When they accept, the same account gets the team role. A student who signed up with Google sets a password on the invitation page, so they can sign in to the admin panel.
- They show in the Students list with a Team tag, and in the team list as "Also a student".
- Remove from team makes them a student again with all their data. Staff who were never students are removed as before.
- Counsellor and university invitations still need a work email.

## 3. Team activity (super admins)
- Every change made in the admin panel by admins, super admins and content managers is written down: who, what, when and the area. Admin sign ins are written down too, with the browser and system, for example "Chrome, Windows". No location is looked up.
- Areas: Students, Courses, Review queue, Community, Team, Automate, Sign in, Partners, plus Content, Website and Requests for actions the design didn't cover (quiz, news, scholarships, website sections, listing requests).
- Course edits say what changed, for example "changed tuition for Nursing Science, Lakeside University from ₦1,250,000 to ₦1,380,000".
- Entries can't be edited or deleted: the database refuses it. They are kept for 12 months, then removed by a daily clean up.
- It records actions from the day this is deployed. Nothing before that.
- New routes: GET /admin/team/activity (filters: person, area, when, search, before), /admin/team/activity/people (staff cards: last active, actions in the last 7 days), /admin/team/activity/areas and /admin/team/activity.csv. The CSV never starts a cell with = + - or @, so it can't run as a spreadsheet formula.

## 4. Wetrocloud switched off
- /wetrocloud/eligible and POST /career/answers now answer 410 "This address is no longer used." The career report, careers and courses already use AlignTraits' own rules and Ally.

## Files
- New: src/services/accountDeletion.ts, src/services/teamActivity.ts, src/routes/accountRoutes.ts.
- Changed: src/app.ts (activity log on every change request, deletion schedule), src/api/index.ts, src/services/inviteService.ts, src/services/superAdminServices.ts (Remove from team, Students list tags), src/services/schoolService.ts (course edit sentence), src/routes/careerPathRoutes.ts.

## Checks
Typecheck: no new errors. Tests: delete account, students on the team and Team activity 95 of 95 (new, against a real Postgres database); Automate 67, Ally in team messages 23, data check 50, course page 37, and the matching, rules, plans, quiz, university and sign in suites all pass.
