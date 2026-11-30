import { ApiProperty } from '@nestjs/swagger'
import { Transform } from 'class-transformer'
import { IsEmail, IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator'

// "Ana@Example.com " and "ana@example.com" are the same account.
const normalizeEmail = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value)

export class RegisterDto {
  @ApiProperty({ example: 'ana@example.com' })
  @Transform(normalizeEmail)
  @IsEmail()
  @MaxLength(254)
  email: string

  @ApiProperty({ example: 'correct horse battery staple', minLength: 8 })
  @IsString()
  @MinLength(8)
  // An upper limit too: hashing is deliberately slow, and a 1 MB "password" would make it slower.
  @MaxLength(128)
  password: string
}

export class LoginDto {
  @ApiProperty({ example: 'ana@example.com' })
  @Transform(normalizeEmail)
  @IsEmail()
  @MaxLength(254)
  email: string

  // No length rules here: login only checks against the stored hash.
  @ApiProperty({ example: 'correct horse battery staple' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password: string
}

export class UserResponse {
  @ApiProperty({ format: 'uuid' }) id: string
  @ApiProperty() email: string
}

export class TokenResponse {
  @ApiProperty({ description: 'Send as `Authorization: Bearer <accessToken>`' }) accessToken: string
  @ApiProperty({ example: 'Bearer' }) tokenType: 'Bearer'
  @ApiProperty({ example: 3600, description: 'Seconds until the token expires' }) expiresIn: number
  @ApiProperty() user: UserResponse
}
