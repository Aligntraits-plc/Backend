# AlignTraits backend update, 13 December 2026: the Quiz

On top of the 8 December (second) backend update. Upload this one BEFORE the frontend zip.
Unzip at the root of the Backend repository (7 files) and push. Railway redeploys by itself.

No database steps. On start the server adds the new columns and the exam_reports table
(growthTables.ts), then loads the 6,250 questions once (all 25 JAMB subjects, 250 each).
Loading takes a few seconds the first time anyone opens Practice exams. Later edits made in
the admin Quiz section are kept; the bank file is never loaded twice. The 12 starter
questions from 3 December are hidden (they have no sections or traps). Old tries still open.

What changes
1. No exam choice. Every question is written to the JAMB UTME syllabus; 40 seconds a question.
2. Modes per subject: Warm up 30 (easier first, no clock), Practice 50, Weak topics 15,
   Exam 40 (60 for Use of English). Old mode names (prepared, often) start a Practice try.
3. No repeats: a student sees no question twice until they have seen every question in that
   subject, across all modes. A question counts as seen when the try starts. New questions are
   picked in proportion to the unseen questions in each topic. After the whole subject is seen,
   questions the student got wrong come back first, tagged "You missed this before", then the
   ones seen longest ago. Options are reshuffled every time.
4. Results: by subject and by section. Topics to work on from the last 3 tries of each subject:
   a topic under 50% with at least 3 answers, with its syllabus objective. If no topic in a
   section has 3 answers yet but the section is under 50%, the section shows. Weakest 5.
5. Weak topics: 15 a subject from the student's 5 weakest topics (unseen first, then ones got
   wrong, then the same section). The result shows last time and now per topic.
6. Review returns the working, the common trap and the objective. Students can report a problem
   (4 reasons, optional note); one open report per student per question.
7. Admin Quiz (content team and admins): subjects with counts and average right, question list
   with filters and % right (flagged under 30% after 100 answers, with the wrong option most
   picked), edit, hide or show, reports (student names never sent), CSV upload in the bank's
   15 columns with a check before saving. A Question ID already in the bank is updated.
   Saving a question closes its reports; changing the right answer restarts its % right.

New endpoints
  POST /exams/questions/:id/report
  GET  /admin/quiz/subjects, /admin/quiz/questions, /admin/quiz/questions/:id, /admin/quiz/reports
  PUT  /admin/quiz/questions/:id
  POST /admin/quiz/questions/:id/active, /admin/quiz/reports/:id/close, /admin/quiz/upload
Removed: GET and POST /admin/exams/questions (old upload format; nothing used it).

Files
  prisma/schema.prisma
  src/routes/growthRoutes.ts
  src/services/growthTables.ts
  src/services/practiceExam/practiceExamService.ts      (rewritten)
  src/services/practiceExam/quizLogic.ts                (new: picking, marking, weak topics)
  src/services/practiceExam/quizAdminService.ts         (new)
  src/services/practiceExam/bank/questionBank-2026-12-13.json   (new, 6,250 questions, 3.6 MB)

Tests: 63 of 63 service checks (5 Practice tries of Physics give 250 different questions;
the 6th brings back only missed ones, tagged), TypeScript unchanged (7 old errors elsewhere).
