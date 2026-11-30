import { Module } from '@nestjs/common'
import { AnthropicClient } from './anthropic.client.js'
import { JobParserController } from './job-parser.controller.js'
import { JobParserService } from './job-parser.service.js'
import { LLM_CLIENT } from './llm-client.js'

@Module({
  controllers: [JobParserController],
  providers: [
    JobParserService,
    // The service asks for LLM_CLIENT, not for AnthropicClient. Tests override this one line.
    { provide: LLM_CLIENT, useClass: AnthropicClient },
  ],
})
export class JobParserModule {}
