import { Test, TestingModule } from '@nestjs/testing';
import { vi } from 'vitest';
import { JwtService } from '@nestjs/jwt';
import { mkdir, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';

import { DatabaseService } from '../src/database/database.service.js';
import { AuthService } from '../src/auth/auth.service.js';
import { DocumentsService } from '../src/documents/documents.service.js';

import { originValidationMiddleware } from '../src/common/middleware/origin-validation.middleware.js';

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

const documentsServiceMock = {
  create: vi.fn().mockResolvedValue({
    id: 'document-123',
    filename: 'fake.pdf',
  }),
  findAllByUser: vi.fn(),
  findById: vi.fn(),
  processDocument: vi.fn(),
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
      .overrideProvider(DocumentsService)
      .useValue(documentsServiceMock)
      .compile();

    app = moduleFixture.createNestApplication();

    app.use(originValidationMiddleware.bind(null, 'http://localhost:3000'));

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
        .set('Origin', 'http://localhost:3000')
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
        .set('Origin', 'http://localhost:3000')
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
        .set('Origin', 'http://localhost:3000')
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
        .set('Origin', 'http://localhost:3000')
        .send({
          email: 'not-an-email',
          password: 'securePassword123',
        })
        .expect(400);
    });

    it('should rejects registration with a password shorter than 12 characters', () => {
      return request(app.getHttpServer())
        .post('/auth/register')
        .set('Origin', 'http://localhost:3000')
        .send({
          email: 'test@example.com',
          password: 'short',
        })
        .expect(400);
    });

    it('should reject registration with unexpected fields', () => {
      return request(app.getHttpServer())
        .post('/auth/register')
        .set('Origin', 'http://localhost:3000')
        .send({
          email: 'test@example.com',
          password: 'securePassword123',
          role: 'admin',
        })
        .expect(400);
    });

    it('should rate-limit login requests after five attempts', async () => {
      authServiceMock.login.mockClear();

      const loginPayload = {
        email: testUser.email,
        password: 'TestPassword123',
      };

      for (let i = 0; i < 5; i++) {
        const response = await request(app.getHttpServer())
          .post('/auth/login')
          .set('Origin', 'http://localhost:3000')
          .send(loginPayload);

        expect(response.status).toBe(200);
      }

      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .set('Origin', 'http://localhost:3000')
        .send(loginPayload);

      expect(response.status).toBe(429);
      expect(authServiceMock.login).toHaveBeenCalledTimes(5);
    });

    it('should rate-limit registration requests after three attempts', async () => {
      authServiceMock.register.mockClear();

      const registerPayload = {
        email: testUser.email,
        password: 'TestPassword123',
      };

      for (let i = 0; i < 3; i++) {
        const response = await request(app.getHttpServer())
          .post('/auth/register')
          .set('Origin', 'http://localhost:3000')
          .send(registerPayload);

        expect(response.status).toBe(201);
      }

      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .set('Origin', 'http://localhost:3000')
        .send(registerPayload);

      expect(response.status).toBe(429);
      expect(authServiceMock.register).toHaveBeenCalledTimes(3);
    });

    it('should reject login requests without an Origin header', async () => {
      authServiceMock.login.mockClear();

      await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: 'test@example.com',
          password: 'password123',
        })
        .expect(403)
        .expect({
          message: 'Forbidden origin',
        });

      expect(authServiceMock.login).not.toHaveBeenCalled();
    });

    it('should reject login requests from an untrusted origin', async () => {
      authServiceMock.login.mockClear();

      await request(app.getHttpServer())
        .post('/auth/login')
        .set('Origin', 'http://malicious-site.com')
        .send({
          email: 'test@example.com',
          password: 'password123',
        })
        .expect(403)
        .expect({
          message: 'Forbidden origin',
        });

      expect(authServiceMock.login).not.toHaveBeenCalled();
    });
  });

  describe('Document uploads', () => {
    it('should reject an invalid PDF, delete the uploaded file, and not save metadata', async () => {
      const uploadDirectory = join(process.cwd(), 'uploads');

      await mkdir(uploadDirectory, { recursive: true });

      const filesBefore = await readdir(uploadDirectory);

      const jwtService = app.get(JwtService, { strict: false });

      const token = await jwtService.signAsync({
        sub: testUser.id,
        email: testUser.email,
      });

      documentsServiceMock.create.mockClear();

      await request(app.getHttpServer())
        .post('/documents')
        .set('Origin', 'http://localhost:3000')
        .set('Cookie', `access_token=${token}`)
        .attach('file', Buffer.from('This is not a PDF'), {
          filename: 'fake.pdf',
          contentType: 'application/pdf',
        })
        .expect(400);

      const filesAfter = await readdir(uploadDirectory);

      const newFiles = filesAfter.filter(
        (filename) => !filesBefore.includes(filename),
      );

      expect(newFiles).toHaveLength(0);
      expect(documentsServiceMock.create).not.toHaveBeenCalled();
    });

    it('should reject a TXT file with invalid UTF-8 and delete the uploaded file', async () => {
      const uploadDirectory = join(process.cwd(), 'uploads');

      await mkdir(uploadDirectory, { recursive: true });

      const filesBefore = await readdir(uploadDirectory);

      const jwtService = app.get(JwtService, { strict: false });

      const token = await jwtService.signAsync({
        sub: testUser.id,
        email: testUser.email,
      });

      documentsServiceMock.create.mockClear();

      await request(app.getHttpServer())
        .post('/documents')
        .set('Origin', 'http://localhost:3000')
        .set('Cookie', `access_token=${token}`)
        .attach('file', Buffer.from([0xc3, 0x28]), {
          filename: 'invalid.txt',
          contentType: 'text/plain',
        })
        .expect(400);

      const filesAfter = await readdir(uploadDirectory);

      const newFiles = filesAfter.filter(
        (filename) => !filesBefore.includes(filename),
      );

      expect(newFiles).toHaveLength(0);
      expect(documentsServiceMock.create).not.toHaveBeenCalled();
    });

    it('should accept a valid TXT upload', async () => {
      const uploadDirectory = join(process.cwd(), 'uploads');

      await mkdir(uploadDirectory, { recursive: true });

      const filesBefore = await readdir(uploadDirectory);

      const jwtService = app.get(JwtService, { strict: false });

      const token = await jwtService.signAsync({
        sub: testUser.id,
        email: testUser.email,
      });

      try {
        const response = await request(app.getHttpServer())
          .post('/documents')
          .set('Origin', 'http://localhost:3000')
          .set('Cookie', `access_token=${token}`)
          .attach('file', Buffer.from('This is a valid UTF-8 document.'), {
            filename: 'valid.txt',
            contentType: 'text/plain',
          });

        console.log('Upload response:', response.status, response.body);

        expect(response.status).toBe(201);

        expect(documentsServiceMock.create).toHaveBeenCalledWith(
          testUser.id,
          expect.objectContaining({
            originalname: 'valid.txt',
            mimetype: 'text/plain',
          }),
        );

        const filesAfter = await readdir(uploadDirectory);

        const newFiles = filesAfter.filter(
          (filename) => !filesBefore.includes(filename),
        );

        expect(newFiles).toHaveLength(1);
      } finally {
        // Remove the uploaded test file
        const filesAfter = await readdir(uploadDirectory);

        const newFiles = filesAfter.filter(
          (filename) => !filesBefore.includes(filename),
        );

        await Promise.all(
          newFiles.map((filename) => unlink(join(uploadDirectory, filename))),
        );
      }
    });
  });
});
