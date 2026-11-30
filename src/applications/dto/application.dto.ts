import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger'
import { Transform, Type } from 'class-transformer'
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator'
import { STATUSES, type Status } from '../../domain/applications.js'

/**
 * DTOs (data transfer objects) describe what the API accepts. The global ValidationPipe
 * (main.ts) checks every request body against these decorators and answers 400 with the list of
 * problems, before the controller runs. @ApiProperty feeds the Swagger docs at /docs.
 */

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value)

export class CreateApplicationDto {
  @ApiProperty({ example: 'Acme' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  company: string

  @ApiProperty({ example: 'Full-Stack Engineer' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  role: string

  @ApiPropertyOptional({ enum: STATUSES, default: 'Applied' })
  @IsOptional()
  @IsIn(STATUSES)
  status?: Status

  @ApiProperty({ example: '2026-11-30', description: 'YYYY-MM-DD' })
  @IsISO8601({ strict: true, strictSeparator: true })
  @MaxLength(10)
  appliedOn: string

  @ApiPropertyOptional({ example: 4500, nullable: true, description: 'Monthly, in USD; null when unknown' })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  salaryUsd?: number | null

  @ApiPropertyOptional({ example: 'LATAM' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  region?: string

  @ApiPropertyOptional({ example: 'https://example.com/jobs/1' })
  @IsOptional()
  @Transform(trim)
  @ValidateIf((_, value) => value !== '')
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  link?: string

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string
}

/**
 * Every field optional, same rules: PATCH sends only what changes. Plus the version the client
 * read, which is required: without it, two people editing at once silently overwrite each other.
 */
export class UpdateApplicationDto extends PartialType(CreateApplicationDto) {
  @ApiProperty({ example: 1, description: 'The `version` from the last read. 409 if the application changed since.' })
  @IsInt()
  @Min(1)
  version: number
}

/**
 * Fields the list can be sorted by. This is a whitelist: a column name can't be sent to SQL as a
 * parameter ($1), so anything outside this list is refused with 400 before it gets near a query.
 */
export const SORT_FIELDS = ['appliedOn', 'createdAt', 'updatedAt', 'company', 'role', 'status', 'salaryUsd'] as const
export type SortField = (typeof SORT_FIELDS)[number]
/** A sort value: the field name sorts ascending, a leading '-' sorts descending ("-appliedOn"). */
export type SortValue = SortField | `-${SortField}`
export const SORT_VALUES: SortValue[] = SORT_FIELDS.flatMap((field) => [field, `-${field}` as const])

export const DEFAULT_SORT: SortValue = '-appliedOn'
export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 100

export class ListApplicationsQuery {
  @ApiPropertyOptional({ enum: STATUSES })
  @IsOptional()
  @IsIn(STATUSES)
  status?: Status

  @ApiPropertyOptional({ example: 'acme', description: 'Case-insensitive search in company and role' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string

  @ApiPropertyOptional({ default: DEFAULT_LIMIT, minimum: 1, maximum: MAX_LIMIT })
  @IsOptional()
  @Type(() => Number) // everything in a query string is text: "20" has to become 20
  @IsInt()
  @Min(1)
  @Max(MAX_LIMIT) // nobody gets the whole table in one request
  limit?: number

  @ApiPropertyOptional({ default: 0, minimum: 0, description: 'How many items to skip' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number

  @ApiPropertyOptional({
    enum: SORT_VALUES,
    default: DEFAULT_SORT,
    description: "Field to sort by; a leading '-' sorts descending",
  })
  @IsOptional()
  @IsIn(SORT_VALUES)
  sort?: SortValue
}

/** The response shape, for the docs. It matches the `Application` type of the React app. */
export class ApplicationResponse {
  @ApiProperty({ format: 'uuid' }) id: string
  @ApiProperty() company: string
  @ApiProperty() role: string
  @ApiProperty({ enum: STATUSES }) status: Status
  @ApiProperty({ example: '2026-11-30' }) appliedOn: string
  @ApiProperty({ nullable: true, type: Number }) salaryUsd: number | null
  @ApiProperty() region: string
  @ApiProperty() link: string
  @ApiProperty() notes: string
  @ApiProperty({ example: 1, description: 'Goes up by 1 on every update; send it back in PATCH' }) version: number
  @ApiProperty({ example: '2026-11-30T14:24:34.036Z' }) createdAt: string
  @ApiProperty({ example: '2026-11-30T14:24:34.036Z' }) updatedAt: string
}

export class ApplicationEventResponse {
  @ApiProperty({ format: 'uuid' }) id: string
  @ApiProperty({ format: 'uuid' }) applicationId: string
  @ApiProperty({ enum: STATUSES, nullable: true, description: 'null for the initial status' })
  fromStatus: Status | null
  @ApiProperty({ enum: STATUSES }) toStatus: Status
  @ApiProperty({ example: '2026-11-30T14:24:34.036Z' }) createdAt: string
}

export class StatsResponse {
  @ApiProperty() total: number
  @ApiProperty({ example: { Wishlist: 1, Applied: 2, Interview: 1, Offer: 1, Rejected: 1 } })
  byStatus: Record<Status, number>
  @ApiProperty({ nullable: true, type: Number, example: 0.4, description: 'From 0 to 1' })
  interviewRate: number | null
}
