import express from 'express';
import { loginRequired } from '../middlewares/auth';
import { handle, me } from './handle';
import {
  listNotificationsService,
  notificationSettingsService,
  pauseChannelService,
  readNotificationsService,
  removeNotificationService,
  saveNotificationSettingsService,
  unreadCountService,
} from '../services/notifications/store';
import { stopEmailsPage } from '../services/notifications/nudges';
import { addPhoneService, removePhoneService, testAlertService } from '../services/notifications/phone';

/*
  The bell (25 Dec 2026). Every route is for the signed-in student's own notifications.
    GET    /notifications?group=&before=     newest first, 40 at a time
    GET    /notifications/count              the number on the bell
    POST   /notifications/read               { ids } or { all: true, group? }
    GET    /notifications/settings           phone and email per group, quiet time, practice reminder
    PUT    /notifications/settings           only what is sent changes
    POST   /notifications/pause              { slug, on } a channel, for 8 hours
    POST   /notifications/device             { fid } this phone may show alerts
    DELETE /notifications/device             { fid } it may not any more
    POST   /notifications/test               a test alert to this student's phones
    GET    /notifications/stop-emails?t=     public: "Stop these emails" in the practice email
    DELETE /notifications/:id                remove one from the list
*/
const router = express.Router();

router.get('/', loginRequired, handle((req) => listNotificationsService(me(req), req.query)));
router.get('/count', loginRequired, handle((req) => unreadCountService(me(req))));
router.post('/read', loginRequired, handle((req) => readNotificationsService(me(req), req.body || {})));
router.get('/settings', loginRequired, handle((req) => notificationSettingsService(me(req))));
router.put('/settings', loginRequired, handle((req) => saveNotificationSettingsService(me(req), req.body || {})));
router.post('/pause', loginRequired, handle((req) => pauseChannelService(me(req), req.body || {})));
router.post('/device', loginRequired, handle((req) => addPhoneService(me(req), req.body || {}, (req as any).loginAt)));
router.delete('/device', loginRequired, handle((req) => removePhoneService(me(req), req.body || {})));
router.post('/test', loginRequired, handle((req) => testAlertService(me(req))));
router.get('/stop-emails', async (req, res, next) => {
  try {
    const r = await stopEmailsPage(req.query.t);
    res.status(r.status).type('html').send(r.html);
  } catch (e) {
    next(e);
  }
});
router.delete('/:id', loginRequired, handle((req) => removeNotificationService(me(req), req.params.id)));

export default router;
