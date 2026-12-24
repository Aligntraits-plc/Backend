# AlignTraits backend, data lock, 24 December 2026

Backend only. Copy these files over your backend repo, keep the folders as they are, commit and push. There is nothing to set up and no frontend zip.

1. The full lists of schools and courses need an admin panel login.
2. Subjects, grades, cut-offs and admin rules are no longer in the public course data. Admins still get them for editing. Students still see them on the course page after signing in.
3. Each student account can open 80 course pages in 10 minutes and 300 in a day. Admin panel accounts have no limit.
4. A visitor gets the public search page, 12 cards at a time.

## Check after deploying
1. As a student: open Explore courses, open a course, then open a course from Career path.
2. As an admin: open Schools and courses, open a school, Manage Course, edit a course and check that its subjects are there.
3. In a private window, open https://api.aligntraits.com/api/v1/school/courses. It should say "Access denied, empty token".
