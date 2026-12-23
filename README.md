# AlignTraits backend, 23 December 2026: photos, Ally, emails, state

Deploy this first, then the frontend zip. Unzip over your backend folder, replace files, commit and push. Railway does the rest. The new table is made by itself. There is nothing to run and no new variable to add. The uploads use the Cloudinary keys you already have.

## What changes
1. **Emails.** The Instagram and LinkedIn icons now open your real pages. The Facebook icon is removed because there is no Facebook address yet.
2. **Profile photo.** Students can add, change and remove a photo in Settings. It shows in Community while their switch is on. The place and phone details hidden in a photo are removed before it is saved.
3. **Photos from before today** stay out of Community until the student turns the switch on.
4. **Admins** can remove a photo from a student's profile. It is recorded in Team, Activity.
5. **Deleting an account** also deletes the photo file.
6. **Ally in team messages.** Ally greets students, answers general questions about courses, subjects and JAMB, and asks when a message is unclear. Payments, refunds, account problems, worries and complaints still go to the team.
7. **State you live in.** The state chosen on the onboarding form is saved, and a profile no longer fails to save when the record only says "Nigeria".

## Check after deploying
1. Reset a password and tap both icons in the email.
2. Send "Hello" to the AlignTraits team as a student between 7 a.m. and 9 p.m.
