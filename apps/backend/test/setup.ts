process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;

process.env.JWT_SECRET = 'test-secret-key-for-e2e-tests-at-least-32-chars';

process.env.JWT_EXPIRES_IN = '900';
process.env.FRONTEND_ORIGIN = 'http://localhost:3000';
