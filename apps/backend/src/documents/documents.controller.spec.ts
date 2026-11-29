import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConflictException, NotFoundException } from '@nestjs/common';

import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { DocumentProcessingService } from './document-processing.service.js';
import { DocumentRetrievalService } from './document-retrieval.service.js';
import type { AuthenticatedRequest } from '../auth/interfaces/authenticated-request.interface.js';
import type { SearchDocumentsDto } from '../auth/dto/search-documents.dto.js';

describe('DocumentsController', () => {
  let controller: DocumentsController;

  const userId = 'e472b095-f41b-449c-86c9-74583eeb4e37';

  let documentsService: Record<string, ReturnType<typeof vi.fn>>;
  let documentProcessingService: Record<string, ReturnType<typeof vi.fn>>;
  let documentRetrievalService: {
    searchDocuments: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    documentsService = {
      create: vi.fn(),
      processDocument: vi.fn(),
      findAllByUser: vi.fn(),
      findAllById: vi.fn(),
      deleteDocument: vi.fn(),
    };

    documentProcessingService = {
      validateFile: vi.fn(),
      extractText: vi.fn(),
    };

    documentRetrievalService = {
      searchDocuments: vi.fn(),
    };

    controller = new DocumentsController(
      documentsService as unknown as DocumentsService,
      documentProcessingService as unknown as DocumentProcessingService,
      documentRetrievalService as unknown as DocumentRetrievalService,
    );
  });

  it('should search documents using the authenticated user and default limit', async () => {
    const searchDto: SearchDocumentsDto = {
      question: 'How do I reset my password?',
    };

    const request = {
      user: {
        id: userId,
      },
    } as AuthenticatedRequest;

    const expectedResults = [
      {
        id: 'chunk-123',
        content: 'Visit account settings to reset your password',
        chunk_index: 0,
        document_id: 'document-123',
        filename: 'guide.pdf',
        distance: 0.15,
      },
    ];

    documentRetrievalService.searchDocuments.mockResolvedValue(expectedResults);

    const result = await controller.searchDocuments(searchDto, request);

    expect(documentRetrievalService.searchDocuments).toHaveBeenCalledWith(
      searchDto.question,
      userId,
      5,
    );

    expect(result).toEqual(expectedResults);
  });

  it('should use a custom search limit', async () => {
    const searchDto: SearchDocumentsDto = {
      question: 'How do I reset my password?',
      limit: 10,
    };

    const request = {
      user: {
        id: userId,
      },
    } as AuthenticatedRequest;

    documentRetrievalService.searchDocuments.mockResolvedValue([]);

    await controller.searchDocuments(searchDto, request);

    expect(documentRetrievalService.searchDocuments).toHaveBeenCalledWith(
      searchDto.question,
      userId,
      10,
    );
  });

  it('should use the authenticated user ID instead of a user ID from the request body', async () => {
    const searchDto = {
      question: 'How do I reset my password?',
      userId: 'another-user-id',
    } as SearchDocumentsDto;

    const request = {
      user: {
        id: userId,
      },
    } as AuthenticatedRequest;

    documentRetrievalService.searchDocuments.mockResolvedValue([]);

    await controller.searchDocuments(searchDto, request);

    expect(documentRetrievalService.searchDocuments).toHaveBeenCalledWith(
      searchDto.question,
      userId,
      5,
    );
  });

  it('should delete a document using the authenticated user ID', async () => {
    const documentId = 'e1e4f1f0-9f12-4a6b-9f3a-3b6c7a8d9e10';

    const request = {
      user: {
        id: userId,
      },
    } as AuthenticatedRequest;

    documentsService.deleteDocument.mockResolvedValue(undefined);

    await controller.deleteDocument(documentId, request);

    expect(documentsService.deleteDocument).toHaveBeenCalledWith(
      documentId,
      userId,
    );
  });

  it('should propagate NotFoundException when the document does not exist', async () => {
    const documentId = 'e1e4f1f0-9f12-4a6b-9f3a-3b6c7a8d9e10';

    const request = {
      user: { id: userId },
    } as AuthenticatedRequest;

    documentsService.deleteDocument.mockRejectedValue(
      new NotFoundException('Document not found'),
    );

    await expect(
      controller.deleteDocument(documentId, request),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('should propagate ConflictException when the document is processing', async () => {
    const documentId = 'e1e4f1f0-9f12-4a6b-9f3a-3b6c7a8d9e10';

    const request = {
      user: { id: userId },
    } as AuthenticatedRequest;

    documentsService.deleteDocument.mockRejectedValue(
      new ConflictException('Cannot delete a document while it is processing'),
    );

    await expect(
      controller.deleteDocument(documentId, request),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
