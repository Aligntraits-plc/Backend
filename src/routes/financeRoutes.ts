import express from 'express';
import { superAdminLoginRequired } from '../middlewares/auth';
import { handle, me } from './handle';
import {
  addCostService,
  checkPaymentService,
  checkWaitingService,
  deleteCostService,
  editCostService,
  endingSoonService,
  endPlanService,
  exportPaymentsService,
  exportStatementService,
  financeOverviewService,
  financePaymentService,
  financePaymentsService,
  moneyOutService,
  resendReceiptService,
  statementMonthsService,
  statementService,
  switchOnService,
} from '../services/finance/financeService';

/*
  Finance (23 Dec 2026), mounted at /admin/finance. SUPER ADMINS ONLY, every address.

  GET    /overview?period=                      totals, what needs attention, charts
  GET    /ending                                students whose paid plan ends within 14 days
  GET    /payments?period&type&status&channel&search&page
  GET    /payments/:reference                   one payment
  POST   /payments/check-waiting                asks Paystack about payments waiting over an hour
  POST   /payments/:reference/check             asks Paystack about one payment
  POST   /payments/:reference/switch-on         paid, plan not on: switches it on
  POST   /payments/:reference/receipt           sends the student's receipt again
  POST   /payments/:reference/end-plan          after a full refund made in Paystack
  GET    /export?(same filters)                 CSV of payments
  GET    /money-out?period=
  POST   /costs   PATCH /costs/:id   DELETE /costs/:id
  GET    /statements   GET /statements/:month   GET /statements/:month/export

  There is no address that refunds or sends money.
*/
const router = express.Router();
router.use(superAdminLoginRequired);
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

const query = (req: express.Request) => req.query as Record<string, unknown>;
router.get('/overview', handle((req) => financeOverviewService(me(req), query(req))));
router.get('/ending', handle(() => endingSoonService()));
router.get('/payments', handle((req) => financePaymentsService(me(req), query(req))));
router.post('/payments/check-waiting', handle((req) => checkWaitingService(me(req))));
router.get('/payments/:reference', handle((req) => financePaymentService(me(req), req.params.reference)));
router.post('/payments/:reference/check', handle((req) => checkPaymentService(me(req), req.params.reference)));
router.post('/payments/:reference/switch-on', handle((req) => switchOnService(me(req), req.params.reference)));
router.post('/payments/:reference/receipt', handle((req) => resendReceiptService(me(req), req.params.reference)));
router.post('/payments/:reference/end-plan', handle((req) => endPlanService(me(req), req.params.reference)));
router.get('/export', handle((req) => exportPaymentsService(me(req), query(req))));
router.get('/money-out', handle((req) => moneyOutService(me(req), query(req))));
router.post('/costs', handle((req) => addCostService(me(req), req.body || {})));
router.patch('/costs/:id', handle((req) => editCostService(me(req), req.params.id, req.body || {})));
router.delete('/costs/:id', handle((req) => deleteCostService(me(req), req.params.id)));
router.get('/statements', handle(() => statementMonthsService()));
router.get('/statements/:month', handle((req) => statementService(me(req), req.params.month)));
router.get('/statements/:month/export', handle((req) => exportStatementService(me(req), req.params.month)));

export default router;
