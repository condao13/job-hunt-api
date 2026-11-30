import { Controller, Get, Inject } from '@nestjs/common'
import { ApiBearerAuth, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger'
import { desc, eq } from 'drizzle-orm'
import { type AuthUser, CurrentUser } from '../auth/current-user.decorator.js'
import { DB, type Database } from '../db/database.module.js'
import { applications, reminders } from '../db/schema.js'

class ReminderResponse {
  @ApiProperty({ format: 'uuid' }) id: string
  @ApiProperty({ format: 'uuid' }) applicationId: string
  @ApiProperty() company: string
  @ApiProperty() role: string
  @ApiProperty({ example: '2026-11-20' }) appliedOn: string
  @ApiProperty({ example: '2026-11-27T14:00:00.000Z' }) createdAt: string
}

@ApiTags('reminders')
@ApiBearerAuth()
@Controller('reminders')
export class RemindersController {
  constructor(@Inject(DB) private readonly db: Database) {}

  /** "Applied a week ago and no news: follow up." Newest first. */
  @Get()
  @ApiOkResponse({ type: [ReminderResponse] })
  list(@CurrentUser() user: AuthUser) {
    return this.db
      .select({
        id: reminders.id,
        applicationId: reminders.applicationId,
        company: applications.company,
        role: applications.role,
        appliedOn: applications.appliedOn,
        createdAt: reminders.createdAt,
      })
      .from(reminders)
      .innerJoin(applications, eq(applications.id, reminders.applicationId))
      .where(eq(applications.userId, user.id))
      .orderBy(desc(reminders.createdAt))
  }
}
