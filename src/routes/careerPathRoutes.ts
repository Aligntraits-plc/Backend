import express from 'express';
import { rateLimit } from '../middlewares/rateLimit';
import { loginRequired } from '../middlewares/auth';
import {
  getCareerPath,
  submitServerCareerAnswers,
  getRecommendedCourses,
  submitMySurvey,
} from '../controllers/careerPathController';
import {
  addCareerService,
  careersToAddService,
  chooseCareerService,
  removeCareerService,
  myReportService,
  myReportsService,
  oneReportService,
  reportFeedbackService,
  feedbackShownService,
} from '../services/careerReport/careerReportService';
import { myCourseMatchesService, resultsStatusService, mySavedCoursesService } from '../services/admission/courseMatchService';
import { deletePredictedService, myPredictedService, savePredictedService } from '../services/admission/predictedResults';
import { coursePageService, fundingInterestService, saveCourseService, unsaveCourseService } from '../services/admission/coursePageService';
import { accountLimit } from '../middlewares/rateLimit';
import { exploreCoursesService } from '../services/admission/exploreService';
import { courseChangePageService } from '../services/admission/courseChangePage';
import { myCourseChangesService, seenCourseChangesService } from '../services/automation/courseChanges';
// import MessageResponse from '../types/messageResponse';
interface WetrocloudResponse {
  career_path?: string;
  reason?: string;
  // Add other possible properties from the response if needed
  [key: string]: any; // This allows for additional properties if the API returns more
}

const router = express.Router();

// Switched off (22 Dec 2026): the old Wetrocloud AI survey route. The website sends surveys to
// /answers/server (rules, no AI) and /survey (signed in).
router.post('/answers', (_req, res) => {
  res.status(410).json({ ok: false, message: 'This address is no longer used.' });
});

// Visitors' survey (no login). Limited per address; an email that already has a
// password must sign in first (see submitAnswersServiceServer).
router.post<{}, WetrocloudResponse>(
  '/answers/server',
  rateLimit({ max: 60, minutes: 60, message: 'Too many surveys from this device. Please try again later.' }),
  submitServerCareerAnswers
);

router.get<{}, WetrocloudResponse>('/', loginRequired, getCareerPath);

// recommended courses endpoint
router.post<{}, WetrocloudResponse>(
  '/recommended-courses',
  loginRequired,
  getRecommendedCourses
);

/* The personality report (Career path page).
   POST /survey                 both survey parts for the signed-in student (one retake every 7 days)
   GET  /report                 the current report, retake date and student details
   GET  /reports                past reports, newest first
   GET  /reports/:id            one past report
   POST /report/choose          { career } the career the student tapped
   GET  /report/careers         careers the student can add, A to Z (23 Dec 2026)
   POST /report/careers         { career } add one to the report
   DELETE /report/careers?career=Law   take it off again
   POST /report/feedback        { rating 1 to 4, part, wrong }
   POST /report/feedback/shown  the feedback pop-up opened (up to 3 visits per report) */
const handle =
  (fn: (req: express.Request) => Promise<{ status?: number } & Record<string, any>>) =>
  async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const out = await fn(req);
      res.status(out.status || 200).json(out);
    } catch (e) {
      next(e);
    }
  };
const me = (req: express.Request) => req.user as any;

router.post('/survey', loginRequired, submitMySurvey);
router.get('/report', loginRequired, handle((req) => myReportService(me(req))));
router.get('/reports', loginRequired, handle((req) => myReportsService(me(req))));
router.get('/reports/:id', loginRequired, handle((req) => oneReportService(me(req), req.params.id)));
router.post('/report/choose', loginRequired, handle((req) => chooseCareerService(me(req), req.body || {})));
router.get('/report/careers', loginRequired, handle((req) => careersToAddService(me(req))));
router.post('/report/careers', loginRequired, handle((req) => addCareerService(me(req), req.body || {})));
router.delete('/report/careers', loginRequired, handle((req) => removeCareerService(me(req), String(req.query.career || ''))));
router.post('/report/feedback', loginRequired, handle((req) => reportFeedbackService(me(req), req.body || {})));
router.post('/report/feedback/shown', loginRequired, handle((req) => feedbackShownService(me(req))));

/* Course matches for one career on the report (subscription needed for details).
   GET  /courses?career=IT     top three (Reach, Realistic match, Safety net) and other matches
   GET  /results-status        { mode: 'real' | 'predicted' | null }
   GET  /saved-courses         the Admission report: the three saved courses, for the printout
   GET  /predicted             the student's predicted results
   POST /predicted             { classLevel, terms: [t1, t2], subjects: [{ name, t1, t2 }] x 5 }
   DELETE /predicted           remove them (Settings, 8 December 2026) */
router.get('/courses', loginRequired, handle((req) => myCourseMatchesService(me(req), req.query.career, req.query.practice)));
router.get('/results-status', loginRequired, handle((req) => resultsStatusService(me(req))));
router.get('/saved-courses', loginRequired, handle((req) => mySavedCoursesService(me(req))));
/* "This course changed" note (22 Dec 2026): courses the student saved or was suggested that changed. */
router.get('/changes', loginRequired, handle((req) => myCourseChangesService(me(req))));
// What changed on one saved course, before and now (25 December 2026, for the app)
router.get('/changes/course/:courseId', loginRequired, handle((req) => courseChangePageService(me(req), req.params.courseId, req.query.since)));
router.post('/changes/seen', loginRequired, handle((req) => seenCourseChangesService(me(req))));
router.get('/predicted', loginRequired, handle((req) => myPredictedService(me(req))));
router.post('/predicted', loginRequired, handle((req) => savePredictedService(me(req), req.body || {})));
router.delete('/predicted', loginRequired, handle((req) => deletePredictedService(me(req))));

/* One course page for "View Details" (17 December 2026), see coursePageService.
   GET    /course-page/:id            the page
   POST   /course-page/:id/save       { replace?: boolean }   409 TIER_TAKEN asks first
   DELETE /course-page/:id/save
   POST   /course-page/:id/funding    { type: loan | income_share | scholarship }
   DELETE /course-page/:id/funding    { type } */
/* School tab, Explore courses (20 Dec 2026): search with filters and the student's chance.
   GET /explore?q=&field=&state=&type=federal,state,private&maxCost=&tier=safety,realistic,reach&partner=true&sort=chance|cost|ranking|name&page= */
router.get('/explore', loginRequired, accountLimit({ perDay: 1500, per10Minutes: 250 }), handle((req) => exploreCoursesService(me(req), req.query as Record<string, unknown>)));
router.get('/course-page/:id', loginRequired, accountLimit({ perDay: 300, per10Minutes: 80 }), handle((req) => coursePageService(me(req), req.params.id)));
router.post('/course-page/:id/save', loginRequired, handle((req) => saveCourseService(me(req), req.params.id, req.body || {})));
router.delete('/course-page/:id/save', loginRequired, handle((req) => unsaveCourseService(me(req), req.params.id)));
router.post('/course-page/:id/funding', loginRequired, handle((req) => fundingInterestService(me(req), req.params.id, req.body || {}, true)));
router.delete('/course-page/:id/funding', loginRequired, handle((req) => fundingInterestService(me(req), req.params.id, req.body || {}, false)));

export default router;
