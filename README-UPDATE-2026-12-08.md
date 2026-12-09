# AlignTraits backend update, 8 December 2026

Builds on the 6 December update and includes the 7 December fix, so if you have not pushed the
7 December backend fix yet, this replaces it. Push this backend first, then the frontend. Unzip at
the root of the Backend repository (5 files) and push. No migration: the predicted results table
and the student settings columns already exist.

Settings, Academic records (approved design "Settings: results"):
* New PATCH /api/v1/student/settings/academic-details, signed in. Saves only what it is sent:
  utmeYear and olevelYear (a year, or null to clear) and directEntry {on, type}. The type must be
  one of A-Level, IJMB, JUPEB, ND, NCE. Nothing else in the settings is touched.
* New DELETE /api/v1/career/predicted, signed in. Removes the student's own predicted results.

From 7 December (if not pushed yet): the catalogue universities list in Invite a university.

Files: src/routes/rolesRoutes.ts, src/routes/careerPathRoutes.ts,
src/services/studentSettingsService.ts, src/services/admission/predictedResults.ts,
src/services/university/adminSide.ts
Checks: type check unchanged (the same 7 older errors, none new).
