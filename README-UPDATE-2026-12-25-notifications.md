# AlignTraits backend update, 25 December 2026: the bell, signing out other devices, phone numbers

On top of the Google Play update of 24 December. Upload the `src` folder at the root of the Backend
repository and push. Railway redeploys by itself. No database steps: the new tables are added by themselves.
Push this before the app update.

## What it does

1. **Notifications for the app.** Dates, saved courses that change, applications, shared reports, messages,
   payments and security. One line per thing, kept for 60 days. Emails do not change.
2. **What changed on a course.** The old values are now kept with every change, so the app can show before
   and now. Changes made before this update have no old values.
3. **Changing or resetting a password signs out every other phone and browser.** The device that changed
   it stays signed in.
4. **Phone numbers from any country** can be saved in Profile, on the website and in the app. Students
   outside Nigeria could not save anything there before.
5. The password change no longer sends the account record back or writes it to the Railway log.

## When things are sent (Lagos time)

- At once: messages, applications, shared report opened, payments, security.
- Within about 15 minutes: a saved course that changed.
- From 9 a.m.: deadlines 7 days and 1 day ahead, plans that end. Mondays: a shortlist with an empty tier.
- From 6 p.m.: one summary of new channel posts.

National dates come from the DEADLINE events in Admin, Community, Events, and go to every student.
Give an event a title with "opens" in it (for example "UTME registration opens") to have it told on the day.

To stop all of it, add `NOTIFICATIONS=off` on Railway.
