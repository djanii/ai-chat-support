import { describe, it, expect } from 'vitest';
import { DocumentProcessingService } from './document-processing.service.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

describe('DocumentProcessingService', () => {
  let service: DocumentProcessingService;

  beforeEach(() => {
    service = new DocumentProcessingService();
  });

  describe('validateFile', () => {
    it('should accept a valid PDF signature', async () => {
      const filePath = fileURLToPath(
        new URL(
          '../../test/fixtures/12b5eb16-1c3d-4060-8a3b-ee2ed6041373.pdf',
          import.meta.url,
        ),
      );

      await expect(
        service.validateFile(filePath, 'application/pdf'),
      ).resolves.toBeUndefined();
    });

    it('should reject a PDF with an invalid signature', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'document-test-'));
      const filePath = join(directory, 'fake.pdf');

      try {
        await writeFile(filePath, 'This is not a PDF');

        await expect(
          service.validateFile(filePath, 'application/pdf'),
        ).rejects.toThrow('Invalid PDF file');
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });

    it('should accept a valid UTF-8 text', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'document-test-'));
      const filePath = join(directory, 'valid.txt');

      try {
        await writeFile(filePath, 'Hello, world! čćž');

        await expect(
          service.validateFile(filePath, 'text/plain'),
        ).resolves.toBeUndefined();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });

    it('should reject TXT files containing invalid UTF-8', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'document-test-'));
      const filePath = join(directory, 'invalid.txt');

      try {
        await writeFile(filePath, Buffer.from([0xc3, 0x28]));

        await expect(
          service.validateFile(filePath, 'text/plain'),
        ).rejects.toThrow('Text file must contain valid UTF-8');
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
  });

  it('should extract text from a TXT file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'document-test-'));
    const filePath = join(directory, 'sample.txt');

    try {
      await writeFile(filePath, 'Hello, this is a test document.');

      const result = await service.extractText(filePath, 'text/plain');

      expect(result).toBe('Hello, this is a test document.');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('should extract text from a PDF file', async () => {
    const filePath = fileURLToPath(
      new URL(
        '../../test/fixtures/12b5eb16-1c3d-4060-8a3b-ee2ed6041373.pdf',
        import.meta.url,
      ),
    );

    const result = await service.extractText(filePath, 'application/pdf');

    expect(result).toContain('This is a simple PDF file. Fun fun fun.');
  });

  it('should reject an empty TXT file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'document-test-'));
    const filePath = join(directory, 'empty.txt');

    try {
      await writeFile(filePath, '');

      await expect(service.extractText(filePath, 'text/plain')).rejects.toThrow(
        'Document contains no extractable text',
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('should reject unsupported MIME types', async () => {
    await expect(
      service.extractText(
        'unused.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    ).rejects.toThrow('Unsupported document type');
  });

  it('should reject when the file does not exist', async () => {
    await expect(
      service.extractText('nonexistent.txt', 'text/plain'),
    ).rejects.toThrow();
  });
});
