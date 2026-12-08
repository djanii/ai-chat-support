import { describe, it, expect } from 'vitest';
import { validateEnvironment } from './env.validation.js';

describe('validateEnvironment', () => {
  const validConfig = {
    JWT_SECRET: 'a'.repeat(64),
    JWT_EXPIRES_IN: '900',
    FRONTEND_ORIGIN: 'http://localhost:3000',
    OPENAI_CHAT_MODEL: 'gpt-6-luna',
    DATABASE_URL: 'postgresql://user:password@localhost:5432/ai_chat_support',
    OPENAI_API_KEY: 'test-api-key',
    OPENAI_EMBEDDING_MODEL: 'text-embedding-3-small',
  };

  it('should accept valid configuration', () => {
    expect(validateEnvironment(validConfig)).toEqual(validConfig);
  });

  it('should reject a missing or short JWT secret', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        JWT_SECRET: 'too-short',
      }),
    ).toThrow('JWT_SECRET must be at least 32 characters long');
  });

  it('should reject a non-numeric JWT expiration', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        JWT_EXPIRES_IN: '15m',
      }),
    ).toThrow('JWT_EXPIRES_IN must be a positive integer');
  });

  it('should reject an unsafe JWT expiration integer', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        JWT_EXPIRES_IN: '9007199254740992',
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

  it('should reject an invalid database URL', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        DATABASE_URL: 'mysql://localhost/database',
      }),
    ).toThrow('DATABASE_URL must use the postgres or postgresql protocol');
  });

  it('should reject a missing OpenAI API key', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        OPENAI_API_KEY: '',
      }),
    ).toThrow('OPENAI_API_KEY must be configured');
  });

  it('should reject a missing embedding model', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        OPENAI_EMBEDDING_MODEL: '',
      }),
    ).toThrow('OPENAI_EMBEDDING_MODEL must be configured');
  });

  it('should reject HTTP frontend origins in production', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        NODE_ENV: 'production',
      }),
    ).toThrow('FRONTEND_ORIGIN must be an HTTP or HTTPS origin without a path');
  });

  it('should reject an invalid port', () => {
    expect(() =>
      validateEnvironment({
        ...validConfig,
        PORT: '70000',
      }),
    ).toThrow('PORT must be an integer between 1 and 65535');
  });
});
