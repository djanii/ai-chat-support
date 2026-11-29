import { Test, TestingModule } from '@nestjs/testing';
import { vi } from 'vitest';

import { JwtService } from '@nestjs/jwt';
import { mkdir, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  INestApplication,
  ValidationPipe,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';

import { DatabaseService } from '../src/database/database.service.js';
import { AuthService } from '../src/auth/auth.service.js';
import { DocumentsService } from '../src/documents/documents.service.js';
import { DocumentProcessingService } from '../src/documents/document-processing.service.js';

import { originValidationMiddleware } from '../src/common/middleware/origin-validation.middleware.js';
import { DocumentRetrievalService } from '../src/documents/document-retrieval.service.js';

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
  deleteDocument: vi.fn(),
};

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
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

    it('should reject document searches without authentication', () => {
      return request(app.getHttpServer())
        .post('/documents/search')
        .set('Origin', 'http://localhost:3000')
        .send({
          question: 'What does the document say?',
        })
        .expect(401);
    });
  });

  describe('Document uploads', () => {
    describe('Document access', () => {
      it('should return only documents belonging to the authenticated user', async () => {
        const jwtService = app.get(JwtService, { strict: false });

        const token = await jwtService.signAsync({
          sub: testUser.id,
          email: testUser.email,
        });

        documentsServiceMock.findAllByUser.mockResolvedValue({
          data: [
            {
              id: 'document-123',
              filename: 'test.txt',
            },
          ],
          meta: {
            total: 1,
            page: 1,
            limit: 10,
            totalPages: 1,
          },
        });

        const response = await request(app.getHttpServer())
          .get('/documents')
          .set('Cookie', `access_token=${token}`)
          .expect(200);

        expect(response.body).toEqual({
          data: [
            {
              id: 'document-123',
              filename: 'test.txt',
            },
          ],
          meta: {
            total: 1,
            page: 1,
            limit: 10,
            totalPages: 1,
          },
        });

        expect(documentsServiceMock.findAllByUser).toHaveBeenCalledWith(
          testUser.id,
          1,
          10,
        );
      });

      it('should retrieve a document using the authenticated user ID', async () => {
        const jwtService = app.get(JwtService, { strict: false });

        const token = await jwtService.signAsync({
          sub: testUser.id,
          email: testUser.email,
        });

        documentsServiceMock.findById.mockResolvedValue({
          id: '123e4567-e89b-42d3-a456-426614174000',
          filename: 'test.txt',
          storage_key: 'uploads/test.txt',
          mime_type: 'text/plain',
          status: 'completed',
        });

        vi.spyOn(
          app.get(DocumentProcessingService),
          'extractText',
        ).mockResolvedValue('This is the extracted document text.');

        const response = await request(app.getHttpServer())
          .get('/documents/123e4567-e89b-42d3-a456-426614174000/extract')
          .set('Cookie', `access_token=${token}`)
          .expect(200);

        expect(response.body).toEqual({
          documentId: '123e4567-e89b-42d3-a456-426614174000',
          filename: 'test.txt',
          text: 'This is the extracted document text.',
        });

        expect(documentsServiceMock.findById).toHaveBeenCalledWith(
          '123e4567-e89b-42d3-a456-426614174000',
          testUser.id,
        );

        expect(
          app.get(DocumentProcessingService).extractText,
        ).toHaveBeenCalledWith('uploads/test.txt', 'text/plain');
      });

      it('should not extract a document that belongs to another user', async () => {
        const jwtService = app.get(JwtService, { strict: false });

        const token = await jwtService.signAsync({
          sub: testUser.id,
          email: testUser.email,
        });

        const extractTextSpy = vi.spyOn(
          app.get(DocumentProcessingService),
          'extractText',
        );

        documentsServiceMock.findById.mockRejectedValue(
          new NotFoundException('Document not found'),
        );

        await request(app.getHttpServer())
          .get('/documents/123e4567-e89b-42d3-a456-426614174000/extract')
          .set('Cookie', `access_token=${token}`)
          .expect(404);

        expect(documentsServiceMock.findById).toHaveBeenCalledWith(
          '123e4567-e89b-42d3-a456-426614174000',
          testUser.id,
        );

        expect(extractTextSpy).not.toHaveBeenCalled();
      });

      it('should process a document using the authenticated user ID', async () => {
        const jwtService = app.get(JwtService, { strict: false });

        const token = await jwtService.signAsync({
          sub: testUser.id,
          email: testUser.email,
        });

        const documentId = '123e4567-e89b-42d3-a456-426614174000';

        documentsServiceMock.processDocument.mockResolvedValue({
          documentId,
          status: 'completed',
          chunksCreated: 3,
        });

        const response = await request(app.getHttpServer())
          .post(`/documents/${documentId}/process`)
          .set('Cookie', `access_token=${token}`)
          .set('Origin', 'http://localhost:3000')
          .expect(201);

        expect(response.body).toEqual({
          documentId,
          status: 'completed',
          chunksCreated: 3,
        });

        expect(documentsServiceMock.processDocument).toHaveBeenCalledWith(
          documentId,
          testUser.id,
        );
      });

      it('should search documents using the authenticated user ID', async () => {
        const jwtService = app.get(JwtService, { strict: false });

        const token = await jwtService.signAsync({
          sub: testUser.id,
          email: testUser.email,
        });

        const searchDocumentsService = app.get(DocumentRetrievalService);

        const searchSpy = vi
          .spyOn(searchDocumentsService, 'searchDocuments')
          .mockResolvedValue([]);

        await request(app.getHttpServer())
          .post('/documents/search')
          .set('Cookie', `access_token=${token}`)
          .set('Origin', 'http://localhost:3000')
          .send({
            question: 'What does the document say?',
            limit: 5,
          })
          .expect(201);

        expect(searchSpy).toHaveBeenCalledWith(
          'What does the document say?',
          testUser.id,
          5,
        );
      });

      it.each([
        'page=0',
        'page=-1',
        'page=abc',
        'limit=0',
        'limit=101',
        'limit=abc',
      ])('should reject invalid pagination query: %s', async (query) => {
        const token = app.get(JwtService).sign({
          sub: testUser.id,
          email: testUser.email,
        });

        await request(app.getHttpServer())
          .get(`/documents?${query}`)
          .set('Cookie', `access_token=${token}`)
          .expect(400);
      });

      it('should delete a document using the authenticated user ID', async () => {
        const jwtService = app.get(JwtService, { strict: false });

        const token = await jwtService.signAsync({
          sub: testUser.id,
          email: testUser.email,
        });

        const documentId = '123e4567-e89b-42d3-a456-426614174000';

        documentsServiceMock.deleteDocument.mockResolvedValue(undefined);

        await request(app.getHttpServer())
          .delete(`/documents/${documentId}`)
          .set('Cookie', `access_token=${token}`)
          .set('Origin', 'http://localhost:3000')
          .expect(204);

        expect(documentsServiceMock.deleteDocument).toHaveBeenCalledWith(
          documentId,
          testUser.id,
        );
      });

      it('should return 404 when deleting a document that does not exist', async () => {
        const jwtService = app.get(JwtService, { strict: false });

        const token = await jwtService.signAsync({
          sub: testUser.id,
          email: testUser.email,
        });

        const documentId = '123e4567-e89b-42d3-a456-426614174000';

        documentsServiceMock.deleteDocument.mockRejectedValue(
          new NotFoundException('Document not found'),
        );

        await request(app.getHttpServer())
          .delete(`/documents/${documentId}`)
          .set('Cookie', `access_token=${token}`)
          .set('Origin', 'http://localhost:3000')
          .expect(404);
      });

      it('should return 409 when deleting a document that is processing', async () => {
        const jwtService = app.get(JwtService, { strict: false });

        const token = await jwtService.signAsync({
          sub: testUser.id,
          email: testUser.email,
        });

        const documentId = '123e4567-e89b-42d3-a456-426614174000';

        documentsServiceMock.deleteDocument.mockRejectedValue(
          new ConflictException(
            'Cannot delete a document while it is processing',
          ),
        );

        await request(app.getHttpServer())
          .delete(`/documents/${documentId}`)
          .set('Cookie', `access_token=${token}`)
          .set('Origin', 'http://localhost:3000')
          .expect(409);
      });

      it('should reject an invalid document ID when deleting a document', async () => {
        documentsServiceMock.deleteDocument.mockClear();

        const jwtService = app.get(JwtService, { strict: false });

        const token = await jwtService.signAsync({
          sub: testUser.id,
          email: testUser.email,
        });

        await request(app.getHttpServer())
          .delete('/documents/not-a-valid-uuid')
          .set('Cookie', `access_token=${token}`)
          .set('Origin', 'http://localhost:3000')
          .expect(400);

        expect(documentsServiceMock.deleteDocument).not.toHaveBeenCalled();
      });

      it('should reject document deletion without authentication', async () => {
        documentsServiceMock.deleteDocument.mockClear();

        await request(app.getHttpServer())
          .delete('/documents/123e4567-e89b-42d3-a456-426614174000')
          .set('Origin', 'http://localhost:3000')
          .expect(401);

        expect(documentsServiceMock.deleteDocument).not.toHaveBeenCalled();
      });
    });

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

    it('should ignore a client-supplied userId when uploading a document', async () => {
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
        .field('userId', 'another-user-id')
        .attach('file', Buffer.from('Valid document content.'), {
          filename: 'ownership-test.txt',
          contentType: 'text/plain',
        })
        .expect(201);

      expect(documentsServiceMock.create).toHaveBeenCalledWith(
        testUser.id,
        expect.objectContaining({
          originalname: 'ownership-test.txt',
        }),
      );
    });
  });
});
