import express from 'express';

/*
  Switched off (23 Dec 2026): the first version of the survey. The website has not used these
  addresses for a long time, and any signed in student could read every stored answer and add
  questions. Surveys now go to /career/survey and /survey-sessions.
*/
const router = express.Router();

router.use((_req, res) => {
  res.status(410).json({ ok: false, message: 'This address is no longer used.' });
});

export default router;
