import { ConfigService } from '@nestjs/config';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import OpenAI from 'openai';
import { ChatGenerationService } from './chat-generation.service.js';

vi.mock('openai', () => {
  return {
    default: vi.fn().mockImplementation(function () {
      return {
        responses: {
          create: vi.fn(),
        },
      };
    }),
  };
});

describe('ChatGenerationService', () => {
  let service: ChatGenerationService;
  let configService: {
    getOrThrow: ReturnType<typeof vi.fn>;
  };

  let createMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    configService = {
      getOrThrow: vi.fn((key: string) => {
        if (key === 'OPENAI_API_KEY') {
          return 'test-api-key';
        }

        if (key === 'OPENAI_CHAT_MODEL') {
          return 'gpt-6-luna';
        }

        throw new Error(`Unknown configuration key: ${key}`);
      }),
    };

    service = new ChatGenerationService(
      configService as unknown as ConfigService,
    );

    createMock = (
      service as unknown as {
        openai: {
          responses: {
            create: ReturnType<typeof vi.fn>;
          };
        };
      }
    ).openai.responses.create;
  });

  it('should generate an answer using the Responses API', async () => {
    createMock.mockResolvedValue({
      output_text: JSON.stringify({
        answer: 'The answer is 42.',
        citations: ['S1'],
      }),
    });

    const result = await service.generateAnswer(
      'What is the answer?',
      '[S1] The answer is 42.',
    );

    expect(result).toEqual({
      answer: 'The answer is 42.',
      citations: ['S1'],
    });

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-6-luna',
        text: {
          format: expect.objectContaining({
            type: 'json_schema',
            name: 'generated_answer',
            strict: true,
          }),
        },
        instructions: expect.any(String),
        input: expect.stringContaining('What is the answer?'),
      }),
    );
  });

  it('should load the OpenAI model from configuration', () => {
    expect(configService.getOrThrow).toHaveBeenCalledWith('OPENAI_CHAT_MODEL');
  });

  it('should propagate errors from the OPENAI API', async () => {
    const error = new Error('OpenAI API request failed');

    createMock.mockRejectedValue(error);

    await expect(
      service.generateAnswer('What is the answer?', '[S1] Reference material.'),
    ).rejects.toThrow('OpenAI API request failed');
  });

  it('should reject invalid JSON returned by OpenAI', async () => {
    createMock.mockResolvedValue({
      output_text: 'This is not valid JSON',
    });

    await expect(
      service.generateAnswer('What is the answer?', '[S1] Reference material.'),
    ).rejects.toThrow();
  });
});
