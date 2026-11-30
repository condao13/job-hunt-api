import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common'
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger'
import type { Response } from 'express'
import { type AuthUser, CurrentUser } from '../auth/current-user.decorator.js'
import { ApplicationsService } from './applications.service.js'
import {
  ApplicationEventResponse,
  ApplicationResponse,
  CreateApplicationDto,
  ListApplicationsQuery,
  StatsResponse,
  UpdateApplicationDto,
} from './dto/application.dto.js'

/**
 * REST resource /applications. The controller maps HTTP to the service and nothing else:
 * validation happens before (ValidationPipe), errors after (Nest turns NotFoundException
 * into a 404 JSON response).
 */
@ApiTags('applications')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing, invalid or expired token' })
@Controller('applications')
export class ApplicationsController {
  constructor(private readonly service: ApplicationsService) {}

  @Get()
  @ApiOkResponse({
    type: [ApplicationResponse],
    headers: {
      'X-Total-Count': {
        description: 'How many applications match the filter, ignoring limit and offset',
        schema: { type: 'integer' },
      },
    },
  })
  async list(
    @CurrentUser() user: AuthUser,
    @Query() query: ListApplicationsQuery,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { items, total } = await this.service.list(user.id, query)
    // passthrough: true lets us set a header and still return the body the normal Nest way.
    res.setHeader('X-Total-Count', String(total))
    return items
  }

  // Declared before ':id' so "stats" is never read as an id.
  @Get('stats')
  @ApiOkResponse({ type: StatsResponse })
  stats(@CurrentUser() user: AuthUser) {
    return this.service.stats(user.id)
  }

  @Get(':id')
  @ApiOkResponse({ type: ApplicationResponse })
  @ApiNotFoundResponse()
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(user.id, id)
  }

  @Get(':id/history')
  @ApiOkResponse({ type: [ApplicationEventResponse], description: 'Status changes, oldest first' })
  @ApiNotFoundResponse()
  history(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.history(user.id, id)
  }

  @Post()
  @ApiCreatedResponse({ type: ApplicationResponse })
  create(@CurrentUser() user: AuthUser, @Body() body: CreateApplicationDto) {
    return this.service.create(user.id, body)
  }

  @Patch(':id')
  @ApiOkResponse({ type: ApplicationResponse })
  @ApiNotFoundResponse()
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateApplicationDto) {
    return this.service.update(user.id, id, body)
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiNotFoundResponse()
  remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.remove(user.id, id)
  }
}
