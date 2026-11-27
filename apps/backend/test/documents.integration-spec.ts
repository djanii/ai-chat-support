import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';

import { access, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DatabaseService } from '../src/database/database.service.js';
import { DocumentsService } from '../src/documents/documents.service.js';
import { DocumentProcessingService } from '../src/documents/document-processing.service.js';
import { TextChunkingService } from '../src/documents/text-chunking.service.js';
import { EmbeddingsService } from '../src/embeddings/embeddings.service.js';
import { DocumentProcessingLimiter } from '../src/documents/document-processing-limiter.service.js';
import { DocumentRetrievalService } from '../src/documents/document-retrieval.service.js';

describe('DocumentsService integration', () => {
  let databaseService: DatabaseService;

  let documentsService: DocumentsService;

  let documentRetrievalService: DocumentRetrievalService;

  const documentProcessingMock = {
    extractText: vi.fn(),
  };

  const embeddingsMock = {
    generateEmbeddings: vi.fn(),
  };

  beforeAll(() => {
    const databaseUrl = process.env.DATABASE_URL;

    if (!databaseUrl) {
      throw new Error('DATABASE_URL is not configured');
    }

    const parsedUrl = new URL(databaseUrl);

    if (parsedUrl.pathname !== '/ai_chat_support_test') {
      throw new Error('Integration tests must use the test database');
    }

    const configService = {
      getOrThrow: (key: string) => {
        const value = process.env[key];

        if (!value) {
          throw new Error(`${key} is not configured`);
        }

        return value;
      },
    } as ConfigService;

    databaseService = new DatabaseService(configService);

    const documentProcessingService = {
      extractText: documentProcessingMock.extractText,
    } as unknown as DocumentProcessingService;

    const embeddingsService = {
      generateEmbeddings: embeddingsMock.generateEmbeddings,
    } as unknown as EmbeddingsService;

    documentsService = new DocumentsService(
      databaseService,
      documentProcessingService,
      new TextChunkingService(),
      embeddingsService,
      new DocumentProcessingLimiter(),
    );

    documentRetrievalService = new DocumentRetrievalService(
      databaseService,
      embeddingsService,
    );
  });

  afterAll(async () => {
    await databaseService?.onModuleDestroy();
  });

  describe('findAllByUser', () => {
    it('should return the requested page with correct pagination metadata', async () => {
      const email = `pagination-${crypto.randomUUID()}@example.com`;
      const otherEmail = `pagination-other-${crypto.randomUUID()}@example.com`;

      try {
        // Create the primary user.
        const userResult = await databaseService.query(
          `
          INSERT INTO users (email, password_hash)
          VALUES ($1, $2)
          RETURNING id
          `,
          [email, 'test-password-hash'],
        );

        const userId = userResult.rows[0].id;

        // Create another user to test user isolation.
        const otherUserResult = await databaseService.query(
          `
          INSERT INTO users (email, password_hash)
          VALUES ($1, $2)
          RETURNING id
          `,
          [otherEmail, 'test-password-hash'],
        );

        const otherUserId = otherUserResult.rows[0].id;

        // Insert 25 documents belonging to the primary user.
        await databaseService.query(
          `
          INSERT INTO documents (
            user_id,
            filename,
            storage_key,
            mime_type,
            file_size,
            status,
            created_at
          )
          SELECT
            $1,
            'pagination-' || n || '.txt',
            'uploads/pagination-' || n || '.txt',
            'text/plain',
            100,
            'completed',
            NOW() - (n * INTERVAL '1 second')
          FROM generate_series(1, 25) AS n
          `,
          [userId],
        );

        // Insert one document belonging to the other user.
        await databaseService.query(
          `
          INSERT INTO documents (
            user_id,
            filename,
            storage_key,
            mime_type,
            file_size,
            status
          )
          VALUES ($1, $2, $3, $4, $5, $6)
          `,
          [
            otherUserId,
            'other-user.txt',
            'uploads/other-user.txt',
            'text/plain',
            100,
            'completed',
          ],
        );

        const result = await documentsService.findAllByUser(userId, 2, 10);

        expect(result.data).toHaveLength(10);

        expect(result.meta).toEqual({
          total: 25,
          page: 2,
          limit: 10,
          totalPages: 3,
        });

        expect(result.data[0].filename).toBe('pagination-11.txt');
        expect(result.data[9].filename).toBe('pagination-20.txt');

        expect(
          result.data.every((document) =>
            document.filename.startsWith('pagination-'),
          ),
        ).toBe(true);
      } finally {
        await databaseService.query('DELETE FROM users WHERE email = $1', [
          email,
        ]);

        await databaseService.query('DELETE FROM users WHERE email = $1', [
          otherEmail,
        ]);
      }
    });
  });

  it('should process a document and persist its chunks and embeddings', async () => {
    const email = `documents-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
            user_id,
            filename,
            storage_key,
            mime_type,
            file_size
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        `,
        [
          userId,
          'integration-test.txt',
          'uploads/integration-test.txt',
          'text/plain',
          100,
        ],
      );

      const documentId = documentResult.rows[0].id;

      documentProcessingMock.extractText.mockResolvedValue(
        'AI Chat Support uses PostgreSQL to store documents and their text chunks.',
      );

      embeddingsMock.generateEmbeddings.mockImplementation(
        async (texts: string[]) => texts.map(() => Array(1536).fill(0.1)),
      );

      const result = await documentsService.processDocument(documentId, userId);

      expect(result).toEqual({
        documentId,
        status: 'completed',
        chunksCreated: 1,
      });

      const documentStatus = await databaseService.query(
        `
        SELECT status, error_message, processed_at
        FROM documents
        WHERE id = $1
        `,
        [documentId],
      );

      expect(documentStatus.rows[0]).toMatchObject({
        status: 'completed',
        error_message: null,
      });

      expect(documentStatus.rows[0].processed_at).not.toBeNull();

      const chunksResult = await databaseService.query(
        `
        SELECT
            id,
            document_id,
            chunk_index,
            content,
            token_count,
            vector_dims(embedding) AS embedding_dimensions
        FROM document_chunks
        WHERE document_id = $1
        ORDER BY chunk_index
        `,
        [documentId],
      );

      expect(chunksResult.rowCount).toBe(1);

      expect(chunksResult.rows[0]).toMatchObject({
        document_id: documentId,
        chunk_index: 0,
        content:
          'AI Chat Support uses PostgreSQL to store documents and their text chunks.',
        embedding_dimensions: 1536,
      });

      expect(chunksResult.rows[0].token_count).toBeGreaterThan(0);
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should mark a document as failed when embedding generation fails', async () => {
    const email = `documents-failure-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
            user_id,
            filename,
            storage_key,
            mime_type,
            file_size
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING id
        `,
        [
          userId,
          'failure-test.txt',
          'uploads/failure-test.txt',
          'text/plain',
          100,
        ],
      );

      const documentId = documentResult.rows[0].id;

      documentProcessingMock.extractText.mockResolvedValue(
        'This document will fail during embedding generation.',
      );

      embeddingsMock.generateEmbeddings.mockRejectedValue(
        new Error('Simulated embedding failure'),
      );

      await expect(
        documentsService.processDocument(documentId, userId),
      ).rejects.toThrow('Document processing failed');

      const documentStatus = await databaseService.query(
        `
        SELECT status, error_message
        FROM documents
        WHERE id = $1
        `,
        [documentId],
      );

      expect(documentStatus.rows[0]).toEqual({
        status: 'failed',
        error_message: 'Simulated embedding failure',
      });
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should preserve existing chunks when chunk replacement fails', async () => {
    const email = `${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
            user_id,
            filename,
            storage_key,
            mime_type,
            file_size,
            status
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        `,
        [
          userId,
          'rollback-test.txt',
          'uploads/rollback-test.txt',
          'text/plain',
          100,
          'failed',
        ],
      );

      const documentId = documentResult.rows[0].id;

      await databaseService.query(
        `
        INSERT INTO document_chunks (
            document_id,
            chunk_index,
            content,
            token_count,
            embedding
        )
        VALUES ($1, $2, $3, $4, $5::vector)
        `,
        [
          documentId,
          0,
          'This is the original chunk.',
          5,
          `[${Array(1536).fill(0.1).join(',')}]`,
        ],
      );

      documentProcessingMock.extractText.mockResolvedValue(
        'This is the replacement document content.',
      );

      embeddingsMock.generateEmbeddings.mockResolvedValue([[0.1, 0.2]]);

      await expect(
        documentsService.processDocument(documentId, userId),
      ).rejects.toThrow('Document processing failed');

      const chunksResult = await databaseService.query(
        `
        SELECT chunk_index, content
        FROM document_chunks
        WHERE document_id = $1
        `,
        [documentId],
      );

      expect(chunksResult.rows).toHaveLength(1);
      expect(chunksResult.rows[0]).toEqual({
        chunk_index: 0,
        content: 'This is the original chunk.',
      });

      const documentStatus = await databaseService.query(
        `
        SELECT status
        FROM documents
        WHERE id = $1
        `,
        [documentId],
      );

      expect(documentStatus.rows[0].status).toBe('failed');
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should roll back chunk replacement when completing the document fails', async () => {
    const email = `completion-rollback-${crypto.randomUUID()}@example.com`;

    const triggerId = crypto.randomUUID().replaceAll('-', '');
    const triggerName = `reject_completion_${triggerId}`;
    const functionName = `reject_completion_fn_${triggerId}`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
          user_id,
          filename,
          storage_key,
          mime_type,
          file_size,
          status
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        `,
        [
          userId,
          'completion-rollback-test.txt',
          'uploads/completion-rollback-test.txt',
          'text/plain',
          100,
          'failed',
        ],
      );

      const documentId = documentResult.rows[0].id;

      await databaseService.query(
        `
        INSERT INTO document_chunks (
          document_id,
          chunk_index,
          content,
          token_count,
          embedding
        )
        VALUES ($1, $2, $3, $4, $5::vector)
        `,
        [
          documentId,
          0,
          'Original chunk that must survive rollback.',
          7,
          `[${Array(1536).fill(0.1).join(',')}]`,
        ],
      );

      await databaseService.query(
        `
        CREATE FUNCTION ${functionName}()
        RETURNS TRIGGER AS $$
        BEGIN
          IF NEW.id::text = TG_ARGV[0] AND NEW.status = 'completed' THEN
            RAISE EXCEPTION 'Simulated completion failure';
          END IF;

          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        `,
      );

      await databaseService.query(
        `
        CREATE TRIGGER ${triggerName}
        BEFORE UPDATE ON documents
        FOR EACH ROW
        EXECUTE FUNCTION ${functionName}('${documentId}');
        `,
      );

      documentProcessingMock.extractText.mockResolvedValueOnce(
        'Replacement document content that should not persist.',
      );

      embeddingsMock.generateEmbeddings.mockResolvedValueOnce([
        Array(1536).fill(0.2),
      ]);

      await expect(
        documentsService.processDocument(documentId, userId),
      ).rejects.toThrow('Document processing failed');

      const chunksResult = await databaseService.query(
        `
        SELECT chunk_index, content
        FROM document_chunks
        WHERE document_id = $1
        `,
        [documentId],
      );

      expect(chunksResult.rows).toHaveLength(1);

      expect(chunksResult.rows[0]).toEqual({
        chunk_index: 0,
        content: 'Original chunk that must survive rollback.',
      });

      const statusResult = await databaseService.query(
        `
        SELECT status, error_message
        FROM documents
        WHERE id = $1
        `,
        [documentId],
      );

      expect(statusResult.rows).toHaveLength(1);
      expect(statusResult.rows[0].status).toBe('failed');
      expect(statusResult.rows[0].error_message).toBe(
        'Simulated completion failure',
      );
    } finally {
      await databaseService
        .query(`DROP TRIGGER IF EXISTS ${triggerName} ON documents`)
        .catch(() => undefined);

      await databaseService
        .query(`DROP FUNCTION IF EXISTS ${functionName}()`)
        .catch(() => undefined);

      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it("should prevent a user from accessing another user's document", async () => {
    const ownerEmail = `${crypto.randomUUID()}@example.com`;
    const otherUserEmail = `${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [ownerEmail, 'test-password-hash'],
      );

      const ownerId = userResult.rows[0].id;

      const otherUserResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [otherUserEmail, 'test-password-hash-2'],
      );

      const otherUserId = otherUserResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
            user_id,
            filename,
            storage_key,
            mime_type,
            file_size,
            status
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        `,
        [
          ownerId,
          'ownership-test.txt',
          'uploads/ownership-test.txt',
          'text/plain',
          100,
          'pending',
        ],
      );

      const documentId = documentResult.rows[0].id;

      await expect(
        documentsService.findById(documentId, otherUserId),
      ).rejects.toThrow('Document not found');

      const document = await documentsService.findById(documentId, ownerId);

      expect(document.id).toBe(documentId);

      await expect(
        documentsService.processDocument(documentId, otherUserId),
      ).rejects.toThrow('Document not found');
    } finally {
      await databaseService.query(
        'DELETE FROM users WHERE email = $1 OR email = $2',
        [ownerEmail, otherUserEmail],
      );
    }
  });

  it('should only retrieve chunks belonging to the requesting user', async () => {
    const ownerEmail = `${crypto.randomUUID()}@example.com`;
    const otherUserEmail = `${crypto.randomUUID()}@example.com`;

    try {
      const ownerResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [ownerEmail, 'test-password-hash'],
      );

      const ownerId = ownerResult.rows[0].id;

      const otherUserResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [otherUserEmail, 'test-password-hash'],
      );

      const otherUserId = otherUserResult.rows[0].id;

      const ownerDocument = await databaseService.query(
        `
        INSERT INTO documents (
          user_id, 
          filename, 
          storage_key, 
          mime_type, 
          file_size, 
          status
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        `,
        [
          ownerId,
          'owner-document.txt',
          'uploads/owner-document.txt',
          'text/plain',
          100,
          'completed',
        ],
      );

      const otherDocument = await databaseService.query(
        `
        INSERT INTO documents (
          user_id, 
          filename, 
          storage_key, 
          mime_type, 
          file_size, 
          status
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        `,
        [
          otherUserId,
          'other-document.txt',
          'uploads/other-document.txt',
          'text/plain',
          100,
          'completed',
        ],
      );

      const ownerDocumentId = ownerDocument.rows[0].id;
      const otherDocumentId = otherDocument.rows[0].id;

      const embedding = `[${Array(1536).fill(0.1).join(',')}]`;

      await databaseService.query(
        `
        INSERT INTO document_chunks (
          document_id, 
          chunk_index, 
          content, 
          token_count, 
          embedding
        )
        VALUES
          ($1, 0, $2, $3, $5::vector),
          ($4, 0, $6, $7, $5::vector)
        `,
        [
          ownerDocumentId,
          'Private content belonging to owner.',
          6,
          otherDocumentId,
          embedding,
          'Private content belonging to another user.',
          7,
        ],
      );

      embeddingsMock.generateEmbeddings.mockResolvedValue([
        Array(1536).fill(0.1),
      ]);

      const results = await documentRetrievalService.searchDocuments(
        'Find my documents',
        ownerId,
      );

      expect(results).toHaveLength(1);

      expect(results[0]).toMatchObject({
        document_id: ownerDocumentId,
        filename: 'owner-document.txt',
        content: 'Private content belonging to owner.',
      });

      expect(
        results.some((chunk) => chunk.document_id === otherDocumentId),
      ).toBe(false);
    } finally {
      await databaseService.query(
        'DELETE FROM users WHERE email = $1 OR email = $2',
        [ownerEmail, otherUserEmail],
      );
    }
  });

  it('should exclude documents that have not completed processing', async () => {
    const email = `${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
          user_id, 
          filename, 
          storage_key, 
          mime_type, 
          file_size, 
          status
        )
        VALUES
          ($1, 'pending.txt', 'uploads/pending.txt', 'text/plain', 100, 'pending'),
          ($1, 'failed.txt', 'uploads/failed.txt', 'text/plain', 100, 'failed')
        RETURNING id, status
        `,
        [userId],
      );

      const embedding = `[${Array(1536).fill(0.1).join(',')}]`;

      for (const document of documentResult.rows) {
        await databaseService.query(
          `
          INSERT INTO document_chunks (
            document_id, 
            chunk_index, 
            content, 
            token_count, 
            embedding
          )
          VALUES ($1, 0, $2, 5, $3::vector)
          `,
          [document.id, `Content from ${document.status} document.`, embedding],
        );
      }

      embeddingsMock.generateEmbeddings.mockResolvedValue([
        Array(1536).fill(0.1),
      ]);

      const results = await documentRetrievalService.searchDocuments(
        'Find my documents',
        userId,
      );

      expect(results).toHaveLength(0);
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should create a document belonging to the supplied user', async () => {
    const email = `documents-create-${crypto.randomUUID()}@example.com`;

    const file = {
      originalname: 'create-test.txt',
      filename: `${crypto.randomUUID()}.txt`,
      path: 'uploads/create-test.txt',
      mimetype: 'text/plain',
      size: 100,
    } as Express.Multer.File;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const document = await documentsService.create(userId, file);

      expect(document).toMatchObject({
        user_id: userId,
        filename: 'create-test.txt',
        mime_type: 'text/plain',
        file_size: '100',
        status: 'pending',
      });

      const databaseResult = await databaseService.query(
        `
        SELECT user_id, filename, storage_key
        FROM documents
        WHERE id = $1
        `,
        [document.id],
      );

      expect(databaseResult.rows[0]).toEqual({
        user_id: userId,
        filename: 'create-test.txt',
        storage_key: `uploads/${file.filename}`,
      });
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should delete the uploaded file when document creation fails', async () => {
    const email = `documents-create-failure-${crypto.randomUUID()}@example.com`;
    const filePath = join(tmpdir(), `${crypto.randomUUID()}.txt`);

    const file = {
      originalname: `${'a'.repeat(256)}.txt`,
      filename: `${crypto.randomUUID()}.txt`,
      path: filePath,
      mimetype: 'text/plain',
      size: 100,
    } as Express.Multer.File;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      await writeFile(filePath, 'test content');

      await expect(documentsService.create(userId, file)).rejects.toThrow();

      await expect(access(filePath)).rejects.toThrow();
    } finally {
      await unlink(filePath).catch(() => undefined);

      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should reject processing a document that is already processing', async () => {
    const email = `documents-processing-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
          user_id,
          filename,
          storage_key,
          mime_type,
          file_size,
          status
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        `,
        [
          userId,
          'processing-test.txt',
          'uploads/processing-test.txt',
          'text/plain',
          100,
          'processing',
        ],
      );

      const documentId = documentResult.rows[0].id;

      documentProcessingMock.extractText.mockClear();

      await expect(
        documentsService.processDocument(documentId, userId),
      ).rejects.toThrow(
        `Document cannot be processed because its current status is 'processing'`,
      );

      expect(documentProcessingMock.extractText).not.toHaveBeenCalled();
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should recover a document stuck in processing for more than 15 minutes', async () => {
    const email = `documents-stale-processing-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
          user_id,
          filename,
          storage_key,
          mime_type,
          file_size,
          status
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        `,
        [
          userId,
          'stale-processing-test.txt',
          'uploads/stale-processing-test.txt',
          'text/plain',
          100,
          'processing',
        ],
      );

      const documentId = documentResult.rows[0].id;

      await databaseService.query(
        `
        UPDATE documents
        SET updated_at = NOW() - INTERVAL '16 minutes'
        WHERE id = $1
        `,
        [documentId],
      );

      documentProcessingMock.extractText.mockResolvedValueOnce(
        'Recovered document content.',
      );

      embeddingsMock.generateEmbeddings.mockResolvedValueOnce([
        Array(1536).fill(0.1),
      ]);

      const result = await documentsService.processDocument(documentId, userId);

      expect(result.status).toBe('completed');

      const updatedDocument = await databaseService.query(
        'SELECT status FROM documents WHERE id = $1',
        [documentId],
      );

      expect(updatedDocument.rows[0].status).toBe('completed');
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should reject processing a document that has been processing for less than 15 minutes', async () => {
    const email = `documents-recent-processing-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
          user_id, 
          filename, 
          storage_key, 
          mime_type,
          file_size, 
          status
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        `,
        [
          userId,
          'recent-processing-test.txt',
          'uploads/recent-processing-test.txt',
          'text/plain',
          100,
          'processing',
        ],
      );

      const documentId = documentResult.rows[0].id;

      await databaseService.query(
        `
        UPDATE documents
        SET updated_at = NOW() - INTERVAL '14 minutes'
        WHERE id = $1
        `,
        [documentId],
      );

      documentProcessingMock.extractText.mockClear();

      await expect(
        documentsService.processDocument(documentId, userId),
      ).rejects.toThrow(
        `Document cannot be processed because its current status is 'processing'`,
      );

      expect(documentProcessingMock.extractText).not.toHaveBeenCalled();
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should allow only one concurrent request to process a document', async () => {
    const email = `documents-concurrent-${crypto.randomUUID()}@example.com`;

    let signalExtractionStarted!: () => void;
    let releaseExtraction: (() => void) | undefined;
    let firstProcessing:
      | Promise<{
          documentId: string;
          status: string;
          chunksCreated: number;
        }>
      | undefined;

    const extractionStarted = new Promise<void>((resolve) => {
      signalExtractionStarted = resolve;
    });

    const extractionGate = new Promise<void>((resolve) => {
      releaseExtraction = resolve;
    });

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
          user_id,
          filename,
          storage_key,
          mime_type,
          file_size,
          status
        ) 
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id
        `,
        [
          userId,
          'concurrent-test.txt',
          'uploads/concurrent-test.txt',
          'text/plain',
          100,
          'pending',
        ],
      );

      const documentId = documentResult.rows[0].id;

      documentProcessingMock.extractText.mockClear();
      embeddingsMock.generateEmbeddings.mockClear();

      documentProcessingMock.extractText.mockImplementationOnce(async () => {
        signalExtractionStarted();

        await extractionGate;

        return 'Concurrent processing test content.';
      });

      // Start the first request and wait until it reaches extraction.
      firstProcessing = documentsService.processDocument(documentId, userId);

      await extractionStarted;

      // The second request must fail because the first has claimed the document.
      await expect(
        documentsService.processDocument(documentId, userId),
      ).rejects.toThrow(
        `Document cannot be processed because its current status is 'processing'`,
      );

      // Allow the first request to finish.
      releaseExtraction?.();

      const result = await firstProcessing;

      expect(result.status).toBe('completed');
      expect(documentProcessingMock.extractText).toHaveBeenCalledTimes(1);
    } finally {
      // Prevent the first request from remaining blocked if an assertion fails.
      releaseExtraction?.();

      if (firstProcessing) {
        await firstProcessing.catch(() => undefined);
      }

      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });

  it('should allow retrying a document that previously failed', async () => {
    const email = `documents-retry-${crypto.randomUUID()}@example.com`;

    try {
      const userResult = await databaseService.query(
        `
        INSERT INTO users (email, password_hash)
        VALUES ($1, $2)
        RETURNING id
        `,
        [email, 'test-password-hash'],
      );

      const userId = userResult.rows[0].id;

      const documentResult = await databaseService.query(
        `
        INSERT INTO documents (
          user_id,
          filename,
          storage_key,
          mime_type,
          file_size,
          status,
          error_message
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id
        `,
        [
          userId,
          'retry-test.txt',
          'uploads/retry-test.txt',
          'text/plain',
          100,
          'failed',
          'Previous processing failure',
        ],
      );

      const documentId = documentResult.rows[0].id;

      documentProcessingMock.extractText.mockClear();
      embeddingsMock.generateEmbeddings.mockClear();

      const result = await documentsService.processDocument(documentId, userId);

      expect(result.status).toBe('completed');

      expect(documentProcessingMock.extractText).toHaveBeenCalledTimes(1);

      const statusResult = await databaseService.query(
        `
        SELECT status, error_message
        FROM documents
        WHERE id = $1
        `,
        [documentId],
      );

      expect(statusResult.rows[0]).toEqual({
        status: 'completed',
        error_message: null,
      });
    } finally {
      await databaseService.query('DELETE FROM users WHERE email = $1', [
        email,
      ]);
    }
  });
});
