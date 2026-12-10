import { Injectable, BadRequestException } from '@nestjs/common';
import { getEncoding } from 'js-tiktoken';

interface TextChunk {
  chunkIndex: number;
  content: string;
  tokenCount: number;
}

@Injectable()
export class TextChunkingService {
  private readonly encoding = getEncoding('cl100k_base');
  private readonly maxChunks = 750;
  private readonly maxTokens = 500_000;

  chunkText(text: string, chunkSize = 800, overlap = 120): TextChunk[] {
    if (!text.trim()) {
      return [];
    }

    if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
      throw new BadRequestException('Chunk size must be a positive integer');
    }

    if (!Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize) {
      throw new BadRequestException(
        'Overlap must be a non-negative integer smaller than chunk size',
      );
    }

    const tokens = this.encoding.encode(text);

    if (tokens.length > this.maxTokens) {
      throw new BadRequestException(
        `Document exceeds the maximum of ${this.maxTokens} tokens`,
      );
    }

    const chunks: TextChunk[] = [];
    const step = chunkSize - overlap;

    for (let start = 0; start < tokens.length; start += step) {
      const chunkTokens = tokens.slice(start, start + chunkSize);
      const content = this.encoding.decode(chunkTokens);

      if (chunks.length >= this.maxChunks) {
        throw new BadRequestException(
          `Document exceeds the maximum of ${this.maxChunks} chunks`,
        );
      }

      chunks.push({
        chunkIndex: chunks.length,
        content,
        tokenCount: chunkTokens.length,
      });
    }

    return chunks;
  }
}
