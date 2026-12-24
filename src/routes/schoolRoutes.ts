import express from 'express';
import {
  optionalLogin,
  adminContCrtorLoginRequired,
  adminLoginRequired,
  staffLoginRequired,
} from '../middlewares/auth';
import {
  createCourseController,
  createSchoolController,
  getAllSchoolsController,
  getSchoolByIdController,
  updateCourseController,
  deleteSchoolsController,
  searchSchoolsController,
  deleteCourseController,
  updateSchoolController,
  getCourseByIdController,
  getAllCoursesController,
  searchCoursesController,
  getAllHistoryController,
  getAdminDashboard,
} from '../controllers/schoolController';
import multer from 'multer';
import MessageResponse from '../types/messageResponse';

import { rateLimit } from '../middlewares/rateLimit';

const router = express.Router();

const storage = multer.memoryStorage();
const upload = multer({ storage });

// school
router.post<{}, MessageResponse>(
  '/add-school',
  adminLoginRequired,
  upload.single('logo'),
  createSchoolController
);

// course
router.post<{}, MessageResponse>(
  '/add-course',
  adminLoginRequired,
  upload.single('image'),
  createCourseController
);

/*
  AlignTraits data stays with AlignTraits (24 December 2026). The full lists are for admin panel
  accounts only. Visitors get the public search page, 12 cards at a time, and never the subjects,
  grades or cut-offs. Signed in students read a course through /career/course-page.
*/
// school
router.get('/get/all', staffLoginRequired, getAllSchoolsController);
router.get('/get/:id', optionalLogin, getSchoolByIdController);

// get a single course by ID
router.get('/course/:id', rateLimit({ max: 300, minutes: 10 }), optionalLogin, getCourseByIdController);

// get all courses
router.get('/courses', staffLoginRequired, getAllCoursesController); // ?short=1 leaves out the long texts

// the public search page: 12 courses at a time. A whole school can share one address, so the limit is roomy.
router.get('/courses/search', rateLimit({ max: 300, minutes: 10 }), searchCoursesController);

// update course
router.patch(
  '/course/:id',
  adminContCrtorLoginRequired,
  upload.single('image'),
  updateCourseController
);

// delete course
router.delete('/course/delete/:id', adminLoginRequired, deleteCourseController);

// update school
router.patch(
  '/update/:id',
  adminContCrtorLoginRequired,
  upload.single('logo'),
  updateSchoolController
);

// delete school and associated courses
router.delete('/delete/:schoolId', adminLoginRequired, deleteSchoolsController);

// search schools by location
// router.get('/search/location/:location', searchSchoolsController);
router.get('/search/location', staffLoginRequired, searchSchoolsController);

// Content managers run uploads too, so they see the upload history.
router.get('/get/all/history', adminContCrtorLoginRequired, getAllHistoryController);

// New route for Admin Dashboard
// curl "http://localhost:3000/api/v1/admin/dashboard?startDate=2024-01-01&endDate=2024-12-31&location=Lagos" \
// -H "Authorization: Bearer <admin-token>"
router.get<{}, MessageResponse>(
  '/admin/dashboard',
  adminLoginRequired,
  getAdminDashboard
);

export default router;
