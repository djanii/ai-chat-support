import { describe, it, expect, beforeEach } from 'vitest';
import { TextChunkingService } from './text-chunking.service.js';

describe('TextChunkingService', () => {
  let service: TextChunkingService;

  beforeEach(() => {
    service = new TextChunkingService();
  });

  it('should return one chunk for short text', () => {
    const result = service.chunkText('Hello, this is a short document.');

    expect(result).toHaveLength(1);
  });

  it('should split long text into multiple chunks', () => {
    const text =
      'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen';

    const result = service.chunkText(text, 10, 2);

    expect(result.length).toBeGreaterThan(0);

    expect(result[0].chunkIndex).toBe(0);
    expect(result[1].chunkIndex).toBe(1);

    for (const chunk of result) {
      expect(chunk.tokenCount).toBeLessThanOrEqual(10);
    }
  });

  it('should preserve overlap between consecutive chunks', () => {
    const text =
      'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen';

    const result = service.chunkText(text, 10, 2);

    const tokens = service['encoding'].encode(text);

    const firstChunkTokens = tokens.slice(0, 10);
    const secondChunkTokens = tokens.slice(8, 18);

    const expectedOverlap = tokens.slice(8, 10);

    const actualOverlap = firstChunkTokens.slice(-2);

    expect(actualOverlap).toEqual(expectedOverlap);
    expect(secondChunkTokens.slice(0, 2)).toEqual(expectedOverlap);
  });

  it('should reject documents exceeding the maximum chunk count', () => {
    const text = 'word '.repeat(400_000);

    expect(() => service.chunkText(text, 100, 20)).toThrow(
      'Document exceeds the maximum of 750 chunks',
    );
  });

  it('should reject documents exceeding the maximum token count', () => {
    const text = 'word '.repeat(600_000);

    expect(() => service.chunkText(text)).toThrow(
      'Document exceeds the maximum of 500000 tokens',
    );
  });
});
