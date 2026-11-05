import { beforeEach, describe, it, expect, vi } from 'vitest';

import {
  ConflictException,
  NotFoundException,
  BadGatewayException,
  ServiceUnavailableException,
} from '@nestjs/common';

import OpenAI from 'openai';

import { DocumentsService } from './documents.service.js';
import { DatabaseService } from '../database/database.service.js';
import { DocumentProcessingService } from './document-processing.service.js';
import { TextChunkingService } from './text-chunking.service.js';
import { EmbeddingsService } from '../embeddings/embeddings.service.js';

describe('DocumentsService', () => {
  let service: DocumentsService;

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

    service = new DocumentsService(
      databaseService as unknown as DatabaseService,
      documentProcessingService as unknown as DocumentProcessingService,
      textChunkingService as unknown as TextChunkingService,
      embeddingsService as unknown as EmbeddingsService,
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

      expect(transactionQuery).toHaveBeenCalledTimes(3);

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
    });

    const result = await service.processDocument(document.id);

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
      service.processDocument('nonexistent-document'),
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

      await expect(service.processDocument(document.id)).rejects.toThrow(
        `current status is '${status}'`,
      );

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

    await expect(service.processDocument(document.id)).rejects.toThrow(
      'Document processing failed',
    );

    expect(embeddingsService.generateEmbeddings).not.toHaveBeenCalled();
    expect(databaseService.withTransaction).not.toHaveBeenCalled();

    expect(databaseService.query).toHaveBeenCalledTimes(2);

    expect(databaseService.query).toHaveBeenLastCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      [document.id, 'PDF extraction failed'],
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

    await expect(service.processDocument(document.id)).rejects.toThrow(
      'Document processing failed',
    );

    expect(databaseService.withTransaction).toHaveBeenCalledOnce();

    expect(databaseService.query).toHaveBeenLastCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      [document.id, 'Database insertion failed'],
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

      expect(transactionQuery).toHaveBeenCalledTimes(3);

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
    });

    const result = await service.processDocument(document.id);

    expect(result.chunksCreated).toBe(2);

    expect(databaseService.query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("status IN ('pending', 'failed')"),
      [document.id],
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

    await expect(service.processDocument(document.id)).rejects.toThrow(
      'Document processing failed',
    );

    expect(databaseService.withTransaction).not.toHaveBeenCalled();

    expect(databaseService.query).toHaveBeenLastCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      [document.id, 'OpenAI API request failed'],
    );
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

    await expect(service.processDocument(document.id)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    expect(databaseService.query).toHaveBeenLastCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      [document.id, expect.stringContaining('You have no credits remaining')],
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

    await expect(service.processDocument(document.id)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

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

    await expect(service.processDocument(document.id)).rejects.toBeInstanceOf(
      BadGatewayException,
    );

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

    await expect(service.processDocument(document.id)).rejects.toThrow(
      'Document processing failed',
    );

    expect(databaseService.withTransaction).not.toHaveBeenCalled();

    expect(databaseService.query).toHaveBeenLastCalledWith(
      expect.stringContaining("SET status = 'failed'"),
      [document.id, 'Embedding count does not match chunk count'],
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
      service.processDocument(document.id),
      service.processDocument(document.id),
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
});
