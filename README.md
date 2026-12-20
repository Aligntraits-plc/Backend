# AlignTraits backend: sign in fix (19 Dec 2026)

Backend only. No database changes, no wording or design changes. The frontend does not need a new deploy.

## What was wrong
1. A browser that was already signed in to AlignTraits (for example you on the admin panel) was refused by the server on every sign in and forgot password request with "Access denied, already logged in". The school portal showed this as "Incorrect email or password", and forgot password silently sent nothing.
2. Staff sign in and staff forgot password looked for the email exactly as typed. A capital letter or a space (phones often add one after a suggested email) meant the account was not found.

## Files (copy into the backend repo at the same paths, replacing the old ones)
1. src/middlewares/auth.ts
   Sign in, sign up and password reset routes now ignore an old login in the browser instead of refusing. Signing in again simply replaces it. Applies to students, counsellors, university staff and admins.
2. src/models/userModel.ts
   New findAccountByEmail: finds the account whatever capitals or spaces were typed. Exact match first, then a case-insensitive match, so older accounts saved with capitals still work.
3. src/services/authService.ts
   Student sign in, staff sign in and student forgot password use findAccountByEmail. The reset link carries the email as saved on the account.
4. src/services/admin/adminPasswordResetService.ts
   Staff forgot password uses findAccountByEmail and the saved email.

## Checked (11 of 11 pass)
- Already signed in browser is no longer refused, and the old login is dropped from the request
- Counsellor signs in, also as "Tosin@Gmail.com " with capitals and a space
- Older admin saved with capitals signs in typed in small letters
- Wrong password still refused; a student still cannot use the staff sign in
- Staff forgot password finds the account with capitals and a space; unknown emails still get nothing
- Student signs in with a capital letter; student forgot password uses the saved address
- Type check: no new errors

## Deploy
Commit the 4 files and push. Railway redeploys the backend. Then sign in at aligntraits.com/school-portal/login from the same browser you use for the admin panel.
