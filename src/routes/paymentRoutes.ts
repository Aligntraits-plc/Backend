// ```typescript
import express from 'express';
import {
  getTransactionRecords,
  // initializeSubscriptionPayment,
  // verifyPaymentWebhook,
  // handlePaymentCallback,
} from '../controllers/paymentController';
import MessageResponse from '../types/messageResponse';
import { superAdminLoginRequired } from '../middlewares/auth';

const router = express.Router();

// Initialize payment for a subscription plan
// router.post<{}, MessageResponse>(
//   '/paystack/subscription',
//   initializeSubscriptionPayment
// );
// // Webhook
// router.post('/webhook', verifyPaymentWebhook);
// Every payment ever made, with emails and references: admins only.
// Every student's payments: super admins only (23 Dec 2026). The Finance page has its own addresses.
router.get('/fetch/transaction', superAdminLoginRequired, getTransactionRecords);

export default router;
