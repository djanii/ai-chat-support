import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatService } from './chat.service.js';
import { DocumentRetrievalService } from '../documents/document-retrieval.service.js';
import { ChatGenerationService } from './chat-generation.service.js';

describe('ChatService', () => {
  let service: ChatService;

  let documentRetrievalService: {
    searchDocuments: ReturnType<typeof vi.fn>;
  };

  let chatGenerationService: {
    generateAnswer: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    documentRetrievalService = {
      searchDocuments: vi.fn(),
    };

    chatGenerationService = {
      generateAnswer: vi.fn(),
    };

    service = new ChatService(
      documentRetrievalService as unknown as DocumentRetrievalService,
      chatGenerationService as unknown as ChatGenerationService,
    );
  });

  it('should retrieve relevant chunks and generate an answer', async () => {
    documentRetrievalService.searchDocuments.mockResolvedValue([
      {
        filename: 'refund-policy.pdf',
        chunk_index: 2,
        content: 'Customers can request a refund within 30 days.',
      },
    ]);

    chatGenerationService.generateAnswer.mockResolvedValue(
      'Customers can request a refund within 30 days. [S1]',
    );

    const result = await service.ask('What is the refund policy?', 'user-123');

    expect(documentRetrievalService.searchDocuments).toHaveBeenCalledWith(
      'What is the refund policy?',
      'user-123',
      5,
    );

    expect(chatGenerationService.generateAnswer).toHaveBeenCalledWith(
      'What is the refund policy?',
      expect.stringContaining('[S1]'),
    );

    expect(result).toBe('Customers can request a refund within 30 days. [S1]');
  });

  it('should not generate an answer when no relevant chunks are found', async () => {
    documentRetrievalService.searchDocuments.mockResolvedValue([]);

    const result = await service.ask('What is the refund policy?', 'user-123');

    expect(result).toBe(
      'I could not find relevant information in your uploaded documents.',
    );

    expect(chatGenerationService.generateAnswer).not.toHaveBeenCalled();
  });

  it('should include retrieved document content in the generation context', async () => {
    documentRetrievalService.searchDocuments.mockResolvedValue([
      {
        filename: 'refund-policy.pdf',
        chunk_index: 2,
        content: 'Customers can request a refund within 30 days.',
      },
      {
        filename: 'shipping-guide.pdf',
        chunk_index: 4,
        content: 'Standard shipping takes 3-5 business days.',
      },
    ]);

    chatGenerationService.generateAnswer.mockResolvedValue('Answer');

    await service.ask('What are the policies?', 'user-123');

    const context = chatGenerationService.generateAnswer.mock.calls[0][1];

    expect(context).toContain('[S1]');
    expect(context).toContain('[S2]');
    expect(context).toContain('refund-policy.pdf');
    expect(context).toContain('shipping-guide.pdf');
    expect(context).toContain('Customers can request a refund within 30 days.');
    expect(context).toContain('Standard shipping takes 3-5 business days.');
  });
});
