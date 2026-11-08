import { Test, TestingModule } from '@nestjs/testing';
import { vi } from 'vitest';
import { JwtService } from '@nestjs/jwt';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';

import { DatabaseService } from '../src/database/database.service.js';
import { AuthService } from '../src/auth/auth.service.js';

const testUser = {
  id: 'user-123',
  email: 'test@example.com',
};

const databaseServiceMock = {
  query: vi.fn().mockResolvedValue({
    rows: [testUser],
    rowCount: 1,
  }),
};

const authServiceMock = {
  register: vi.fn().mockResolvedValue({
    user: testUser,
    accessToken: 'test-access-token',
  }),
  login: vi.fn().mockResolvedValue({
    user: testUser,
    accessToken: 'test-access-token',
  }),
};

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              JWT_SECRET: 'test-secret-key-for-e2e-tests',
              JWT_EXPIRES_IN: '900',
            }),
          ],
        }),
        AppModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue(databaseServiceMock)
      .overrideProvider(AuthService)
      .useValue(authServiceMock)
      .compile();

    app = moduleFixture.createNestApplication();

    app.use(cookieParser());

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await app.init();
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
  });

  describe('Authentication', () => {
    it('should reject requests to /auth/me without authentication', () => {
      return request(app.getHttpServer()).get('/auth/me').expect(401);
    });

    it('should reject requests to /documents without authentication', () => {
      return request(app.getHttpServer()).get('/documents').expect(401);
    });

    it('should return the authenticated user with a valid JWT cookie', async () => {
      const jwtService = app.get(JwtService, { strict: false });

      const token = await jwtService.signAsync({
        sub: testUser.id,
        email: testUser.email,
      });

      return request(app.getHttpServer())
        .get('/auth/me')
        .set('Cookie', `access_token=${token}`)
        .expect(200)
        .expect({
          user: testUser,
        });
    });

    it('should register a user and set an HTTP-only authentication cookie', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: 'test@example.com',
          password: 'securePassword123',
        })
        .expect(201);

      expect(response.body).toEqual({
        user: testUser,
      });

      const cookies = response.headers['set-cookie'];

      expect(cookies).toHaveLength(1);

      const cookie = cookies[0];

      expect(cookie).toContain('access_token=test-access-token');
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toContain('Path=/');
      expect(cookie).toContain('Max-Age=900');
    });

    it('should log in a user and set an authentication cookie', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: 'test@example.com',
          password: 'securePassword123',
        })
        .expect(200);

      expect(response.body).toEqual({
        user: testUser,
      });

      const cookies = response.headers['set-cookie'];

      expect(cookies).toHaveLength(1);
      expect(cookies[0]).toContain('access_token=test-access-token');
      expect(cookies[0]).toContain('HttpOnly');
      expect(cookies[0]).toContain('SameSite=Lax');
      expect(cookies[0]).toContain('Path=/');
      expect(cookies[0]).toContain('Max-Age=900');
    });

    it('should clear the authentication cookie on logout', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/logout')
        .expect(201);

      const cookies = response.headers['set-cookie'];

      expect(cookies).toHaveLength(1);
      expect(cookies[0]).toContain('access_token=');
      expect(cookies[0]).toContain('HttpOnly');
      expect(cookies[0]).toContain('SameSite=Lax');
      expect(cookies[0]).toContain('Path=/');
      expect(cookies[0]).toContain('Expires=Thu, 01 Jan 1970');
    });

    it('should reject registration with an invalid email', () => {
      return request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: 'not-an-email',
          password: 'securePassword123',
        })
        .expect(400);
    });

    it('should rejects registration with a password shorter than 12 characters', () => {
      return request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: 'test@example.com',
          password: 'short',
        })
        .expect(400);
    });

    it('should reject registration with unexpected fields', () => {
      return request(app.getHttpServer())
        .post('/auth/register')
        .send({
          email: 'test@example.com',
          password: 'securePassword123',
          role: 'admin',
        })
        .expect(400);
    });
  });
});
