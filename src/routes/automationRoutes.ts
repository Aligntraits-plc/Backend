import express from 'express';
import { adminLoginRequired } from '../middlewares/auth';
import { handle, me } from './handle';
import {
  adminAutomationService,
  adminDraftsService,
  approveDraft,
  rejectDraft,
  runNowService,
  undoDraft,
  unsubscribePage,
  updateAutomationService,
} from '../services/automation/service';

/*
  Automate with Claude (21 Dec 2026)
    GET  /admin/automation                    the Automate page: switches, credit, analytics, features
    PUT  /admin/automation                    { enabled?, budgetUsd?, creditAddedUsd?, features?: { key: { on?, auto? } } }
    POST /admin/automation/run/:feature       Run now
    GET  /admin/automation/drafts?view=pending|auto&feature=
    POST /admin/automation/drafts/:id/approve { edits? }
    POST /admin/automation/drafts/:id/reject
    POST /admin/automation/drafts/:id/undo
    GET  /automation/unsubscribe?t=           public: "Stop these emails" in the parent weekly email
*/
const router = express.Router();

router.get('/admin/automation', adminLoginRequired, handle(() => adminAutomationService()));
router.put('/admin/automation', adminLoginRequired, handle((req) => updateAutomationService(me(req), req.body || {})));
router.post('/admin/automation/run/:feature', adminLoginRequired, handle((req) => runNowService(req.params.feature)));
router.get('/admin/automation/drafts', adminLoginRequired, handle((req) => adminDraftsService(req.query)));
router.post('/admin/automation/drafts/:id/approve', adminLoginRequired, handle((req) => approveDraft(req.params.id, me(req), req.body?.edits)));
router.post('/admin/automation/drafts/:id/reject', adminLoginRequired, handle((req) => rejectDraft(req.params.id, me(req))));
router.post('/admin/automation/drafts/:id/undo', adminLoginRequired, handle((req) => undoDraft(req.params.id, me(req))));
router.get('/automation/unsubscribe', async (req, res, next) => {
  try {
    const r = await unsubscribePage(req.query.t);
    res.status(r.status).type('html').send(r.html);
  } catch (e) {
    next(e);
  }
});

export default router;
