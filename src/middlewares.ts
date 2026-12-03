import { NextFunction, Request, Response } from 'express';

import ErrorResponse from './types/errorResponse';

export function notFound(req: Request, res: Response, next: NextFunction) {
  res.status(404);
  const error = new Error(`🔍 - Not Found - ${req.originalUrl}`);
  next(error);
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(
  err: Error,
  req: Request,
  res: Response<ErrorResponse>,
  next: NextFunction,
) {
  console.log(err);
  const statusCode = res.statusCode !== 200 ? res.statusCode : 500;
  res.status(statusCode);
  // Code details stay on the server unless this is a developer's machine
  // (NODE_ENV=development). Unexpected errors (500) get a plain message, so a database
  // or code error is never shown to the public. Errors a route marked on purpose
  // (400, 404...) keep their message.
  const dev = process.env.NODE_ENV === 'development';
  res.json({
    ok: false,
    message: statusCode >= 500 && !dev ? 'Something went wrong on our side. Please try again.' : err.message,
    stack: dev ? err.stack : '🥞',
  });
}
