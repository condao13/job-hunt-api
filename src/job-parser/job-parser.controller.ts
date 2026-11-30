import { Body, Controller, HttpCode, Post } from '@nestjs/common'
import {
  ApiBadGatewayResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger'
import { ParsedJobPost, ParseJobPostDto } from './dto/parse.dto.js'
import { JobParserService } from './job-parser.service.js'

@ApiTags('applications')
@ApiBearerAuth() // logged-in users only: every call costs money
@Controller('applications')
export class JobParserController {
  constructor(private readonly parser: JobParserService) {}

  /** Reads a pasted job post and suggests the form fields. Saves nothing. */
  @Post('parse')
  @HttpCode(200) // nothing is created
  @ApiOkResponse({ type: ParsedJobPost })
  @ApiBadGatewayResponse({ description: 'The model answered with something unusable' })
  @ApiServiceUnavailableResponse({ description: 'Not configured, timed out, or the provider is down' })
  parse(@Body() body: ParseJobPostDto) {
    return this.parser.parse(body.text)
  }
}
