import { NextFunction, Request, Response } from 'express';
import { isPanelStaff } from '../services/roles';

/*
  A small per-address limit for public routes that need no login, so they cannot be
  flooded or used to test thousands of emails. It counts in memory, per server, which is
  enough for one Railway instance. Each route gets its own counter.

  Many students on one mobile network or in one school lab share an address, so limits here are
  high (23 Dec 2026). Sign in and email codes are also limited per email, which is what protects
  an account.

    router.post('/lookup', rateLimit({ max: 20, minutes: 10 }), handler)
*/
export function rateLimit({ max, minutes, message }: { max: number; minutes: number; message?: string }) {
  const windowMs = minutes * 60 * 1000;
  const hits = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      res.status(429).json({ ok: false, message: message || 'Too many tries. Please wait a few minutes and try again.' });
      return;
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 5000) hits.clear(); // keep memory small
    next();
  };
}

/*
  A limit for each signed in account (24 December 2026), so nobody can copy every course with one
  free login. Use it after loginRequired. It follows the account, not the address, so a school lab
  or a mobile network that shares one address is never held up. Admin panel accounts have no limit.

    router.get('/course-page/:id', loginRequired, accountLimit({ perDay: 300, per10Minutes: 80 }), handler)
*/
const DAY = 24 * 60 * 60 * 1000;
const TEN_MINUTES = 10 * 60 * 1000;
export function accountLimit({ perDay, per10Minutes }: { perDay: number; per10Minutes: number }) {
  const seen = new Map<string, { day: number; count: number; recent: number[] }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const user = (req as any).user as { id: string; role?: string } | undefined;
    if (!user || isPanelStaff(user as any)) return next();
    const now = Date.now();
    const day = Math.floor(now / DAY);
    if (seen.size > 20000) for (const [k, v] of seen) if (v.day !== day) seen.delete(k); // keep memory small
    let mine = seen.get(user.id);
    if (!mine || mine.day !== day) seen.set(user.id, (mine = { day, count: 0, recent: mine?.recent || [] }));
    mine.recent = mine.recent.filter((t) => now - t < TEN_MINUTES);
    const today = mine.count >= perDay;
    if (today || mine.recent.length >= per10Minutes) {
      return res.status(429).json({
        ok: false,
        message: today ? 'You have opened a lot of courses today. Please come back tomorrow.' : 'You are opening courses very fast. Please wait a few minutes and try again.',
      });
    }
    mine.count++;
    mine.recent.push(now);
    next();
  };
}
