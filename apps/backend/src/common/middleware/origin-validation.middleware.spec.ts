import { describe, it, expect, vi } from 'vitest';
import type { Request, Response, NextFunction } from 'express';

import { originValidationMiddleware } from './origin-validation.middleware.js';

describe('originValidationMiddleware', () => {
  const frontendOrigin = 'http://localhost:3000';

  function createMocks(method: string, origin?: string) {
    const req = {
      method,
      headers: {
        origin,
      },
    } as Request;

    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    } as unknown as Response;

    const next = vi.fn() as NextFunction;

    return { req, res, next };
  }

  it('should allow requests from the configured frontend origin', () => {
    const { req, res, next } = createMocks('POST', 'http://localhost:3000');

    originValidationMiddleware(frontendOrigin, req, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('should reject requests from an untrusted origin', () => {
    const { req, res, next } = createMocks('POST', 'http://malicious-site.com');

    originValidationMiddleware(frontendOrigin, req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Forbidden origin',
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('should reject requests without an Origin header', () => {
    const { req, res, next } = createMocks('POST');

    originValidationMiddleware(frontendOrigin, req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      message: 'Forbidden origin',
    });
    expect(next).not.toHaveBeenCalled();
  });

  it('should allow GET requests without an Origin header', () => {
    const { req, res, next } = createMocks('GET');

    originValidationMiddleware(frontendOrigin, req, res, next);

    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });
});
