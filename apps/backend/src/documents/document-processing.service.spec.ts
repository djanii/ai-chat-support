import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DocumentProcessingService } from './document-processing.service.js';
import { mkdtemp, writeFile, rm, mkdir, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFParse } from 'pdf-parse';

describe('DocumentProcessingService', () => {
  let service: DocumentProcessingService;
  let testDirectory: string;

  beforeEach(async () => {
    testDirectory = await mkdtemp(join(tmpdir(), 'document-test-'));
    await mkdir(join(testDirectory, 'uploads'));

    vi.spyOn(process, 'cwd').mockReturnValue(testDirectory);

    service = new DocumentProcessingService();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(testDirectory, { recursive: true, force: true });
  });

  describe('validateFile', () => {
    it('should accept a valid PDF signature', async () => {
      const fixturePath = fileURLToPath(
        new URL(
          '../../test/fixtures/12b5eb16-1c3d-4060-8a3b-ee2ed6041373.pdf',
          import.meta.url,
        ),
      );

      const filePath = join(testDirectory, 'uploads', 'sample.pdf');

      await copyFile(fixturePath, filePath);

      await expect(
        service.validateFile(filePath, 'application/pdf'),
      ).resolves.toBeUndefined();
    });

    it('should reject a PDF with an invalid signature', async () => {
      const filePath = join(testDirectory, 'uploads', 'fake.pdf');

      await writeFile(filePath, 'This is not a PDF');

      await expect(
        service.validateFile(filePath, 'application/pdf'),
      ).rejects.toThrow('Invalid PDF file');
    });

    it('should accept a valid UTF-8 text', async () => {
      const filePath = join(testDirectory, 'uploads', 'valid.txt');

      await writeFile(filePath, 'Hello, world! čćž');

      await expect(
        service.validateFile(filePath, 'text/plain'),
      ).resolves.toBeUndefined();
    });

    it('should reject TXT files containing invalid UTF-8', async () => {
      const filePath = join(testDirectory, 'uploads', 'invalid.txt');

      await writeFile(filePath, Buffer.from([0xc3, 0x28]));

      await expect(
        service.validateFile(filePath, 'text/plain'),
      ).rejects.toThrow('Text file must contain valid UTF-8');
    });
  });

  it('should extract text from a TXT file', async () => {
    const filePath = join(testDirectory, 'uploads', 'sample.txt');

    await writeFile(filePath, 'Hello, this is a test document.');

    const result = await service.extractText(filePath, 'text/plain');

    expect(result).toBe('Hello, this is a test document.');
  });

  it('should extract text from a PDF file', async () => {
    const fixturePath = fileURLToPath(
      new URL(
        '../../test/fixtures/12b5eb16-1c3d-4060-8a3b-ee2ed6041373.pdf',
        import.meta.url,
      ),
    );

    const filePath = join(testDirectory, 'uploads', 'sample.pdf');

    await copyFile(fixturePath, filePath);

    const result = await service.extractText(filePath, 'application/pdf');

    expect(result).toContain('This is a simple PDF file. Fun fun fun.');
  });

  it('should destroy the PDF parser when getInfo fails', async () => {
    const fixturePath = fileURLToPath(
      new URL(
        '../../test/fixtures/12b5eb16-1c3d-4060-8a3b-ee2ed6041373.pdf',
        import.meta.url,
      ),
    );

    const filePath = join(testDirectory, 'uploads', 'sample.pdf');
    await copyFile(fixturePath, filePath);

    const getInfoSpy = vi
      .spyOn(PDFParse.prototype, 'getInfo')
      .mockRejectedValue(new Error('Failed to read PDF info'));

    const destroySpy = vi
      .spyOn(PDFParse.prototype, 'destroy')
      .mockResolvedValue(undefined);

    await expect(
      service.extractText(filePath, 'application/pdf'),
    ).rejects.toThrow('Failed to read PDF info');

    expect(getInfoSpy).toHaveBeenCalledOnce();
    expect(destroySpy).toHaveBeenCalledOnce();
  });

  it('should destroy the PDF parser when the page limit is exceeded', async () => {
    const fixturePath = fileURLToPath(
      new URL(
        '../../test/fixtures/12b5eb16-1c3d-4060-8a3b-ee2ed6041373.pdf',
        import.meta.url,
      ),
    );

    const filePath = join(testDirectory, 'uploads', 'sample.pdf');
    await copyFile(fixturePath, filePath);

    vi.spyOn(PDFParse.prototype, 'getInfo').mockResolvedValue({
      total: 101,
    } as Awaited<ReturnType<PDFParse['getInfo']>>);

    const getTextSpy = vi.spyOn(PDFParse.prototype, 'getText');
    const destroySpy = vi
      .spyOn(PDFParse.prototype, 'destroy')
      .mockResolvedValue(undefined);

    await expect(
      service.extractText(filePath, 'application/pdf'),
    ).rejects.toThrow('PDF cannot contain more than 100 pages');

    expect(getTextSpy).not.toHaveBeenCalled();
    expect(destroySpy).toHaveBeenCalledOnce();
  });

  it('should destroy the PDF parser when getText fails', async () => {
    const fixturePath = fileURLToPath(
      new URL(
        '../../test/fixtures/12b5eb16-1c3d-4060-8a3b-ee2ed6041373.pdf',
        import.meta.url,
      ),
    );

    const filePath = join(testDirectory, 'uploads', 'sample.pdf');
    await copyFile(fixturePath, filePath);

    vi.spyOn(PDFParse.prototype, 'getInfo').mockResolvedValue({
      total: 1,
    } as Awaited<ReturnType<PDFParse['getInfo']>>);

    vi.spyOn(PDFParse.prototype, 'getText').mockRejectedValue(
      new Error('Failed to extract PDF text'),
    );

    const destroySpy = vi
      .spyOn(PDFParse.prototype, 'destroy')
      .mockResolvedValue(undefined);

    await expect(
      service.extractText(filePath, 'application/pdf'),
    ).rejects.toThrow('Failed to extract PDF text');

    expect(destroySpy).toHaveBeenCalledOnce();
  });

  it('should reject an empty TXT file', async () => {
    const filePath = join(testDirectory, 'uploads', 'empty.txt');

    await writeFile(filePath, '');

    await expect(service.extractText(filePath, 'text/plain')).rejects.toThrow(
      'Document contains no extractable text',
    );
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
