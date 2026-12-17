# AlignTraits backend update, 17 December 2026: the course page

On top of the 13 December Quiz update. Upload this one BEFORE the frontend zip.
Unzip at the root of the Backend repository (8 files) and push. Railway redeploys by itself.
No database steps: on start the server adds two columns to financial_interests (userId, courseId).

What it does
1. One course page for "View Details" on Career path and in School:
   GET /career/course-page/:id
   - School: type, state, website, ranking with its source (Times Higher Education first, then
     uniRank). No star rating, no views, no competition.
   - Course: duration, tuition, acceptance fee, year one cost, course website.
   - JAMB: subjects, the school cut-off and the AlignTraits target (cut-off plus our demand and
     school margins), with the scale the chance follows (15% under the target is 10%, the
     target is 50%, 25% above it is 95%). WAEC: each subject and grade.
   - Chance: subscribed students with results only. Not subscribed: "locked", nothing else sent.
   - Easy apply: partner university courses only, active when the student's results fit the
     course (otherwise the reason is sent). The page records the offer Easy apply needs.
   - Saved by (from 10 students), practice subjects and workshops, the same course at other
     schools with the student's chance (subscribed), funding interest.
2. Save: POST /career/course-page/:id/save
   Subscribed with results: the course goes into the tier its chance gives and into Your
   applications as Planning. If that tier already holds another course the answer is 409
   TIER_TAKEN, and the student picks: { replace: true } or { replace: false } (Your
   applications only). Not subscribed: Your applications only. DELETE takes it out of the tier.
3. Funding: POST and DELETE /career/course-page/:id/funding { type: loan | income_share |
   scholarship }. Saved in the same list as the website forms (one per student and option,
   the latest course kept). Admin Requests: the "Funding interest" tab lists all three, with
   the course.
4. Easy apply marks the course Submitted in Your applications; withdrawing puts it back to Planning.
5. Dashboard: each row in Your applications carries its tier label (Reach, Realistic match,
   Safety net) when it is one of the student's saved matches.

Files
  prisma/schema.prisma
  src/routes/careerPathRoutes.ts
  src/services/admission/coursePageService.ts      (new)
  src/services/admission/courseMatchService.ts     (helpers shared with the page; no change in results)
  src/services/formsTables.ts
  src/services/requestsService.ts
  src/services/studentHomeService.ts
  src/services/university/studentSide.ts

Tests: 37 of 37 service checks; TypeScript unchanged (7 old errors elsewhere).
