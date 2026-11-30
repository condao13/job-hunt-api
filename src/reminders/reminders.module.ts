import { Module } from '@nestjs/common'
import { FollowUpWorker } from './follow-up.worker.js'
import { RemindersController } from './reminders.controller.js'

@Module({
  controllers: [RemindersController],
  providers: [FollowUpWorker],
})
export class RemindersModule {}
