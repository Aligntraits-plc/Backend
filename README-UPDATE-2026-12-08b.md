# AlignTraits backend update, 8 December 2026 (second)

Replaces this morning's 8 December zip and includes it, plus the 7 December fix. Push this
backend first, then the frontend. Unzip at the root of the Backend repository and push.
No migration.

Sign up with an email code (approved design, 8 December):
* The sign up email now carries a 6 digit code instead of the Verify Email link. Subject:
  "Your AlignTraits code: 123456", so the code shows in the phone notification. Same email
  look as before. It says "Hello," when there is no name yet, "Dear <name>," otherwise.
* A code lasts 10 minutes. After 5 wrong tries it stops working and the student taps
  Resend OTP. New codes: at most one a minute and 5 an hour per email.
* New POST /api/v1/auth/verify-email-code {email, code}. A right code verifies the email and
  signs the student in (returns a token), so they go straight to the bio data form.
* New POST /api/v1/auth/resend-email-code {email}. Resend OTP now really sends a code. The
  reply never says whether an account exists.
* Log in before verifying: sends a new code and replies EMAIL_NOT_VERIFIED, "We have sent you
  a new code." (was "a new link"). The site then opens the code screen.
* Old links already in inboxes still work until they expire, with the same 5 tries limit.

Settings, Academic records (from this morning): PATCH /student/settings/academic-details and
DELETE /career/predicted.
From 7 December: the catalogue universities list in Invite a university.

Files: src/services/authService.ts, src/services/mailServices.ts,
src/controllers/authController.ts, src/routes/authRoutes.ts,
src/views/email/welcomeEmail.ejs, src/routes/rolesRoutes.ts, src/routes/careerPathRoutes.ts,
src/services/studentSettingsService.ts, src/services/admission/predictedResults.ts,
src/services/university/adminSide.ts
Checks: email code tests 22 of 22 (database and email stubbed); type check unchanged.
Watch after deploy: send yourself a sign up to check the email arrives and the code works.
