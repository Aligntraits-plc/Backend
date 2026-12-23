import express from 'express';
import { adminLoginRequired, loginRequired, superAdminLoginRequired } from '../middlewares/auth';
import { handle, me } from './handle';
import {
  adminCancelDeletionService,
  adminDeleteNowService,
  adminStudentAccountService,
  cancelMyDeletionService,
  myDeletionService,
  requestDeletionService,
} from '../services/accountDeletion';
import { adminRemovePhotoService } from '../services/profilePhotoService';
import { activityAreasService, activityCsvService, activityPeopleService, listActivityService } from '../services/teamActivity';

/*
  Account deletion and Team activity (22 Dec 2026)
    GET    /account/deletion                        the student: is a deletion pending?
    POST   /account/deletion                        { password } or { confirm: "DELETE" }: delete in 3 days
    DELETE /account/deletion                        Keep my account
    GET    /admin/students/:id/account              admins: the Account section of a student's profile
    POST   /admin/students/:id/deletion/cancel      admins: cancel a student's request
    POST   /admin/students/:id/delete               super admins: { reason, email } delete now
    GET    /admin/team/activity                     super admins: ?person=&area=&when=today|7d|30d|90d|12m&search=&before=
    GET    /admin/team/activity/people              super admins: staff cards (last active, actions this week)
    GET    /admin/team/activity/areas               super admins: the area names
    GET    /admin/team/activity.csv                 super admins: the same filters, as a CSV file
*/
const router = express.Router();

router.get('/account/deletion', loginRequired, handle((req) => myDeletionService(me(req))));
router.post('/account/deletion', loginRequired, handle((req) => requestDeletionService(me(req), req.body || {})));
router.delete('/account/deletion', loginRequired, handle((req) => cancelMyDeletionService(me(req))));

router.get('/admin/students/:id/account', adminLoginRequired, handle((req) => adminStudentAccountService(me(req), req.params.id)));
router.delete('/admin/students/:id/photo', adminLoginRequired, handle((req) => adminRemovePhotoService(req.params.id))); // a photo that breaks the Community rules
router.post('/admin/students/:id/deletion/cancel', adminLoginRequired, handle((req) => adminCancelDeletionService(me(req), req.params.id)));
router.post('/admin/students/:id/delete', superAdminLoginRequired, handle((req) => adminDeleteNowService(me(req), req.params.id, req.body || {})));

router.get('/admin/team/activity', superAdminLoginRequired, handle((req) => listActivityService(req.query)));
router.get('/admin/team/activity/people', superAdminLoginRequired, handle(() => activityPeopleService()));
router.get('/admin/team/activity/areas', superAdminLoginRequired, handle(async () => activityAreasService()));
router.get('/admin/team/activity.csv', superAdminLoginRequired, async (req, res, next) => {
  try {
    const csv = await activityCsvService(req.query);
    const day = new Date().toISOString().slice(0, 10);
    res.status(200).type('text/csv').set('Content-Disposition', `attachment; filename="team-activity-${day}.csv"`).send(csv);
  } catch (e) {
    next(e);
  }
});

export default router;
