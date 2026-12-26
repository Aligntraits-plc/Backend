import express from 'express';

import MessageResponse from '../types/messageResponse';
import UserRoutes from '../routes/userRoutes';
import AuthRoutes from '../routes/authRoutes';
import surveyRoutes from '../routes/surveryRoutes';
import schoolRoutes from '../routes/schoolRoutes';
import bulkRoutes from '../routes/bulk-test-route';
import superAdminRoutes from '../routes/superAdminRoute';
import WaitlistRoutes from '../routes/waitistRoutes';
import GoogleRoutes from '../routes/googleRoute';
import DashboardRoutes from '../routes/dashboardRoutes';
import SkillRoutes from '../routes/skillRoutes';
import AdmissionLogicRoutes from '../routes/admissionLogicRoute';
import AdminResetRoutes from '../routes/admin/adminPasswordResetRoutes';
import CareerRoutes from '../routes/careerPathRoutes';
import AdmissionDataRoutes from '../routes/admissionDataRoutes';
import ServerEligibilityRoutes from '../routes/eligibility/serverEligibilityRoute';
import CourseCategoriesRoutes from '../routes/courseCategoriesRoutes';
import PaymentRoutes from '../routes/paymentRoutes';
import FeedbackRoutes from '../routes/feedbackRoutes';
// for testing monthly payment
import MonthlyPaymentRoutes from '../routes/monthlyPaymentRoutes';
import BulkImageuploadRoutes from '../routes/bulkImageuploadRoute';
import FormsRoutes from '../routes/formsRoutes';
import SchoolCodeRoutes from '../routes/schoolCodeRoutes';
import CommunityRoutes from '../routes/communityRoutes';
import RolesRoutes from '../routes/rolesRoutes';
import GrowthRoutes from '../routes/growthRoutes';
import FinanceRoutes from '../routes/financeRoutes';
import SystemRoutes from '../routes/systemRoutes';
import UniversityRoutes from '../routes/universityRoutes';
import SiteSettingsRoutes from '../routes/siteSettingsRoutes';
import AppReleaseRoutes from '../routes/appReleaseRoutes';
import AutomationRoutes from '../routes/automationRoutes';
import AccountRoutes from '../routes/accountRoutes';
import NotificationRoutes from '../routes/notificationRoutes';

const router = express.Router();

router.get<{}, MessageResponse>('/', (req, res) => {
  res.status(200).json({
    ok: true,
    message: 'AlignTraits API v1 - 👋🌎🌍🌏',
  });
});

router.use('/users', UserRoutes);
router.use('/auth', AuthRoutes);
router.use('/school', schoolRoutes);
router.use('/bulk', bulkRoutes);
router.use('/super-admin', superAdminRoutes);
router.use('/survey', surveyRoutes);
router.use('/waitlist', WaitlistRoutes);
router.use('/google-auth', GoogleRoutes);
router.use('/dashboard', DashboardRoutes);
router.use('/skill', SkillRoutes);
router.use('/admission-logic', AdmissionLogicRoutes);
router.use('/admin-reset', AdminResetRoutes);
router.use('/career', CareerRoutes);
router.use('/admission-data', AdmissionDataRoutes);
router.use('/server/eligible', ServerEligibilityRoutes);
// Switched off (22 Dec 2026): the old Wetrocloud AI eligibility check. The website no longer
// uses it, and it could run up charges on the Wetrocloud account.
router.use('/wetrocloud/eligible', (_req, res) => {
  res.status(410).json({ ok: false, message: 'This address is no longer used.' });
});
router.use('/categories/course', CourseCategoriesRoutes);
router.use('/payment', PaymentRoutes);
router.use('/feedback', FeedbackRoutes);
// for testing monthly payment
router.use('/monthly/payment', MonthlyPaymentRoutes);
router.use('/images', BulkImageuploadRoutes);
// Website forms: ambassador applications and pilot requests
router.use('/forms', FormsRoutes);
router.use('/school-codes', SchoolCodeRoutes);
router.use('/community', CommunityRoutes);
// Referral partners, school insights, news, practice exams, ambassador flags (3 Dec 2026)
// Finance: money in, money out and statements, super admins only (23 Dec 2026)
router.use('/admin/finance', FinanceRoutes);
router.use('/notifications', NotificationRoutes);
router.use('/admin/system', SystemRoutes); // super admins only
router.use('/', GrowthRoutes);
router.use('/', UniversityRoutes);
router.use('/', RolesRoutes);
// Website switches: Finances on or off (20 Dec 2026)
router.use('/', SiteSettingsRoutes);
router.use('/', AppReleaseRoutes); // the Android app on the website (26 Dec 2026)
router.use('/', AutomationRoutes);
router.use('/', AccountRoutes);

export default router;
