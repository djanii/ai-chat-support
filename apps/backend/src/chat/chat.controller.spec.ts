import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';
import type { AuthenticatedRequest } from '../auth/interfaces/authenticated-request.interface.js';

describe('ChatController', () => {
  let controller: ChatController;

  let chatService: {
    ask: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    chatService = {
      ask: vi.fn(),
    };

    controller = new ChatController(chatService as unknown as ChatService);
  });

  it('should forward the question and authenticated user ID to ChatService', async () => {
    chatService.ask.mockResolvedValue({
      answer: 'Your answer.',
      sources: [
        {
          documentId: 'document-123',
          filename: 'refund-policy.pdf',
          chunkIndex: 2,
        },
      ],
    });

    const request = {
      user: {
        id: 'user-123',
      },
    } as AuthenticatedRequest;

    const result = await controller.ask(
      { question: 'What is the refund policy?' },
      request,
    );

    expect(chatService.ask).toHaveBeenCalledWith(
      'What is the refund policy?',
      'user-123',
    );

    expect(result).toEqual({
      answer: 'Your answer.',
      sources: [
        {
          documentId: 'document-123',
          filename: 'refund-policy.pdf',
          chunkIndex: 2,
        },
      ],
    });
  });

  it('should ignore a userId supplied in the request body', async () => {
    chatService.ask.mockResolvedValue({
      answer: 'Your answer.',
      sources: [],
    });

    const request = {
      user: {
        id: 'authenticated-user-123',
      },
    } as AuthenticatedRequest;

    const result = await controller.ask(
      {
        question: 'What is the refund policy?',
        userId: 'another-user-456',
      } as any,
      request,
    );

    expect(chatService.ask).toHaveBeenCalledWith(
      'What is the refund policy?',
      'authenticated-user-123',
    );

    expect(result).toEqual({
      answer: 'Your answer.',
      sources: [],
    });
  });
});
