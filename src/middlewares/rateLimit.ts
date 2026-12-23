import { NextFunction, Request, Response } from 'express';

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
