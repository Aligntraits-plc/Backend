import express from 'express';
import { optionalLogin, superAdminLoginRequired } from '../middlewares/auth';
import { handle, me } from './handle';
import { adminAppService, appDownloadLink, cancelAppService, latestAppService, offerAppService, publishAppService, uploadAppService } from '../services/appRelease/service';
import { siteUrl } from '../services/rolesMail';

/*
  The Android app on the website (26 Dec 2026)
    GET    /app/latest?build=     public: what is live. The app sends its build number.
    GET    /app/download          public: sends the browser to the file
    GET    /admin/app             super admin: what is live, what waits, earlier versions
    POST   /admin/app/upload      super admin: the .apk itself as the body
    POST   /admin/app/:id/live    super admin: { notes, mustUpdate }
    DELETE /admin/app/:id         super admin: do not use the file that waits
    PUT    /admin/app/offer       super admin: { on }
*/
const router = express.Router();

router.get('/app/latest', optionalLogin, handle((req) => latestAppService(me(req), req.query.build)));
router.get('/app/download', async (_req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.redirect(302, (await appDownloadLink()) || `${siteUrl()}/app`);
  } catch (e) {
    next(e);
  }
});
router.get('/admin/app', superAdminLoginRequired, handle(() => adminAppService()));
router.post('/admin/app/upload', superAdminLoginRequired, handle((req) => uploadAppService(me(req), req)));
router.put('/admin/app/offer', superAdminLoginRequired, handle((req) => offerAppService(req.body?.on)));
router.post('/admin/app/:id/live', superAdminLoginRequired, handle((req) => publishAppService(me(req), req.params.id, req.body || {})));
router.delete('/admin/app/:id', superAdminLoginRequired, handle((req) => cancelAppService(req.params.id)));

export default router;
