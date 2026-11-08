import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

import { ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';

import type { Request, Response, NextFunction } from 'express';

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

  app.use((req: Request, res: Response, next: NextFunction) => {
    const stateChangingMethods = ['POST', 'PUT', 'PATCH', 'DELETE'];

    if (!stateChangingMethods.includes(req.method)) {
      return next();
    }

    const origin = req.headers.origin;

    if (origin && origin !== frontendOrigin) {
      return res.status(403).json({
        message: 'Forbidden origin',
      });
    }

    next();
  });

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
