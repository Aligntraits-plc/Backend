# AlignTraits backend update, 26 December 2026: Google sign in for the app, fewer emails, nudges

On top of the phone alerts update of 25 December. Upload the `src` folder at the root of the Backend
repository and push. Railway redeploys by itself. No database steps. Push this before the app update.

## What it does

1. **Google sign in for the app.** The same Google page as the website, opened in the phone's browser. The
   website's own sign in is unchanged, and nothing needs to change in Google Cloud. The code that returns to
   the app works once, for one minute, and only for the app that asked.
2. **Fewer emails.** No email for messages, team replies or an opened report. One email instead of two for an
   event reminder and for a scholarship, the day before. Only the answer to an application is emailed, not the
   opening. When an alert is opened on the phone, its email is not sent.
3. **Bringing students back.** Checked once a day at 5 p.m. With alerts on: one phone alert after 7 days
   away, once a week at most. With alerts off: one email after 14 days away, once every two weeks at most. It
   stops after three with no visit. Students away for more than 45 days are left alone.
4. **"Send me a test alert"** in the app's notification settings.
5. Course changes and answers from universities always reach the student. That group can no longer be off.

Receipts, sign in, password and plan emails are unchanged.

## Settings on Railway, only if you want them

- `NUDGES=off` stops point 3.
- `NUDGE_EMAILS_PER_DAY` is the most "come and practise" emails in one day, for all students. Usually 80.
- `API_URL` is used in the "Stop these emails" link. Without it the link uses https://api.aligntraits.com/api/v1.

New table, made by itself: student_nudges.
