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
});
