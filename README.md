# AlignTraits backend update, 23 December 2026

Deploy this before the frontend zip. Copy these files over your backend repo, keep the folders as they are, commit and push. Railway deploys by itself.

## What is in it
1. **Plan reminders.** One email 7 days before a paid plan ends and one the day before. It goes to whoever paid. Students on a school code get none. Emails go out between 9 a.m. and 6 p.m. Lagos time, at most 80 a day.
2. **Alerts and the System page.** The backend notes payments, emails, sign in, Ally, the database and photo uploads that fail. Super admins get one email when something breaks and one when it is fixed.
3. **Parents can extend a plan** from the reminder email when 14 days or fewer are left. The new time is added to what is left.
4. **Speed.** Four services that each opened their own database connection now share one, and 9 indexes are added.

## Nothing to set up
No new package, no migration to run. The new tables and indexes are made by themselves at start, and no existing data is changed.

## Optional settings on Railway
| Name | What it does |
| --- | --- |
| `PLAN_REMINDERS=off` | Stops plan reminder emails |
| `PLAN_REMINDERS_PER_DAY` | Most reminders in a day. 80 when not set |
| `SYSTEM_ALERTS=off` | Stops alert emails for everyone |
