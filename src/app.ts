import express from 'express';
import morgan from 'morgan';
import helmet from 'helmet';
import passport from 'passport';

import * as middlewares from './middlewares';
import { originLock } from './middlewares/originLock';
import api from './api';
import MessageResponse from './types/messageResponse';
import { scheduleClearBulkOperationFailuresJob } from './jobs/clearBulkOperationFailuresJob';
import { scheduleCommunityReminderJob } from './jobs/communityReminderJob';
import { ensureRolesTables } from './services/rolesTables';
import { ensureUniversityTables } from './services/university/universityTables';
import { ensureOneRecordPerStudent } from './services/academicRecordStore';
import { startNewsSchedule } from './services/newsService';
import { startAutomationSchedule } from './services/automation/service';
import { activityMiddleware } from './services/teamActivity';
import { startDeletionSchedule } from './services/accountDeletion';
import { startFinanceSchedule } from './jobs/financeJob';
import { healthMiddleware, startSystemWatch } from './services/systemHealth';
import { startPlanReminders } from './services/planReminders';
import { ensureSpeedIndexes } from './services/speedIndexes';
import { startLoginCutoffs } from './services/loginCutoff';
import { startNotifications } from './services/notifications/schedule';

require('dotenv').config();

const app = express();

app.set('trust proxy', true); // Trust ngrok/Render proxies

app.use(morgan('dev'));
app.use(helmet());
// Only aligntraits.com may call the API from a browser (see middlewares/originLock.ts).
app.use(originLock());
app.use(express.json());
app.use(passport.initialize()); // Initialize Passport

// The public /downloads folder was removed. Reports are now sent straight to
// the admin who asked for them (see GET /api/v1/bulk/download).

app.get<{}, MessageResponse>('/', (req, res) => {
  res.status(200).json({
    ok: true,
    message: '🦄🌈✨👋🌎🌍🌏✨🌈🦄',
  });
});

// System: notes requests that end in a server error (23 Dec 2026).
app.use('/api/v1', healthMiddleware);
// Team activity: every change made by admin panel staff is written down (22 Dec 2026).
app.use('/api/v1', activityMiddleware);
app.use('/api/v1', api);
// Start the cron job when the application starts
scheduleClearBulkOperationFailuresJob();
scheduleCommunityReminderJob();
// Make sure the Roles v1 tables and columns exist before the first request needs them.
ensureRolesTables();
ensureUniversityTables().catch(() => undefined);
// One results record per student: merge any duplicates, then forbid new ones.
ensureOneRecordPerStudent();
// Education news: fetch approved sources every 6 hours (admins publish what students see).
startNewsSchedule();
startAutomationSchedule();
// Accounts whose 3 days are over are deleted every 10 minutes; old team activity goes daily.
startDeletionSchedule();
// Finance: reads Paystack every night (23 Dec 2026).
startFinanceSchedule();
// System page and its emails, plan reminders, and indexes that keep pages fast (23 Dec 2026).
startSystemWatch();
startPlanReminders();
// A changed password signs out other devices, and the bell in the app (25 Dec 2026).
startLoginCutoffs();
startNotifications();
ensureSpeedIndexes().catch(() => undefined);

app.use(middlewares.notFound);
app.use(middlewares.errorHandler);

export default app;
