import { Module } from '@nestjs/common'
import { ApplicationsController } from './applications.controller.js'
import { ApplicationsService } from './applications.service.js'

/** A module groups one feature: its controllers and the providers they need. */
@Module({
  controllers: [ApplicationsController],
  providers: [ApplicationsService],
})
export class ApplicationsModule {}
