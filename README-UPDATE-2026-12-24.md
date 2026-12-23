# AlignTraits backend update, 24 December 2026

Deploy this first. Copy these files over your backend repo, keep the folders as they are, commit and push. Railway deploys by itself.

There is nothing to set up. No new package, no database change, no new setting on Railway.

## What is in it
1. **Uploads.** A file on the wrong button is refused with a sentence that says where it goes. The reply says how many rows were added, updated, already there and failed. The same course file twice adds no copies.
2. **One course file does both jobs.** The admission columns can sit in the same row as the course, so no course IDs are needed. If the course is already on the site, only its admission rules change.
3. **Explore courses** counts, filters and sorts every course. It used to stop at 3,000.
4. **Cut-offs.** At public universities, Medicine and Dentistry are estimated at 100 above the school's minimum. Nursing, Law, Pharmacy, Medical Laboratory Science, Radiography, Physiotherapy, Optometry and Veterinary Medicine are estimated at 70 above. A cut-off the course published itself is used as it is. Private universities do not change.
5. **Rankings upload** matches the full school name first.
6. **Course page.** Long subject lists get a short name.

## Check after deploying
1. Open Explore courses as a student. The total should be above 10,000.
2. Then deploy the frontend zip.
3. Only after both are live, upload `Admission logic 11.csv`: open any school, Manage Course, Bulk Uploads, Update Admission Logic. It should say "Admission rules saved for 488 courses."
