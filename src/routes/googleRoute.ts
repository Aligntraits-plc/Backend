// src/routes/googleAuthRouter.ts
import express from 'express';
import passport from 'passport';
import googleController from '../controllers/googleCtl'; // Fixed import
import { isChallenge } from '../services/googleAuthService';
import MessageResponse from '../types/messageResponse';

const router = express.Router();

/*
  The app (26 Dec 2026) opens the same Google page in the phone's browser, with ?challenge=. Google
  hands the challenge back in `state`, and the answer goes to the app instead of the website.
  The website's own sign in has no challenge and works as before.
*/
router.get('/google', (req, res, next) => {
  const challenge = req.query.challenge;
  if (typeof challenge !== 'string' || !isChallenge(challenge)) return next();
  passport.authenticate('google', {
    session: false,
    scope: ['profile', 'email'],
    state: `app.${challenge}`,
    prompt: 'select_account', // a phone is often shared, so Google always asks which account
  } as passport.AuthenticateOptions)(req, res, next);
});
router.get('/google/callback', (req, res, next) => {
  const challenge = /^app\.(.+)$/.exec(String(req.query.state || ''))?.[1];
  if (!challenge || !isChallenge(challenge)) return next();
  passport.authenticate('google', { session: false }, (err: unknown, user: { id: string } | false) =>
    googleController.googleAppCallback(err, user, challenge, res)
  )(req, res, next);
});

router.get(
  '/google',
  passport.authenticate('google', {
    session: false,
    scope: ['profile', 'email'],
  })
);

router.get(
  '/google/callback',
  passport.authenticate('google', {
    session: false,
    failureRedirect: '/login',
  }),
  googleController.googleAuthCallback
);

// The site swaps the one time code from the Google redirect for a login token.
router.post('/exchange', googleController.exchangeGoogleLoginCode);
// The app does the same, with the secret only that phone knows.
router.post('/app-exchange', googleController.exchangeGoogleAppCode);

export default router;
// http://localhost:3000/api/v1/google-auth/google/callback
// http://localhost:3000/api/v1/google-auth/google
