export function validateEnvironment(config: Record<string, unknown>) {
  const jwtSecret = config.JWT_SECRET;
  const jwtExpiresIn = config.JWT_EXPIRES_IN;
  const frontendOrigin = config.FRONTEND_ORIGIN;
  const chatModel = config.OPENAI_CHAT_MODEL;
  const databaseUrl = config.DATABASE_URL;
  const openAiApiKey = config.OPENAI_API_KEY;
  const embeddingModel = config.OPENAI_EMBEDDING_MODEL;

  if (typeof databaseUrl !== 'string' || databaseUrl.trim().length === 0) {
    throw new Error('DATABASE_URL must be configured');
  }

  let parsedDatabaseUrl: URL;

  try {
    parsedDatabaseUrl = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid URL');
  }

  if (!['postgres:', 'postgresql:'].includes(parsedDatabaseUrl.protocol)) {
    throw new Error(
      'DATABASE_URL must use the postgres or postgresql protocol',
    );
  }

  if (typeof openAiApiKey !== 'string' || openAiApiKey.trim().length === 0) {
    throw new Error('OPENAI_API_KEY must be configured');
  }

  if (typeof chatModel !== 'string' || chatModel.trim().length === 0) {
    throw new Error('OPENAI_CHAT_MODEL must be configured');
  }

  if (
    typeof embeddingModel !== 'string' ||
    embeddingModel.trim().length === 0
  ) {
    throw new Error('OPENAI_EMBEDDING_MODEL must be configured');
  }

  if (typeof jwtSecret !== 'string' || jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters long');
  }
  if (
    typeof jwtExpiresIn !== 'string' ||
    !/^\d+$/.test(jwtExpiresIn) ||
    !Number.isSafeInteger(Number(jwtExpiresIn)) ||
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
    parsedOrigin.origin !== frontendOrigin ||
    (config.NODE_ENV === 'production' && parsedOrigin.protocol !== 'https:')
  ) {
    throw new Error(
      'FRONTEND_ORIGIN must be an HTTP or HTTPS origin without a path',
    );
  }

  const port = config.PORT;

  if (port !== undefined) {
    const parsedPort = Number(port);

    if (
      (typeof port !== 'string' && typeof port !== 'number') ||
      !Number.isInteger(parsedPort) ||
      parsedPort < 1 ||
      parsedPort > 65535
    ) {
      throw new Error('PORT must be an integer between 1 and 65535');
    }
  }

  return config;
}
