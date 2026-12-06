import express from 'express';
import { adminLoginRequired, loginRequired, universityLoginRequired } from '../middlewares/auth';
import { handle, me } from './handle';
import {
  applyPreviewService,
  applyService,
  myApplicationsService,
  partnerOpenedService,
  partnerSeenService,
  withdrawApplicationService,
} from '../services/university/studentSide';
import {
  uniAgreementService,
  uniApplicantReportService,
  uniApplicantService,
  uniApplicantsService,
  uniCourseStatusService,
  uniCoursesService,
  uniInviteService,
  uniMeService,
  uniOverviewService,
  uniReachService,
  uniRemoveMemberService,
  uniRequestPlanService,
  uniResendInviteService,
  uniSaveCourseService,
  uniTeamService,
  uniUpdateApplicantService,
} from '../services/university/portalSide';
import {
  adminCatalogueCoursesService,
  adminCatalogueSchoolsService,
  adminCreateUniversityService,
  adminRemindUniversityService,
  adminResendUniversityInviteService,
  adminReviewCourseService,
  adminStartPlanService,
  adminUniversitiesService,
  adminUniversityDetailService,
  adminUniversityInviteService,
  adminUniversityStatusService,
} from '../services/university/adminSide';

/*
  University partners (5 December 2026), all under /api/v1.

    Students (signed in)
      POST /university-partners/seen                 { uniCourseIds }  partner cards that were on screen
      POST /university-partners/opened               { uniCourseId }   "See course" on a partner card
      GET  /university-partners/apply/:uniCourseId   what the university will get
      POST /university-partners/apply/:uniCourseId   { consent: true, shareReport }
      GET  /university-partners/applications         my applications
      POST /university-partners/applications/:id/withdraw

    University portal (role UNIVERSITY; own university only)
      GET  /university/me  GET /university/overview  GET /university/reach?course=
      POST /university/agreement { agree }           POST /university/plan { plan }   (owner)
      GET  /university/applicants?status=            GET /university/applicants/:id (logged)
      GET  /university/applicants/:id/report         PATCH /university/applicants/:id { status, notes }
      GET  /university/courses   POST /university/courses   PATCH /university/courses/:id   (body.submit: send for checking)
      POST /university/courses/:id/status { action: pause | resume | delete }
      GET  /university/team   POST /university/team/invite { email, role }   (owner)
      POST /university/team/invites/:id/resend       DELETE /university/team/:userId   (owner)

    AlignTraits admin
      GET  /admin/universities                       list, metrics and "Needs you" alerts
      POST /admin/universities                       { name, schoolId, state, ownerEmail }
      GET  /admin/universities/catalogue?q=          catalogue universities to link
      GET  /admin/universities/:id                   detail
      GET  /admin/universities/:id/catalogue-courses?q=
      POST /admin/universities/:id/plan              { planId | plan, reference, startsOn, days }
      POST /admin/universities/:id/courses/:courseId/review { decision, catalogueCourseId, note, updatePrice }
      PATCH /admin/universities/:id                  { status, reason }
      POST /admin/universities/:id/remind
      POST /admin/universities/:id/invites           { email, role }
      POST /admin/universities/:id/invites/:inviteId/resend
*/
const router = express.Router();

router.post('/university-partners/seen', loginRequired, handle((req) => partnerSeenService(me(req), req.body || {})));
router.post('/university-partners/opened', loginRequired, handle((req) => partnerOpenedService(me(req), req.body || {})));
router.get('/university-partners/apply/:uniCourseId', loginRequired, handle((req) => applyPreviewService(me(req), req.params.uniCourseId)));
router.post('/university-partners/apply/:uniCourseId', loginRequired, handle((req) => applyService(me(req), req.params.uniCourseId, req.body || {})));
router.get('/university-partners/applications', loginRequired, handle((req) => myApplicationsService(me(req))));
router.post('/university-partners/applications/:id/withdraw', loginRequired, handle((req) => withdrawApplicationService(me(req), req.params.id)));

router.get('/university/me', universityLoginRequired, handle((req) => uniMeService(me(req))));
router.get('/university/overview', universityLoginRequired, handle((req) => uniOverviewService(me(req))));
router.get('/university/reach', universityLoginRequired, handle((req) => uniReachService(me(req), req.query as any)));
router.post('/university/agreement', universityLoginRequired, handle((req) => uniAgreementService(me(req), req.body || {})));
router.post('/university/plan', universityLoginRequired, handle((req) => uniRequestPlanService(me(req), req.body || {})));
router.get('/university/applicants', universityLoginRequired, handle((req) => uniApplicantsService(me(req), req.query as any)));
router.get('/university/applicants/:id', universityLoginRequired, handle((req) => uniApplicantService(me(req), req.params.id)));
router.get('/university/applicants/:id/report', universityLoginRequired, handle((req) => uniApplicantReportService(me(req), req.params.id)));
router.patch('/university/applicants/:id', universityLoginRequired, handle((req) => uniUpdateApplicantService(me(req), req.params.id, req.body || {})));
router.get('/university/courses', universityLoginRequired, handle((req) => uniCoursesService(me(req))));
router.post('/university/courses', universityLoginRequired, handle((req) => uniSaveCourseService(me(req), null, req.body || {})));
router.patch('/university/courses/:id', universityLoginRequired, handle((req) => uniSaveCourseService(me(req), req.params.id, req.body || {})));
router.post('/university/courses/:id/status', universityLoginRequired, handle((req) => uniCourseStatusService(me(req), req.params.id, req.body || {})));
router.get('/university/team', universityLoginRequired, handle((req) => uniTeamService(me(req))));
router.post('/university/team/invite', universityLoginRequired, handle((req) => uniInviteService(me(req), req.body || {})));
router.post('/university/team/invites/:id/resend', universityLoginRequired, handle((req) => uniResendInviteService(me(req), req.params.id)));
router.delete('/university/team/:userId', universityLoginRequired, handle((req) => uniRemoveMemberService(me(req), req.params.userId)));

router.get('/admin/universities', adminLoginRequired, handle(() => adminUniversitiesService()));
router.post('/admin/universities', adminLoginRequired, handle((req) => adminCreateUniversityService(me(req), req.body || {})));
router.get('/admin/universities/catalogue', adminLoginRequired, handle((req) => adminCatalogueSchoolsService(req.query as any)));
router.get('/admin/universities/:id', adminLoginRequired, handle((req) => adminUniversityDetailService(req.params.id)));
router.get('/admin/universities/:id/catalogue-courses', adminLoginRequired, handle((req) => adminCatalogueCoursesService(req.params.id, req.query as any)));
router.post('/admin/universities/:id/plan', adminLoginRequired, handle((req) => adminStartPlanService(me(req), req.params.id, req.body || {})));
router.post('/admin/universities/:id/courses/:courseId/review', adminLoginRequired, handle((req) => adminReviewCourseService(me(req), req.params.id, req.params.courseId, req.body || {})));
router.patch('/admin/universities/:id', adminLoginRequired, handle((req) => adminUniversityStatusService(req.params.id, req.body || {})));
router.post('/admin/universities/:id/remind', adminLoginRequired, handle((req) => adminRemindUniversityService(me(req), req.params.id)));
router.post('/admin/universities/:id/invites', adminLoginRequired, handle((req) => adminUniversityInviteService(me(req), req.params.id, req.body || {})));
router.post('/admin/universities/:id/invites/:inviteId/resend', adminLoginRequired, handle((req) => adminResendUniversityInviteService(me(req), req.params.id, req.params.inviteId)));

export default router;
