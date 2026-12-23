import express from 'express';
import { superAdminLoginRequired } from '../middlewares/auth';
import { handle, me } from './handle';
import { setAlertsService, systemNoticeService, systemService } from '../services/systemHealth';

/*
  System (23 Dec 2026), mounted at /admin/system. SUPER ADMINS ONLY.
  GET /          what is working, problems in the last 30 days, and whether I get alert emails
  PUT /alerts    { on } my own switch
  GET /notice    the red notice for the admin panel, or null
*/
const router = express.Router();
router.use(superAdminLoginRequired);
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
router.get('/', handle((req) => systemService(me(req))));
router.put('/alerts', handle((req) => setAlertsService(me(req), req.body?.on)));
router.get('/notice', handle(() => systemNoticeService()));
export default router;
