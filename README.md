# AlignTraits backend update (20 Dec 2026)

Backend first. Safe to deploy on its own: the website and app keep working as today until the frontend zip for these features goes live. The database tables and columns are added automatically on first use. There's nothing to run by hand.

## What's in it

1. **Course page loads faster** (no change to what it shows)
   - src/services/admission/coursePageService.ts, src/services/admission/courseMatchService.ts
   - The page used to wait for about 12 database lookups one after another. They now run at the same time.
   - "Same course at other schools" used to load up to 4,000 courses whose name or category contained the course name. It now loads only that exact course name.

2. **School tab, Explore courses** (used by the new School tab in the frontend zip)
   - src/services/admission/exploreService.ts (new), src/routes/careerPathRoutes.ts
   - GET /api/v1/career/explore?q=&field=&state=&type=&maxCost=&tier=&partner=&sort=&page=
   - Search by course or university name.
   - Filters: field of study, state, university type, year one cost, my chance, partner universities only.
   - Sort: best chance, lowest cost, ranking, A to Z. 12 courses a page.
   - Each course shows the student's chance when they are subscribed and have results. Otherwise it says why not: locked, add your results, or not a fit yet.

3. **Finances switch for the website**
   - src/services/siteSettingsService.ts (new), src/routes/siteSettingsRoutes.ts (new), src/api/index.ts
   - GET /api/v1/site-settings (public), GET and PUT /api/v1/admin/site-settings (admins only).
   - Finances is ON until an admin turns it off. Each change records who made it and when.
   - New table site_settings, created automatically.

4. **Parents and guardians**
   - src/services/studentSettingsService.ts, src/services/settingsTables.ts, prisma/schema.prisma
   - Adds an email for the first parent or guardian, plus an optional second parent or guardian (name, relationship, phone, email).
   - The email must be a real address and can't be the student's own email.
   - The second guardian needs a name, and removing it clears all their details.
   - Five new columns on student_settings, added automatically.

5. **School plan ends when a student leaves their school**
   - src/services/partnerSchoolService.ts
   - When a student removes their school in Settings, the plan the school paid for now ends, as it already did when a counsellor removes them.
   - In both cases the student gets an email "Your school plan on AlignTraits has ended" with a link to see plans.
   - A plan the student or a parent paid for is never touched.

## Checked
- 33 new checks pass: explore (search, every filter, sorting, locked, no results, not a fit, saved, pages), switch, guardians, leaving a school.
- Earlier checks still pass: course page 37 of 37, practice exams 63 of 63, sign in 11 of 11.
- Type check: no new errors.

## Deploy
Copy the files to the same paths, commit and push. Railway redeploys.
