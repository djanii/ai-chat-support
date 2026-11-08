import type { Request, Response, NextFunction } from 'express';

export function originValidationMiddleware(
  frontendOrigin: string,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const stateChangingMethods = ['POST', 'PUT', 'PATCH', 'DELETE'];

  if (!stateChangingMethods.includes(req.method)) {
    return next();
  }

  const origin = req.headers.origin;

  if (!origin || origin !== frontendOrigin) {
    res.status(403).json({
      message: 'Forbidden origin',
    });
    return;
  }

  next();
}
