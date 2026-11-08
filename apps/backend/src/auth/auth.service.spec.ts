import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';

import { AuthService } from './auth.service.js';
import { DatabaseService } from '../database/database.service.js';
import { ConflictException, UnauthorizedException } from '@nestjs/common';

vi.mock('argon2', () => ({
  argon2id: 2,
  hash: vi.fn(),
  verify: vi.fn(),
}));

describe('AuthService', () => {
  let service: AuthService;

  const databaseService = {
    query: vi.fn(),
  };

  const jwtService = {
    signAsync: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();

    service = new AuthService(
      databaseService as unknown as DatabaseService,
      jwtService as unknown as JwtService,
    );
  });

  describe('register', () => {
    it('should register a user and return an access token', async () => {
      const email = ' TEST@example.com ';
      const password = 'securePassword123';
      const passwordHash = 'mocked-password-hash';

      const user = {
        id: 'user-123',
        email: 'test@example.com',
        created_at: new Date(),
      };

      vi.mocked(argon2.hash).mockResolvedValue(passwordHash);
      databaseService.query.mockResolvedValue({
        rows: [user],
        rowCount: 1,
      } as never);
      jwtService.signAsync.mockResolvedValue('mocked-jwt-token');

      const result = await service.register(email, password);

      expect(argon2.hash).toHaveBeenCalledWith(password, {
        type: argon2.argon2id,
      });

      expect(databaseService.query).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO users'),
        ['test@example.com', passwordHash],
      );

      expect(jwtService.signAsync).toHaveBeenCalledWith({
        sub: user.id,
        email: user.email,
      });

      expect(result).toEqual({
        user,
        accessToken: 'mocked-jwt-token',
      });
    });

    it('should throw ConflictException when email is already registered', async () => {
      const email = 'test@example.com';
      const password = 'securePassword123';

      vi.mocked(argon2.hash).mockResolvedValue('mocked-password-hash');

      databaseService.query.mockRejectedValue({
        code: '23505',
      });

      await expect(service.register(email, password)).rejects.toThrow(
        ConflictException,
      );
    });
  });

  describe('login', () => {
    it('should log in a user and return an access token', async () => {
      const email = 'test@example.com';
      const password = 'securePassword123';

      const user = {
        id: 'user-123',
        email: 'test@example.com',
        password_hash: 'mocked-password-hash',
      };

      databaseService.query.mockResolvedValue({
        rows: [user],
        rowCount: 1,
      } as never);

      vi.mocked(argon2.verify).mockResolvedValue(true);
      jwtService.signAsync.mockResolvedValue('mocked-jwt-token');

      const result = await service.login(email, password);

      expect(jwtService.signAsync).toHaveBeenCalledWith({
        sub: user.id,
        email: user.email,
      });

      expect(result).toEqual({
        user: {
          id: user.id,
          email: user.email,
        },
        accessToken: 'mocked-jwt-token',
      });

      expect(result.user).not.toHaveProperty('password_hash');
    });

    it('should throw UnauthorizedException when user does not exist', async () => {
      databaseService.query.mockResolvedValue({
        rows: [],
        rowCount: 0,
      } as never);

      await expect(
        service.login('unknown@example.com', 'securePassword123'),
      ).rejects.toThrow(UnauthorizedException);

      expect(argon2.verify).not.toHaveBeenCalled();
      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });

    it('should throw UnauthorizedException when password is incorrect', async () => {
      databaseService.query.mockResolvedValue({
        rows: [
          {
            id: 'user-123',
            email: 'test@example.com',
            password_hash: 'mocked-password-hash',
          },
        ],
        rowCount: 1,
      } as never);
      vi.mocked(argon2.verify).mockResolvedValue(false);

      await expect(
        service.login('test@example.com', 'wrongPassword'),
      ).rejects.toThrow(UnauthorizedException);

      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });
  });
});
