import express from 'express';
import multer from 'multer';
import { adminLoginRequired, adminContCrtorLoginRequired, counsellorLoginRequired, loginRequired } from '../middlewares/auth';
import { handle, me } from './handle';
import {
  adminCreatePartnerService,
  adminListPartnersService,
  adminPartnerDetailService,
  adminPartnerStatementService,
  adminRecordPayoutService,
  adminUpdatePartnerService,
  claimPartnerService,
  myPartnerService,
  myPartnerStatementService,
} from '../services/partnerService';
import { adminSchoolDetailService, adminSchoolsHealthService } from '../services/schoolInsightsService';
import {
  adminFetchNowService,
  adminNewsService,
  adminPublishNewsService,
  adminSaveSourceService,
  adminSetNewsStatusService,
  latestNewsService,
  newsItemService,
} from '../services/newsService';
import {
  checkAnswerService,
  examOptionsService,
  finishAttemptService,
  getAttemptService,
  reportQuestionService,
  saveAnswersService,
  startAttemptService,
} from '../services/practiceExam/practiceExamService';
import {
  adminQuizCloseReportService,
  adminQuizQuestionService,
  adminQuizQuestionsService,
  adminQuizReportsService,
  adminQuizSaveQuestionService,
  adminQuizSetActiveService,
  adminQuizSubjectsService,
  adminQuizUploadService,
} from '../services/practiceExam/quizAdminService';
import { flagAccountService, myFlagPowerService, portalFlagsService, portalResolveFlagService } from '../services/schoolFlagService';
import { parseCsv } from '../services/practiceExam/csv';

/*
  Routes for the 3 December 2026 features, all under /api/v1:

    Referral partners
      POST /partners/claim                     student: the partner link they came from
      GET  /partners/me                        partner: Referral tab (404 if not a partner)
      GET  /partners/me/statement?month=       partner: monthly statement
      GET  /admin/partners                     admin: list and totals
      POST /admin/partners                     admin: add { name, email, slug }
      GET  /admin/partners/:id                 admin: one partner
      PATCH /admin/partners/:id                admin: { active, name }
      POST /admin/partners/:id/payouts         admin: { amount, paidOn, reference }
      GET  /admin/partners/:id/statement?month=

    School insights (admin)
      GET /admin/school-insights               health and alerts for every school
      GET /admin/school-insights/:id           one school

    News
      GET /news/latest  GET /news/:id          students (signed in)
      GET /admin/news                          admin: waiting, published, sources
      POST /admin/news/:id/publish             { summary, action, topic, title }
      POST /admin/news/:id/status              { status: skipped | pending }
      POST /admin/news/sources                 add or change a source
      POST /admin/news/fetch                   fetch now

    Practice exams (students)
      GET  /exams/options
      POST /exams/attempts                     { subjects, mode }   mode: warmup | practice | weak | exam
      GET  /exams/attempts/:id
      PUT  /exams/attempts/:id                 { answers, flags }
      POST /exams/attempts/:id/check           warm up only
      POST /exams/attempts/:id/finish
      POST /exams/questions/:id/report         { reason, note, attemptId }
    Quiz admin (content team and admins)
      GET  /admin/quiz/subjects
      GET  /admin/quiz/questions               ?subject&topic&difficulty&show=all|wrong|reported|hidden&q&page
      GET  /admin/quiz/questions/:id
      PUT  /admin/quiz/questions/:id           { stem, options, answer, explanation, trap, topic, difficulty }
      POST /admin/quiz/questions/:id/active    { active }
      GET  /admin/quiz/reports
      POST /admin/quiz/reports/:id/close
      POST /admin/quiz/upload?confirm=1        CSV in the bank's 15 columns (field "file")

    Ambassador flags
      GET  /community/flag-power               can I flag in my school channel?
      POST /community/flags                    { messageId or userId, reason }
      GET  /school-portal/flags                counsellor: open flags
      POST /school-portal/flags/:id            counsellor: { decision: keep | remove }
*/
const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

// Referral partners
router.post('/partners/claim', loginRequired, handle((req) => claimPartnerService(me(req), req.body?.slug)));
router.get('/partners/me', loginRequired, handle((req) => myPartnerService(me(req))));
router.get('/partners/me/statement', loginRequired, handle((req) => myPartnerStatementService(me(req), req.query.month)));
router.get('/admin/partners', adminLoginRequired, handle((req) => adminListPartnersService(me(req))));
router.post('/admin/partners', adminLoginRequired, handle((req) => adminCreatePartnerService(me(req), req.body || {})));
router.get('/admin/partners/:id', adminLoginRequired, handle((req) => adminPartnerDetailService(me(req), req.params.id)));
router.patch('/admin/partners/:id', adminLoginRequired, handle((req) => adminUpdatePartnerService(me(req), req.params.id, req.body || {})));
router.post('/admin/partners/:id/payouts', adminLoginRequired, handle((req) => adminRecordPayoutService(me(req), req.params.id, req.body || {})));
router.get('/admin/partners/:id/statement', adminLoginRequired, handle((req) => adminPartnerStatementService(me(req), req.params.id, req.query.month)));

// School insights
router.get('/admin/school-insights', adminLoginRequired, handle((req) => adminSchoolsHealthService(me(req))));
router.get('/admin/school-insights/:id', adminLoginRequired, handle((req) => adminSchoolDetailService(me(req), req.params.id)));

// News
router.get('/news/latest', loginRequired, handle(() => latestNewsService()));
router.get('/news/:id', loginRequired, handle((req) => newsItemService(req.params.id)));
router.get('/admin/news', adminLoginRequired, handle((req) => adminNewsService(me(req))));
router.post('/admin/news/sources', adminLoginRequired, handle((req) => adminSaveSourceService(me(req), req.body || {})));
router.post('/admin/news/fetch', adminLoginRequired, handle((req) => adminFetchNowService(me(req))));
router.post('/admin/news/:id/publish', adminLoginRequired, handle((req) => adminPublishNewsService(me(req), req.params.id, req.body || {})));
router.post('/admin/news/:id/status', adminLoginRequired, handle((req) => adminSetNewsStatusService(me(req), req.params.id, req.body?.status)));

// Practice exams
router.get('/exams/options', loginRequired, handle((req) => examOptionsService(me(req))));
router.post('/exams/attempts', loginRequired, handle((req) => startAttemptService(me(req), req.body || {})));
router.get('/exams/attempts/:id', loginRequired, handle((req) => getAttemptService(me(req), req.params.id)));
router.put('/exams/attempts/:id', loginRequired, handle((req) => saveAnswersService(me(req), req.params.id, req.body || {})));
router.post('/exams/attempts/:id/check', loginRequired, handle((req) => checkAnswerService(me(req), req.params.id, req.body || {})));
router.post('/exams/attempts/:id/finish', loginRequired, handle((req) => finishAttemptService(me(req), req.params.id)));
router.post('/exams/questions/:id/report', loginRequired, handle((req) => reportQuestionService(me(req), req.params.id, req.body || {})));

// Quiz admin
router.get('/admin/quiz/subjects', adminContCrtorLoginRequired, handle((req) => adminQuizSubjectsService(me(req))));
router.get('/admin/quiz/questions', adminContCrtorLoginRequired, handle((req) => adminQuizQuestionsService(me(req), req.query as Record<string, unknown>)));
router.get('/admin/quiz/questions/:id', adminContCrtorLoginRequired, handle((req) => adminQuizQuestionService(me(req), req.params.id)));
router.put('/admin/quiz/questions/:id', adminContCrtorLoginRequired, handle((req) => adminQuizSaveQuestionService(me(req), req.params.id, req.body || {})));
router.post('/admin/quiz/questions/:id/active', adminContCrtorLoginRequired, handle((req) => adminQuizSetActiveService(me(req), req.params.id, req.body?.active)));
router.get('/admin/quiz/reports', adminContCrtorLoginRequired, handle((req) => adminQuizReportsService(me(req))));
router.post('/admin/quiz/reports/:id/close', adminContCrtorLoginRequired, handle((req) => adminQuizCloseReportService(me(req), req.params.id)));
router.post(
  '/admin/quiz/upload',
  adminContCrtorLoginRequired,
  upload.single('file'),
  handle(async (req) => {
    const text = req.file?.buffer?.toString('utf8') ?? '';
    if (!text.trim()) return { ok: false, status: 400, message: 'Choose a CSV or Excel file.' };
    return adminQuizUploadService(me(req), parseCsv(text.replace(/^\uFEFF/, '')), req.query.confirm === '1');
  })
);

// Ambassador flags
router.get('/community/flag-power', loginRequired, handle((req) => myFlagPowerService(me(req))));
router.post('/community/flags', loginRequired, handle((req) => flagAccountService(me(req), req.body || {})));
router.get('/school-portal/flags', counsellorLoginRequired, handle((req) => portalFlagsService(me(req))));
router.post('/school-portal/flags/:id', counsellorLoginRequired, handle((req) => portalResolveFlagService(me(req), req.params.id, req.body?.decision)));

export default router;
