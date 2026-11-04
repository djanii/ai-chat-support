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
    const chunks: TextChunk[] = [];
    const step = chunkSize - overlap;

    for (let start = 0; start < tokens.length; start += step) {
      const chunkTokens = tokens.slice(start, start + chunkSize);
      const content = this.encoding.decode(chunkTokens);

      chunks.push({
        chunkIndex: chunks.length,
        content,
        tokenCount: chunkTokens.length,
      });
    }

    return chunks;
  }
}
