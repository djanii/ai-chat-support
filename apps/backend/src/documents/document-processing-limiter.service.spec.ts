import { describe, it, expect, beforeEach } from 'vitest';
import { DocumentProcessingLimiter } from './document-processing-limiter.service.js';
import { ServiceUnavailableException } from '@nestjs/common';

describe('DocumentProcessingLimiter', () => {
  let limiter: DocumentProcessingLimiter;

  beforeEach(() => {
    limiter = new DocumentProcessingLimiter();
  });

  it('should allow three concurrent jobs', async () => {
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();
  });

  it('should queue a fourth job until a slot is released', async () => {
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();

    let fourthJobAcquired = false;

    const fourthJob = limiter.acquire().then(() => {
      fourthJobAcquired = true;
    });

    expect(fourthJobAcquired).toBe(false);

    limiter.release();

    await fourthJob;

    expect(fourthJobAcquired).toBe(true);
  });

  it('should process queued jobs in FIFO order', async () => {
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();

    const acquisitionOrder: number[] = [];

    const fourthJob = limiter.acquire().then(() => {
      acquisitionOrder.push(4);
    });

    const fifthJob = limiter.acquire().then(() => {
      acquisitionOrder.push(5);
    });

    limiter.release();
    await fourthJob;

    expect(acquisitionOrder).toEqual([4]);

    limiter.release();
    await fifthJob;

    expect(acquisitionOrder).toEqual([4, 5]);
  });

  it('should reject jobs when the queue is full', async () => {
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();

    const queuedJobs: Promise<void>[] = [];

    for (let i = 0; i < 10; i++) {
      queuedJobs.push(limiter.acquire());
    }

    await expect(limiter.acquire()).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('should allow a new job after a slot is released', async () => {
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();

    limiter.release();

    await expect(limiter.acquire()).resolves.toBeUndefined();
  });
});
