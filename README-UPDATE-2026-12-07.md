# AlignTraits backend fix, 7 December 2026

Builds on the 6 December update. Unzip at the root of the Backend repository (1 file) and push,
then push the frontend fix.

* Admin, Partner universities, Invite a university: the course catalogue list now returns up to
  50 universities with a total count, and marks the ones that are already partners.
  File: src/services/university/adminSide.ts
