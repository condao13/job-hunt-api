import { ApiProperty } from '@nestjs/swagger'
import { Transform } from 'class-transformer'
import { IsInt, IsNotEmpty, IsString, Max, MaxLength, Min, ValidateIf } from 'class-validator'

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value)

export class ParseJobPostDto {
  @ApiProperty({ example: 'Acme is hiring a Senior Backend Engineer (Node.js), remote in LATAM, USD 5,000/month...' })
  @IsString()
  @IsNotEmpty()
  // Every character is paid for (input tokens) and adds latency. A long job post is ~10k characters.
  @MaxLength(20_000)
  text: string
}

/**
 * What the endpoint returns, and also the rules the LLM output must pass. The JSON schema sent
 * to the model fixes the shape, but it can't carry limits (no maxLength/minimum in structured
 * outputs), and a model can still return nonsense that fits the shape. So the output goes through
 * these validators like any other untrusted input.
 */
export class ParsedJobPost {
  @ApiProperty({ example: 'Acme', description: "Empty when the post doesn't say" })
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  company: string

  @ApiProperty({ example: 'Senior Backend Engineer' })
  @Transform(trim)
  @IsString()
  @MaxLength(120)
  role: string

  @ApiProperty({ example: 5000, nullable: true, type: Number, description: 'Monthly, in USD; null when not stated in USD' })
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(100_000) // above this, the model misread something (a yearly figure, a stock grant...)
  salaryUsd: number | null

  @ApiProperty({ example: 'LATAM' })
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  region: string
}
