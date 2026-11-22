# Backend update, 22 November 2026 (deploy this first)

This replaces backend-update-2026-11-21.zip. It includes yesterday's seat price change plus the survey links. It builds on the 21 November hotfix, which is already live.

## What it does

Survey links
- A counsellor starts a survey link from the portal: open for 30 minutes to 4 hours (1 hour by default), for a set number of students (up to 200).
- Anyone with the link can take the career survey on any device without signing in. They enter their name and email, answer the questions, and their account is made when they press Finish.
- After they finish, they get an email: "Your AlignTraits career results are ready", with a button to set up their account. The link in that email works for 7 days.
- Links close on their own, stop at the number of students set, and can be ended early. Students already answering get 20 more minutes to finish.
- An email that already has an AlignTraits account is turned away, so nobody can overwrite another student's results.
- Students are added to the school's list (shown as "Survey link") and use a seat if the school has seats left.
- New table survey_sessions, created automatically the first time it is needed. No other database changes.

Seats (from yesterday)
- The seat data also sends the individual Local plan price (₦3,700) for the saving breakdown.

## Files in this zip

- src/routes/rolesRoutes.ts
- src/services/surveySessionService.ts (new)
- src/services/careerPathService.ts
- src/services/monthlyPaymentService.ts
- src/services/partnerSchoolService.ts

## How to deploy

1. Copy the files over the same paths in the backend repository, keeping the folders.
2. Commit and push. Railway rebuilds the backend.
3. Check https://api.aligntraits.com/api/v1/ shows the AlignTraits API welcome message.
4. Then deploy the frontend zip.

Make sure WEBSITE_URL on Railway is https://aligntraits.com. The survey links and the email button are built from it.

Tested on Node 18.20.8, matching the Dockerfile.
