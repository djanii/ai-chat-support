import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { JwtStrategy } from './jwt.strategy.js';
import { DatabaseService } from '../../database/database.service.js';

describe('JwtService', () => {
  let strategy: JwtStrategy;

  const databaseService = {
    query: vi.fn(),
  };

  const configService = {
    getOrThrow: vi.fn().mockReturnValue('test-jwt-secret'),
  };

  beforeEach(() => {
    vi.clearAllMocks();

    strategy = new JwtStrategy(
      configService as unknown as ConfigService,
      databaseService as unknown as DatabaseService,
    );
  });

  it('should return the user when they exist in the database', async () => {
    const payload = {
      sub: 'user-123',
    };

    const user = {
      id: 'user-123',
      email: 'test@example.com',
    };

    databaseService.query.mockResolvedValue({
      rows: [user],
      rowCount: 1,
    });

    const result = await strategy.validate(payload);

    expect(databaseService.query).toHaveBeenCalledWith(
      expect.stringContaining('SELECT id, email'),
      [payload.sub],
    );

    expect(result).toEqual(user);
  });

  it('should throw UnauthorizedException when user no longer exists', async () => {
    databaseService.query.mockResolvedValue({
      rows: [],
      rowCount: 0,
    });

    await expect(
      strategy.validate({ sub: 'deleted-user-123' }),
    ).rejects.toThrow(UnauthorizedException);
  });
});
