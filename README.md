# Backend update, 30 November 2026 (quick fixes)

Copy these files into the backend repository over the existing ones, keeping the folders as they are, then push. Push the backend before the frontend.

## What changes
1. JAMB cut-off is the sum of the course's JAMB subject scores (50, 50, 50, 50 gives 200). The student's four JAMB subjects must match the course, including options such as "Physics/Biology". The old check passed everyone. New shared file: src/services/admission/admissionRules.ts.
2. O'level checks accept students who list more subjects than the course needs, and understand options and common subject names (Maths, Use of English, CRS/IRS).
3. Partner schools can be archived (keeps students, results and payments, stops the code, removes counsellor accounts so their emails can be invited again) or deleted (only when the school has no students and no payments). Both need the school's name typed to confirm and are logged in partner_school_removals.
4. Counsellor invites and password resets now point to /school-portal/login.

## Database
A new nullable column partner_schools.archivedAt and a new table partner_school_removals. Both are created automatically when the server starts. Nothing is deleted.

## Settings
Optional: UTME_NATIONAL_MINIMUM (default 150) is used only for a course with no JAMB scores on record.

## Files
prisma/schema.prisma
src/routes/rolesRoutes.ts
src/services/admin/adminPasswordResetService.ts
src/services/admission/admissionRules.ts (new)
src/services/eligibility/serverEligibilityService.ts
src/services/eligibilityServices.ts
src/services/inviteService.ts
src/services/mailServices.ts
src/services/partnerSchoolService.ts
src/services/rolesTables.ts
src/services/studentInsights.ts
