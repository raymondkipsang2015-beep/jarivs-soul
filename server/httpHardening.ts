import type { NextFunction, Request, Response } from 'express';

export function securityHeadersMiddleware(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Permissions-Policy', 'geolocation=(), payment=(), usb=()');
  // Intentionally omit X-Frame-Options so embedded studio preview iframes continue working.
  next();
}

export function jsonSyntaxErrorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!err) {
    next();
    return;
  }
  const errObj = err as { type?: string; status?: number; statusCode?: number };
  if (errObj.type === 'entity.too.large' || errObj.status === 413) {
    res.status(413).json({ error: 'Request payload exceeds maximum allowed size.' });
    return;
  }
  if (err instanceof SyntaxError && (errObj.status === 400 || errObj.statusCode === 400 || 'body' in err)) {
    res.status(400).json({ error: 'Malformed JSON request body.' });
    return;
  }
  next(err);
}

export function apiNotFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ error: 'API endpoint not found.' });
}
