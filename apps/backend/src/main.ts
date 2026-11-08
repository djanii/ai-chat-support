import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

import { ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';

import { originValidationMiddleware } from './common/middleware/origin-validation.middleware.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  const frontendOrigin = process.env.FRONTEND_ORIGIN;

  if (!frontendOrigin) {
    throw new Error('FRONTEND_ORIGIN is not configured');
  }

  app.enableCors({
    origin: frontendOrigin,
    credentials: true,
  });

  app.use(originValidationMiddleware.bind(null, frontendOrigin));

  app.use(cookieParser());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  await app.listen(process.env.PORT ?? 3000);
}
await bootstrap();
