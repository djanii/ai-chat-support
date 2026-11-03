import { Injectable, BadRequestException } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { PDFParse } from 'pdf-parse';

import { resolve } from 'node:path';

@Injectable()
export class DocumentProcessingService {
  async extractText(filePath: string, mimeType: string): Promise<string> {
    const absolutePath = resolve(process.cwd(), filePath);
    const buffer = await readFile(absolutePath);

    let extractedText: string;

    if (mimeType === 'application/pdf') {
      const parser = new PDFParse({ data: buffer });

      try {
        const result = await parser.getText();
        extractedText = result.text;
      } finally {
        await parser.destroy();
      }
    } else if (mimeType === 'text/plain') {
      extractedText = buffer.toString('utf-8');
    } else {
      throw new BadRequestException('Unsuported document type');
    }

    const normalizedText = extractedText
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (!normalizedText) {
      throw new BadRequestException('Document contaains no extractable text');
    }

    return normalizedText;
  }
}
