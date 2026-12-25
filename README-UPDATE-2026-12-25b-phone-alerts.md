# AlignTraits backend update, 25 December 2026 (b): phone alerts

On top of the notifications update of this morning. Upload the `src` folder at the root of the Backend
repository and push. Railway redeploys by itself. No database steps. Push this before the app update.

It uses `FIREBASE_KEY` on Railway (the file from Firebase, Project settings, Service accounts). Without the
key nothing is sent to phones and everything else works. If the key cannot be read, the Railway log says
"[phone alerts] FIREBASE_KEY is set but could not be read".

## What it does

1. **Phone alerts** for students who said yes in the app. Quiet time, a daily limit of two for dates,
   courses and practice, one buzz per chat, one morning summary.
2. **Email becomes the backup for those students.** It waits a day, or half the time left for something
   sooner, and is not sent when they open the notification first. If the alert cannot reach the phone, or the
   daily limit is used up, the email goes at once.
3. **Students who only use the website get their emails as before.** Receipts and security emails always go.
4. **New emails, only for students who use the app:** a university opened or answered an application.
5. **Settings:** phone and email per group, quiet time, a daily practice reminder, and pausing a channel.
6. Signing out, or changing the password elsewhere, stops alerts on that phone.

`NOTIFICATIONS=off` stops the bell and the phone alerts. Removing `FIREBASE_KEY` stops only phone alerts.

New tables, made by themselves: phone_devices, phone_days, notification_emails, channel_pauses.
