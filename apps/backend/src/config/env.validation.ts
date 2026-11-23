export function validateEnvironment(config: Record<string, unknown>) {
  const jwtSecret = config.JWT_SECRET;
  const jwtExpiresIn = config.JWT_EXPIRES_IN;
  const frontendOrigin = config.FRONTEND_ORIGIN;
  const chatModel = config.OPENAI_CHAT_MODEL;

  if (typeof jwtSecret !== 'string' || jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters long');
  }
  if (
    typeof jwtExpiresIn !== 'string' ||
    !/^\d+$/.test(jwtExpiresIn) ||
    Number(jwtExpiresIn) <= 0
  ) {
    throw new Error('JWT_EXPIRES_IN must be a positive integer');
  }

  if (typeof frontendOrigin !== 'string') {
    throw new Error('FRONTEND_ORIGIN must be configured');
  }

  let parsedOrigin: URL;

  try {
    parsedOrigin = new URL(frontendOrigin);
  } catch {
    throw new Error('FRONTEND_ORIGIN must be a valid URL');
  }

  if (
    !['http:', 'https:'].includes(parsedOrigin.protocol) ||
    parsedOrigin.origin !== frontendOrigin
  ) {
    throw new Error(
      'FRONTEND_ORIGIN must be an HTTP or HTTPS origin without a path',
    );
  }

  if (typeof chatModel !== 'string' || chatModel.trim().length === 0) {
    throw new Error('OPENAI_CHAT_MODEL must be configured');
  }

  return config;
}
