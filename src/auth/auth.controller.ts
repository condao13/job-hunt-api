import { Body, Controller, HttpCode, Post } from '@nestjs/common'
import { ApiConflictResponse, ApiCreatedResponse, ApiOkResponse, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger'
import { AuthService } from './auth.service.js'
import { LoginDto, RegisterDto, TokenResponse } from './dto/auth.dto.js'
import { Public } from './public.decorator.js'

@ApiTags('auth')
@Public()
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('register')
  @ApiCreatedResponse({ type: TokenResponse, description: 'Account created; already logged in' })
  @ApiConflictResponse({ description: 'Email already registered' })
  register(@Body() body: RegisterDto) {
    return this.auth.register(body)
  }

  @Post('login')
  @HttpCode(200) // POST defaults to 201, but logging in doesn't create a resource
  @ApiOkResponse({ type: TokenResponse })
  @ApiUnauthorizedResponse({ description: 'Wrong email or password' })
  login(@Body() body: LoginDto) {
    return this.auth.login(body)
  }
}
