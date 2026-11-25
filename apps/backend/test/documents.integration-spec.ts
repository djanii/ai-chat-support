import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';

import { DatabaseService } from '../src/database/database.service.js';
import { DocumentsService } from '../src/documents/documents.service.js';
import { DocumentProcessingService } from '../src/documents/document-processing.service.js';
import { TextChunkingService } from '../src/documents/text-chunking.service.js';
import { EmbeddingsService } from '../src/embeddings/embeddings.service.js';
import { DocumentProcessingLimiter } from '../src/documents/document-processing-limiter.service.js';

describe('DocumentsService integration', () => {
  let databaseService: DatabaseService;

  let documentsService: DocumentsService;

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
});
