vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();

  return {
    ...actual,
    unlink: vi.fn(actual.unlink),
  };
});

import { beforeEach, describe, it, expect, vi } from 'vitest';

import {
  ConflictException,
  NotFoundException,
  BadGatewayException,
  ServiceUnavailableException,
} from '@nestjs/common';

import OpenAI from 'openai';

import { mkdir, writeFile, access, unlink, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

import { DocumentsService } from './documents.service.js';
import { DatabaseService } from '../database/database.service.js';
import { DocumentProcessingService } from './document-processing.service.js';
import { TextChunkingService } from './text-chunking.service.js';
import { EmbeddingsService } from '../embeddings/embeddings.service.js';
import { DocumentProcessingLimiter } from './document-processing-limiter.service.js';

describe('DocumentsService', () => {
  let service: DocumentsService;
  const userId = 'e472b095-f41b-449c-86c9-74583eeb4e37';

  const uploadsDirectory = resolve(process.cwd(), 'uploads');

  async function createTestFile() {
    await mkdir(uploadsDirectory, { recursive: true });

    const filename = `${randomUUID()}.txt`;
    const filePath = resolve(uploadsDirectory, filename);

    await writeFile(filePath, 'Test document content');

    return {
      filename,
      filePath,
      storageKey: `uploads/${filename}`,
    };
  }

  let databaseService: {
    query: ReturnType<typeof vi.fn>;
    withTransaction: ReturnType<typeof vi.fn>;
  };

  let documentProcessingService: {
    extractText: ReturnType<typeof vi.fn>;
  };

  let textChunkingService: {
    chunkText: ReturnType<typeof vi.fn>;
  };

  let embeddingsService: {
    generateEmbeddings: ReturnType<typeof vi.fn>;
  };

  let documentProcessingLimiter: Pick<
    DocumentProcessingLimiter,
    'acquire' | 'release'
  >;

  beforeEach(() => {
    databaseService = {
      query: vi.fn(),
      withTransaction: vi.fn(),
    };

    documentProcessingService = {
      extractText: vi.fn(),
    };

    textChunkingService = {
      chunkText: vi.fn(),
    };

    embeddingsService = {
      generateEmbeddings: vi.fn(),
    };

    documentProcessingLimiter = {
      acquire: vi.fn().mockResolvedValue(undefined),
      release: vi.fn(),
    };

    service = new DocumentsService(
      databaseService as unknown as DatabaseService,
      documentProcessingService as unknown as DocumentProcessingService,
      textChunkingService as unknown as TextChunkingService,
      embeddingsService as unknown as EmbeddingsService,
      documentProcessingLimiter as DocumentProcessingLimiter,
    );
  });

  it('should process a document successfully', async () => {
    const document = {
      id: 'document-123',
      storage_key: 'uploads/sample.pdf',
      mime_type: 'application/pdf',
    };

    const chunks = [
      {
        chunkIndex: 0,
        content: 'First chunk',
        tokenCount: 100,
      },
      {
        chunkIndex: 1,
        content: 'Second chunk',
        tokenCount: 120,
      },
    ];

    databaseService.query
      .mockResolvedValueOnce({ rows: [document], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    documentProcessingService.extractText.mockResolvedValue(
      'Extracted document text',
    );

    textChunkingService.chunkText.mockReturnValue(chunks);

    const embeddings = [
      [0.12, 0.45, 0.78],
      [0.23, 0.56, 0.89],
    ];

    embeddingsService.generateEmbeddings.mockResolvedValue(embeddings);

    databaseService.withTransaction.mockImplementation(async (callback) => {
      const transactionQuery = vi.fn().mockResolvedValue({
        rows: [],
        rowCount: 1,
      });

      await callback({ query: transactionQuery });

      expect(transactionQuery).toHaveBeenCalledTimes(4);

      expect(transactionQuery).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('$5::vector'),
        [document.id, 0, 'First chunk', 100, '[0.12,0.45,0.78]'],
      );

      expect(transactionQuery).toHaveBeenNthCalledWith(
        3,
        expect.stringContaining('$5::vector'),
        [document.id, 1, 'Second chunk', 120, '[0.23,0.56,0.89]'],
      );

      expect(transactionQuery).toHaveBeenNthCalledWith(
        4,
        expect.stringContaining("SET status = 'completed'"),
        [document.id, userId],
      );
    });

    const result = await service.processDocument(document.id, userId);

    expect(documentProcessingService.extractText).toHaveBeenCalledWith(
      document.storage_key,
      document.mime_type,
    );

    expect(textChunkingService.chunkText).toHaveBeenCalledWith(
      'Extracted document text',
    );

    expect(embeddingsService.generateEmbeddings).toHaveBeenCalledWith([
      'First chunk',
      'Second chunk',
    ]);

    expect(databaseService.withTransaction).toHaveBeenCalledOnce();

    expect(result).toEqual({
      documentId: document.id,
      status: 'completed',
      chunksCreated: 2,
    });

    expect(
      embeddingsService.generateEmbeddings.mock.invocationCallOrder[0],
    ).toBeLessThan(databaseService.withTransaction.mock.invocationCallOrder[0]);
  });

  it('should throw NotFoundException when document does not exist', async () => {
    databaseService.query
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });

    await expect(
      service.processDocument('nonexistent-document', userId),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(documentProcessingService.extractText).not.toHaveBeenCalled();
    expect(embeddingsService.generateEmbeddings).not.toHaveBeenCalled();
    expect(databaseService.withTransaction).not.toHaveBeenCalled();
  });

  it.each(['processing', 'completed'])(
    'should reject processing when document status is %s',
    async (status) => {
      const document = {
        id: 'document-123',
        filename: 'sample.pdf',
        storage_key: 'uploads/sample.pdf',
        mime_type: 'application/pdf',
        status,
      };

      databaseService.query
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [document], rowCount: 1 });

      await expect(
        service.processDocument(document.id, userId),
      ).rejects.toThrow(`current status is '${status}'`);

      expect(documentProcessingService.extractText).not.toHaveBeenCalled();
      expect(embeddingsService.generateEmbeddings).not.toHaveBeenCalled();
      expect(databaseService.withTransaction).not.toHaveBeenCalled();

      expect(databaseService.query).toHaveBeenCalledTimes(2);
    },
  );

  it('should mark document as failed when text extraction fails', async () => {
    const document = {
      id: 'document-123',
      storage_key: 'uploads/sample.pdf',
      mime_type: 'application/pdf',
    };

    databaseService.query
      .mockResolvedValueOnce({ rows: [document], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    documentProcessingService.extractText.mockRejectedValue(
      new Error('PDF extraction failed'),
    );

    await expect(service.processDocument(document.id, userId)).rejects.toThrow(
      'Document processing failed',
    );

    expect(embeddingsService.generateEmbeddings).not.toHaveBeenCalled();
    expect(databaseService.withTransaction).not.toHaveBeenCalled();

    expect(databaseService.query).toHaveBeenCalledTimes(2);

    expect(databaseService.query).toHaveBeenLastCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      [document.id, 'PDF extraction failed', userId],
    );
  });

  it('should mark document as failed when chunk insertion fails', async () => {
    const document = {
      id: 'document-123',
      storage_key: 'uploads/sample.pdf',
      mime_type: 'application/pdf',
    };

    const chunks = [
      {
        chunkIndex: 0,
        content: 'First chunk',
        tokenCount: 100,
      },
      {
        chunkIndex: 1,
        content: 'Second chunk',
        tokenCount: 120,
      },
    ];

    databaseService.query
      .mockResolvedValueOnce({ rows: [document], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    textChunkingService.chunkText.mockReturnValue(chunks);

    embeddingsService.generateEmbeddings.mockResolvedValue([
      [0.12, 0.45, 0.78],
      [0.23, 0.56, 0.89],
    ]);

    databaseService.withTransaction.mockImplementation(async (callback) => {
      const transactionQuery = vi
        .fn()
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 })
        .mockRejectedValueOnce(new Error('Database insertion failed'));

      return callback({ query: transactionQuery });
    });

    await expect(service.processDocument(document.id, userId)).rejects.toThrow(
      'Document processing failed',
    );

    expect(databaseService.withTransaction).toHaveBeenCalledOnce();

    expect(databaseService.query).toHaveBeenLastCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      [document.id, 'Database insertion failed', userId],
    );
  });

  it('should replace existing chunks when retrying a failed document', async () => {
    const document = {
      id: 'document-123',
      storage_key: 'uploads/sample.pdf',
      mime_type: 'application/pdf',
    };

    const chunks = [
      {
        chunkIndex: 0,
        content: 'New chunk 1',
        tokenCount: 100,
      },
      {
        chunkIndex: 1,
        content: 'New chunk 2',
        tokenCount: 120,
      },
    ];

    databaseService.query
      .mockResolvedValueOnce({ rows: [document], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    documentProcessingService.extractText.mockResolvedValue(
      'Updated document text',
    );

    textChunkingService.chunkText.mockReturnValue(chunks);

    embeddingsService.generateEmbeddings.mockResolvedValue([
      [0.12, 0.45, 0.78],
      [0.23, 0.56, 0.89],
    ]);

    databaseService.withTransaction.mockImplementation(async (callback) => {
      const transactionQuery = vi.fn().mockResolvedValue({
        rows: [],
        rowCount: 1,
      });

      await callback({ query: transactionQuery });

      expect(transactionQuery).toHaveBeenCalledTimes(4);

      expect(transactionQuery).toHaveBeenNthCalledWith(
        1,
        'DELETE FROM document_chunks WHERE document_id = $1',
        [document.id],
      );

      expect(transactionQuery).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('$5::vector'),
        [document.id, 0, 'New chunk 1', 100, '[0.12,0.45,0.78]'],
      );

      expect(transactionQuery).toHaveBeenNthCalledWith(
        3,
        expect.stringContaining('$5::vector'),
        [document.id, 1, 'New chunk 2', 120, '[0.23,0.56,0.89]'],
      );

      expect(transactionQuery).toHaveBeenNthCalledWith(
        4,
        expect.stringContaining("SET status = 'completed'"),
        [document.id, userId],
      );
    });

    const result = await service.processDocument(document.id, userId);

    expect(result.chunksCreated).toBe(2);

    expect(databaseService.query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("status IN ('pending', 'failed')"),
      [document.id, userId],
    );
  });

  it('should mark document as failed when embedding generation fails', async () => {
    const document = {
      id: 'document-123',
      storage_key: 'uploads/sample.pdf',
      mime_type: 'application/pdf',
    };

    databaseService.query
      .mockResolvedValueOnce({ rows: [document], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    documentProcessingService.extractText.mockResolvedValue(
      'Extracted document text',
    );

    textChunkingService.chunkText.mockReturnValue([
      {
        chunkIndex: 0,
        content: 'First chunk',
        tokenCount: 100,
      },
    ]);

    embeddingsService.generateEmbeddings.mockRejectedValue(
      new Error('OpenAI API request failed'),
    );

    await expect(service.processDocument(document.id, userId)).rejects.toThrow(
      'Document processing failed',
    );

    expect(databaseService.withTransaction).not.toHaveBeenCalled();

    expect(databaseService.query).toHaveBeenLastCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      [document.id, 'OpenAI API request failed', userId],
    );
  });

  it('should preserve the original error if recording the processing failure also fails', async () => {
    const document = {
      id: 'document-123',
      storage_key: 'uploads/sample.pdf',
      mime_type: 'application/pdf',
    };

    const embeddingError = new ServiceUnavailableException(
      'Original embedding failure',
    );

    databaseService.query
      .mockResolvedValueOnce({ rows: [document], rowCount: 1 })
      .mockRejectedValueOnce(new Error('Database unavailable'));

    documentProcessingService.extractText.mockResolvedValue(
      'Extracted document text',
    );

    textChunkingService.chunkText.mockReturnValue([
      {
        chunkIndex: 0,
        content: 'First chunk',
        tokenCount: 100,
      },
    ]);

    embeddingsService.generateEmbeddings.mockRejectedValue(embeddingError);

    await expect(service.processDocument(document.id, userId)).rejects.toBe(
      embeddingError,
    );

    expect(databaseService.query).toHaveBeenCalledTimes(2);

    expect(databaseService.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("SET status = 'failed'"),
      [document.id, embeddingError.message, userId],
    );

    expect(databaseService.withTransaction).not.toHaveBeenCalled();
  });

  it('should return 503 when OpenAI credits are exhausted', async () => {
    const document = {
      id: 'document-123',
      storage_key: 'uploads/sample.pdf',
      mime_type: 'application/pdf',
    };

    databaseService.query
      .mockResolvedValueOnce({ rows: [document], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    documentProcessingService.extractText.mockResolvedValue(
      'Extracted document text',
    );

    textChunkingService.chunkText.mockReturnValue([
      {
        chunkIndex: 0,
        content: 'First chunk',
        tokenCount: 100,
      },
    ]);

    const openAIError = new OpenAI.APIError(
      429,
      {
        message: 'You have no credits remaining',
        type: 'insufficient_quota',
        code: 'insufficient_quota',
      },
      'You have no credits remaining',
      new Headers(),
    );

    embeddingsService.generateEmbeddings.mockRejectedValue(openAIError);

    await expect(
      service.processDocument(document.id, userId),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(databaseService.query).toHaveBeenLastCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      [
        document.id,
        expect.stringContaining('You have no credits remaining'),
        userId,
      ],
    );

    expect(databaseService.withTransaction).not.toHaveBeenCalled();
  });

  it('should return 503 when OpenAI cannot be reached', async () => {
    const document = {
      id: 'document-123',
      storage_key: 'uploads/sample.pdf',
      mime_type: 'application/pdf',
    };

    databaseService.query
      .mockResolvedValueOnce({ rows: [document], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    documentProcessingService.extractText.mockResolvedValue(
      'Extracted document text',
    );

    textChunkingService.chunkText.mockReturnValue([
      {
        chunkIndex: 0,
        content: 'First chunk',
        tokenCount: 100,
      },
    ]);

    embeddingsService.generateEmbeddings.mockRejectedValue(
      new OpenAI.APIConnectionError({
        message: 'Connection failed',
      }),
    );

    await expect(
      service.processDocument(document.id, userId),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(databaseService.withTransaction).not.toHaveBeenCalled();
  });

  it('should return 502 when OpenAI rejects the request', async () => {
    const document = {
      id: 'document-123',
      storage_key: 'uploads/sample.pdf',
      mime_type: 'application/pdf',
    };

    databaseService.query
      .mockResolvedValueOnce({ rows: [document], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    documentProcessingService.extractText.mockResolvedValue(
      'Extracted document text',
    );

    textChunkingService.chunkText.mockReturnValue([
      {
        chunkIndex: 0,
        content: 'First chunk',
        tokenCount: 100,
      },
    ]);

    embeddingsService.generateEmbeddings.mockRejectedValue(
      new OpenAI.APIError(
        400,
        {
          message: 'Invalid embedding request',
          type: 'invalid_request_error',
          code: 'invalid_request_error',
        },
        'Invalid embedding request',
        new Headers(),
      ),
    );

    await expect(
      service.processDocument(document.id, userId),
    ).rejects.toBeInstanceOf(BadGatewayException);

    expect(databaseService.withTransaction).not.toHaveBeenCalled();
  });

  it('should fail when embedding count does not match chunk count', async () => {
    const document = {
      id: 'document-123',
      storage_key: 'uploads/sample.pdf',
      mime_type: 'application/pdf',
    };

    databaseService.query
      .mockResolvedValueOnce({ rows: [document], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    documentProcessingService.extractText.mockResolvedValue('Some text');

    textChunkingService.chunkText.mockReturnValue([
      { chunkIndex: 0, content: 'First chunk', tokenCount: 100 },
      { chunkIndex: 1, content: 'Second chunk', tokenCount: 120 },
    ]);

    embeddingsService.generateEmbeddings.mockResolvedValue([
      [0.12, 0.45, 0.78],
    ]);

    await expect(service.processDocument(document.id, userId)).rejects.toThrow(
      'Document processing failed',
    );

    expect(databaseService.withTransaction).not.toHaveBeenCalled();

    expect(databaseService.query).toHaveBeenLastCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      [document.id, 'Embedding count does not match chunk count', userId],
    );
  });

  it('should prevent two concurrent requests from processing the same document', async () => {
    const document = {
      id: 'document-123',
      storage_key: 'uploads/sample.pdf',
      mime_type: 'application/pdf',
    };

    let claimAttempts = 0;

    databaseService.query.mockImplementation(async (sql: string) => {
      if (sql.includes("SET status = 'processing'")) {
        claimAttempts++;

        if (claimAttempts === 1) {
          return {
            rows: [document],
            rowCount: 1,
          };
        }

        return {
          rows: [],
          rowCount: 0,
        };
      }

      if (sql.includes('SELECT id, filename')) {
        return {
          rows: [{ ...document, status: 'processing' }],
          rowCount: 1,
        };
      }

      return {
        rows: [],
        rowCount: 1,
      };
    });

    documentProcessingService.extractText.mockResolvedValue(
      'Extracted document text',
    );

    textChunkingService.chunkText.mockReturnValue([
      {
        chunkIndex: 0,
        content: 'First chunk',
        tokenCount: 100,
      },
    ]);

    embeddingsService.generateEmbeddings.mockResolvedValue([
      [0.12, 0.45, 0.78],
    ]);

    databaseService.withTransaction.mockImplementation(async (callback) => {
      const transactionQuery = vi.fn().mockResolvedValue({
        rows: [],
        rowCount: 1,
      });

      await callback({ query: transactionQuery });
    });

    const results = await Promise.allSettled([
      service.processDocument(document.id, userId),
      service.processDocument(document.id, userId),
    ]);

    const successfulRequests = results.filter(
      (result) => result.status === 'fulfilled',
    );

    const rejectedRequests = results.filter(
      (result) => result.status === 'rejected',
    );

    expect(successfulRequests).toHaveLength(1);
    expect(rejectedRequests).toHaveLength(1);

    expect(rejectedRequests[0]).toMatchObject({
      status: 'rejected',
      reason: expect.any(ConflictException),
    });

    expect(documentProcessingService.extractText).toHaveBeenCalledOnce();
    expect(embeddingsService.generateEmbeddings).toHaveBeenCalledOnce();
    expect(databaseService.withTransaction).toHaveBeenCalledOnce();

    expect(claimAttempts).toBe(2);
  });

  describe('findById', () => {
    it('should not return a document belonging to another user', async () => {
      databaseService.query.mockResolvedValueOnce({
        rows: [],
        rowCount: 0,
      });

      await expect(
        service.findById('document-123', userId),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(databaseService.query).toHaveBeenCalledWith(
        expect.stringContaining('WHERE id = $1 AND user_id = $2'),
        ['document-123', userId],
      );
    });
  });

  describe('deleteDocument', () => {
    it('should delete a document and its physical file', async () => {
      const testFile = await createTestFile();

      const client = {
        query: vi
          .fn()
          .mockResolvedValueOnce({
            rows: [
              {
                storage_key: testFile.storageKey,
                status: 'completed',
              },
            ],
            rowCount: 1,
          })
          .mockResolvedValueOnce({
            rows: [],
            rowCount: 1,
          }),
      };

      databaseService.withTransaction.mockImplementation(async (callback) =>
        callback(client),
      );

      await service.deleteDocument('document-123', userId);

      await expect(access(testFile.filePath)).rejects.toThrow();

      expect(client.query).toHaveBeenCalledTimes(2);

      expect(client.query).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('FOR UPDATE'),
        ['document-123', userId],
      );

      expect(client.query).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('DELETE FROM documents'),
        ['document-123', userId],
      );
    });

    it('should throw NotFoundException when the document does not belong to the user', async () => {
      const client = {
        query: vi.fn().mockResolvedValueOnce({
          rows: [],
          rowCount: 0,
        }),
      };

      databaseService.withTransaction.mockImplementation(async (callback) =>
        callback(client),
      );

      await expect(
        service.deleteDocument('document-123', userId),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(client.query).toHaveBeenCalledWith(
        expect.stringContaining('WHERE id = $1 AND user_id = $2'),
        ['document-123', userId],
      );
    });

    it('should throw ConflictException when the document is processing', async () => {
      const client = {
        query: vi.fn().mockResolvedValueOnce({
          rows: [
            {
              storage_key: 'uploads/test-document.txt',
              status: 'processing',
            },
          ],
          rowCount: 1,
        }),
      };

      databaseService.withTransaction.mockImplementation(async (callback) =>
        callback(client),
      );

      await expect(
        service.deleteDocument('document-123', userId),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(client.query).toHaveBeenCalledTimes(1);
    });

    it('should restore the original file when the database transaction fails', async () => {
      const testFile = await createTestFile();

      const client = {
        query: vi
          .fn()
          .mockResolvedValueOnce({
            rows: [
              {
                storage_key: testFile.storageKey,
                status: 'completed',
              },
            ],
            rowCount: 1,
          })
          .mockRejectedValueOnce(new Error('Database deletion failed')),
      };

      databaseService.withTransaction.mockImplementation(async (callback) =>
        callback(client),
      );

      await expect(
        service.deleteDocument('document-123', userId),
      ).rejects.toThrow('Database deletion failed');

      // The original file should have been restored.
      await expect(access(testFile.filePath)).resolves.toBeUndefined();
    });

    it('should delete the database record when the physical file is missing', async () => {
      const client = {
        query: vi
          .fn()
          .mockResolvedValueOnce({
            rows: [
              {
                storage_key: 'uploads/nonexistent-document.txt',
                status: 'completed',
              },
            ],
            rowCount: 1,
          })
          .mockResolvedValueOnce({
            rows: [],
            rowCount: 1,
          }),
      };

      databaseService.withTransaction.mockImplementation(async (callback) =>
        callback(client),
      );

      await expect(
        service.deleteDocument('document-123', userId),
      ).resolves.toBeUndefined();

      expect(client.query).toHaveBeenCalledTimes(2);
    });

    it('should log an error when permanent file cleanup fails', async () => {
      const testFile = await createTestFile();

      const client = {
        query: vi
          .fn()
          .mockResolvedValueOnce({
            rows: [
              {
                storage_key: testFile.storageKey,
                status: 'completed',
              },
            ],
            rowCount: 1,
          })
          .mockResolvedValueOnce({
            rows: [],
            rowCount: 1,
          }),
      };

      databaseService.withTransaction.mockImplementation(async (callback) =>
        callback(client),
      );

      const loggerErrorSpy = vi
        .spyOn(service['logger'], 'error')
        .mockImplementation(() => {});

      vi.mocked(unlink).mockRejectedValueOnce(new Error('File cleanup failed'));

      await expect(
        service.deleteDocument('document-123', userId),
      ).resolves.toBeUndefined();

      expect(loggerErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'Failed to permanently remove deleted document file',
        ),
        expect.any(Error),
      );

      const files = await readdir(uploadsDirectory);
      const temporaryFile = files.find((file) => file.startsWith('.deleting-'));

      if (temporaryFile) {
        await unlink(resolve(uploadsDirectory, temporaryFile));
      }

      loggerErrorSpy.mockRestore();
    });
  });

  describe('findAllByUser', () => {
    it('should only return documents belonging to the requested user', async () => {
      databaseService.query
        .mockResolvedValueOnce({
          rows: [
            {
              id: 'document-123',
              filename: 'test.pdf',
              status: 'completed',
            },
          ],
          rowCount: 1,
        })
        .mockResolvedValueOnce({
          rows: [{ count: '1' }],
          rowCount: 1,
        });

      const result = await service.findAllByUser(userId, 1, 10);

      expect(result.data).toHaveLength(1);
      expect(result.meta).toEqual({
        total: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
      });

      expect(databaseService.query).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('WHERE user_id = $1'),
        [userId, 10, 0],
      );

      expect(databaseService.query).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('SELECT COUNT(*)'),
        [userId],
      );
    });
  });

  describe('processDocument ownership', () => {
    it('should not process a document belonging to another user', async () => {
      databaseService.query
        .mockResolvedValueOnce({
          rows: [],
          rowCount: 0,
        })
        .mockResolvedValueOnce({
          rows: [],
          rowCount: 0,
        });

      await expect(
        service.processDocument('document-123', userId),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(databaseService.query).toHaveBeenCalledTimes(2);

      expect(databaseService.query).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining('AND user_id = $2'),
        ['document-123', userId],
      );

      expect(databaseService.query).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('WHERE id = $1 AND user_id = $2'),
        ['document-123', userId],
      );

      expect(documentProcessingService.extractText).not.toHaveBeenCalled();
      expect(embeddingsService.generateEmbeddings).not.toHaveBeenCalled();
    });
  });
});
