# AlignTraits backend update (22 Dec 2026): team names in Team messages

Copy this file over the same path in the backend repo and redeploy on Railway. Deploy after aligntraits-backend-accounts-2026-12-22.zip.

## What changed
- In a student's Team messages, a reply from staff now shows the person's name the same way as in the channels, for example "Oluwatosin A.", followed by the verified AlignTraits badge. It no longer says "Oluwatosin · AlignTraits team".
- The round avatar shows the person's own initials ("OA") instead of "AT" for everyone.
- This applies to every team member, now and in future.
- A reply from someone whose staff account was later removed still shows "AlignTraits team", because there is no name to show.

## Files
- Changed: src/services/communityService.ts

## Checks
Typecheck: no new errors. Name check passes; Ally in team messages 23 of 23.
