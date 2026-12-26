// src/controllers/googleCtl.ts
import { NextFunction, Request, Response } from 'express';
import {
  createGoogleAppCode,
  createGoogleLoginCode,
  exchangeGoogleAppCodeService,
  exchangeGoogleLoginCodeService,
} from '../services/googleAuthService';
import { signedIn } from '../services/notifications/events';

const googleAuthCallback = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const user = req.user;
    if (!user) {
      throw new Error('User not authenticated');
    }
    // Send a one time code, never the login token, in the address. The code
    // sits after # so it is not sent to any server, and the site swaps it for
    // the token with POST /google-auth/exchange.
    const code = await createGoogleLoginCode((user as any).id);
    res.redirect(`${process.env.WEBSITE_URL}/auth/success#code=${code}`);
  } catch (error) {
    next(error);
  }
};

const exchangeGoogleLoginCode = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const result: any = await exchangeGoogleLoginCodeService(req.body?.code);
    if (result.ok) signedIn(result.data?.token, req);
    res.status(result.status).json(result);
  } catch (error) {
    next(error);
  }
};

// The app's own address. Only a phone with the app opens it.
const APP_ADDRESS = 'com.aligntraits.app://signin';

/** Always goes back to the app, also when the student closed Google's page or something failed. */
const googleAppCallback = async (err: unknown, user: { id: string } | false, challenge: string, res: Response) => {
  try {
    if (err || !user) throw err || new Error('cancelled');
    res.redirect(`${APP_ADDRESS}?code=${await createGoogleAppCode(user.id, challenge)}`);
  } catch (e) {
    if ((e as Error)?.message !== 'cancelled') console.error('Google sign in from the app:', e);
    res.redirect(`${APP_ADDRESS}?error=${(e as Error)?.message === 'cancelled' ? 'cancelled' : 'failed'}`);
  }
};

const exchangeGoogleAppCode = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result: any = await exchangeGoogleAppCodeService(req.body?.code, req.body?.verifier);
    if (result.ok) signedIn(result.data?.token, req);
    res.status(result.status).json(result);
  } catch (error) {
    next(error);
  }
};

export default {
  googleAppCallback,
  exchangeGoogleAppCode,
  googleAuthCallback,
  exchangeGoogleLoginCode,
};
