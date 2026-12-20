import express from 'express';
import { adminLoginRequired } from '../middlewares/auth';
import { handle, me } from './handle';
import { adminSiteSettingsService, publicSiteSettingsService, updateSiteSettingsService } from '../services/siteSettingsService';

/*
  Website switches (20 Dec 2026)
    GET /site-settings          public: { financesEnabled }
    GET /admin/site-settings    admin: switches and who changed them last
    PUT /admin/site-settings    admin: { financesEnabled: true | false }
*/
const router = express.Router();

router.get('/site-settings', handle(() => publicSiteSettingsService()));
router.get('/admin/site-settings', adminLoginRequired, handle(() => adminSiteSettingsService()));
router.put('/admin/site-settings', adminLoginRequired, handle((req) => updateSiteSettingsService(me(req), req.body || {})));

export default router;
