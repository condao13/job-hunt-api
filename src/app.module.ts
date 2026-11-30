import { Module } from '@nestjs/common'
import { ApplicationsModule } from './applications/applications.module.js'
import { AuthModule } from './auth/auth.module.js'
import { DatabaseModule } from './db/database.module.js'
import { HealthController } from './health/health.controller.js'
import { JobParserModule } from './job-parser/job-parser.module.js'
import { loggerModule } from './observability/logging.js'
import { ObservabilityModule } from './observability/observability.module.js'
import { QueueModule } from './queue/queue.module.js'
import { RemindersModule } from './reminders/reminders.module.js'

@Module({
  imports: [loggerModule, ObservabilityModule, DatabaseModule, QueueModule, AuthModule, ApplicationsModule, JobParserModule, RemindersModule],
  controllers: [HealthController],
})
export class AppModule {}
