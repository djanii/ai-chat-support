import { Controller, Get } from '@nestjs/common';
import { DatabaseService } from './database/database.service.js';

@Controller()
export class AppController {
  constructor(private readonly databaseService: DatabaseService) {}

  @Get('health/db')
  async checkDatabase() {
    const result = await this.databaseService.query(`
      SELECT
        NOW() AS server_time,
        current_database() AS database,
        current_user AS database_user
      `);

    return {
      status: 'ok',
      database: result.rows[0],
    };
  }
}
