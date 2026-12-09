import express from 'express';
import { rateLimit } from '../middlewares/rateLimit';
import { loginRequired } from '../middlewares/auth';
import {
  submitCareerAnswers,
  getCareerPath,
  submitServerCareerAnswers,
  getRecommendedCourses,
  submitMySurvey,
} from '../controllers/careerPathController';
import {
  chooseCareerService,
  myReportService,
  myReportsService,
  oneReportService,
  reportFeedbackService,
  feedbackShownService,
} from '../services/careerReport/careerReportService';
import { myCourseMatchesService, resultsStatusService, mySavedCoursesService } from '../services/admission/courseMatchService';
import { deletePredictedService, myPredictedService, savePredictedService } from '../services/admission/predictedResults';
// import MessageResponse from '../types/messageResponse';
interface WetrocloudResponse {
  career_path?: string;
  reason?: string;
  // Add other possible properties from the response if needed
  [key: string]: any; // This allows for additional properties if the API returns more
}

const router = express.Router();

router.post<{}, WetrocloudResponse>('/answers', submitCareerAnswers);

// Visitors' survey (no login). Limited per address; an email that already has a
// password must sign in first (see submitAnswersServiceServer).
router.post<{}, WetrocloudResponse>(
  '/answers/server',
  rateLimit({ max: 10, minutes: 60, message: 'Too many surveys from this device. Please try again later.' }),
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
router.get('/predicted', loginRequired, handle((req) => myPredictedService(me(req))));
router.post('/predicted', loginRequired, handle((req) => savePredictedService(me(req), req.body || {})));
router.delete('/predicted', loginRequired, handle((req) => deletePredictedService(me(req))));

export default router;
