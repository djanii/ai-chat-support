import { describe, it, expect } from 'vitest';
import { validateEnvironment } from './env.validation.js';

describe('validateEnvironment', () => {
  const validConfig = {
    JWT_SECRET: 'a'.repeat(64),
    JWT_EXPIRES_IN: '900',
    FRONTEND_ORIGIN: 'http://localhost:3000',
    OPENAI_CHAT_MODEL: 'gpt-6-luna',
  };

  it('should accept valid configuration', () => {
    expect(validateEnvironment(validConfig)).toEqual(validConfig);
  });

  it('should reject a missing or short JWT secret', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        JWT_EXPIRES_IN: '0',
      }),
    ).toThrow('JWT_EXPIRES_IN must be a positive integer');
  });

  it('should reject a non-numeric JWT expiration', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        JWT_EXPIRES_IN: '15m',
      }),
    ).toThrow('JWT_EXPIRES_IN must be a positive integer');
  });

  it('should reject an invalid frontend origin', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        FRONTEND_ORIGIN: 'not-a-url',
      }),
    ).toThrow('FRONTEND_ORIGIN must be a valid URL');
  });

  it('should reject a frontend URL containing a path', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        FRONTEND_ORIGIN: 'http://localhost:3000/dashboard',
      }),
    ).toThrow('FRONTEND_ORIGIN must be an HTTP or HTTPS origin without a path');
  });
});
