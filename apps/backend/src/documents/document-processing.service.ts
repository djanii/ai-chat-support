import { Injectable, BadRequestException } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PDFParse } from 'pdf-parse';

@Injectable()
export class DocumentProcessingService {
  private validateBuffer(buffer: Buffer, mimeType: string): void {
    if (mimeType === 'application/pdf') {
      const signature = buffer.subarray(0, 5).toString('ascii');

      if (signature !== '%PDF-') {
        throw new BadRequestException('Invalid PDF file');
      }

      return;
    }

    if (mimeType === 'text/plain') {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(buffer);
      } catch {
        throw new BadRequestException('Text file must contain valid UTF-8');
      }

      return;
    }

    throw new BadRequestException('Unsupported document type');
  }

  async validateFile(filePath: string, mimeType: string): Promise<void> {
    const absolutePath = resolve(process.cwd(), filePath);
    const buffer = await readFile(absolutePath);

    this.validateBuffer(buffer, mimeType);
  }

  async extractText(filePath: string, mimeType: string): Promise<string> {
    // 1. Validate MIME type first
    if (mimeType !== 'application/pdf' && mimeType !== 'text/plain') {
      throw new BadRequestException('Unsupported document type');
    }

    // 2. Read file
    const absolutePath = resolve(process.cwd(), filePath);
    const buffer = await readFile(absolutePath);

    this.validateBuffer(buffer, mimeType);

    let extractedText: string;

    // 3. Extract text
    if (mimeType === 'application/pdf') {
      const parser = new PDFParse({ data: buffer });

      try {
        const result = await parser.getText();
        extractedText = result.text;
      } finally {
        await parser.destroy();
      }
    } else {
      extractedText = buffer.toString('utf-8');
    }

    // 4. Normalize text
    const normalizedText = extractedText
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    // 5. Reject empty documents
    if (!normalizedText) {
      throw new BadRequestException('Document contains no extractable text');
    }

    return normalizedText;
  }
}
