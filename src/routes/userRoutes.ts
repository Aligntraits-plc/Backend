import express from 'express';
import { loginRequired } from '../middlewares/auth';
import {
  getUserData,
  updateUserProfile,
  uploadUserPicture,
  updateUserPassword,
  getUserActivity,
  lookupAccount,
} from '../controllers/userController';
import MessageResponse from '../types/messageResponse';
import { rateLimit } from '../middlewares/rateLimit';
import { imageUpload } from '../middlewares/uploads';
import { handle, me } from './handle';
import { photoInCommunityService, removePhotoService, savePhotoService } from '../services/profilePhotoService';

const router = express.Router();

router.get<{}, MessageResponse>('/', loginRequired, getUserData);

router.get<{}, MessageResponse>('/activity', loginRequired, getUserActivity);

// For visitors: does this email have an account? Yes or no, nothing else.
// Limited per address so nobody can test long lists of emails.
router.post<{}, MessageResponse>('/lookup', rateLimit({ max: 100, minutes: 10 }), lookupAccount);

// The old GET /users/email/:email lookup was removed (2 Dec 2026): the site uses /lookup.

router.patch<{}, MessageResponse>('/', loginRequired, updateUserProfile);

router.patch<{}, MessageResponse>(
  '/picture',
  loginRequired,
  imageUpload('profile'), // images only, up to 5 MB (23 Dec 2026)
  uploadUserPicture
);

// Settings, Profile: the photo, and whether Community shows it (23 Dec 2026).
router.patch('/photo', loginRequired, imageUpload('profile'), handle((req) => savePhotoService(me(req), req.file)));
router.patch('/photo/community', loginRequired, handle((req) => photoInCommunityService(me(req), req.body?.show)));
router.delete('/photo', loginRequired, handle((req) => removePhotoService(me(req))));

router.patch<{}, MessageResponse>(
  '/password',
  loginRequired,
  updateUserPassword
);

export default router;
