import { Injectable, ServiceUnavailableException } from '@nestjs/common';

@Injectable()
export class DocumentProcessingLimiter {
  private readonly maxConcurrent = 3;
  private readonly maxQueued = 10;

  private activeCount = 0;
  private readonly queue: Array<() => void> = [];

  async acquire(): Promise<void> {
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount++;
      return;
    }

    if (this.queue.length >= this.maxQueued) {
      throw new ServiceUnavailableException(
        'Document processing capacity is currently full. Please try again later.',
      );
    }

    await new Promise<void>((resolve) => {
      this.queue.push(resolve);
    });
  }

  release(): void {
    const next = this.queue.shift();

    if (next) {
      next();
      return;
    }

    if (this.activeCount > 0) {
      this.activeCount--;
    }
  }
}
