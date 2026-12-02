# AlignTraits backend update, 2 December 2026

Push this one first, then the frontend zip.

Unzip at the root of the Backend repository (1 file) and push. No database change.

## What changes
* A student whose score clears the cut-off of every course for a career now gets three
  courses, not two. The most competitive course they qualify for fills the Reach slot and
  is marked so the page can label it "Most competitive".
* The Realistic pick is never under a 50% chance.
* The reply now includes highScorer: true or false, which the frontend uses for a short note.

File: src/services/admission/courseMatchService.ts

## Checks run
* Unit tests for the course picking: 10 of 10.
* Type check: no new errors (the 7 existing ones in eligibilityServices and others are unchanged).
