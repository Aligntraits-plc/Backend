# AlignTraits backend, search update, 24 December 2026

Deploy this before the frontend zip. Copy these files over your backend repo, keep the folders as they are, commit and push. There is nothing to set up.

1. **Explore courses search** understands short names (UNILAG, OAU, FUTA, UI) and a course and school typed together ("medicine ibadan"). A search that worked before still finds everything it did.
2. **"My chance" and the sort** stay when a search finds nothing.
3. **Public search page**: a new address, `/school/courses/search`, sends 12 courses at a time.

## Check after deploying
Open Explore courses and search UNILAG. It should show 96 courses.
