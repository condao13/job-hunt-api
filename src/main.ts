import 'reflect-metadata'
import { type INestApplication, ValidationPipe } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger'
import { Logger } from 'nestjs-pino'
import { AppModule } from './app.module.js'
import { config } from './config.js'
import { MetricsService } from './observability/metrics.service.js'

/** Everything an app needs besides its modules. Tests call this too, so they run the same setup. */
export function configureApp(app: INestApplication) {
  // Nest's own messages (startup, errors) go through pino too, as JSON with the request id.
  app.useLogger(app.get(Logger))
  app.use(app.get(MetricsService).middleware())
  app.enableCors({
    origin: config.corsOrigins,
    // Browsers hide non-standard response headers from JavaScript unless the server lists them here.
    // Without this, the React app would get the list but read X-Total-Count as null.
    // X-Request-Id lets the front end show "error id 3f2a..." that matches the server logs.
    exposedHeaders: ['X-Total-Count', 'X-Request-Id'],
  })
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true, // drop properties the DTO does not declare
      forbidNonWhitelisted: true, // ...and answer 400 if someone sends them
      transform: true, // turn the plain JSON into DTO instances (runs @Transform)
    }),
  )
  app.enableShutdownHooks() // close the database pool on SIGTERM (docker stop, deploys)
}

export function setupSwagger(app: INestApplication) {
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Job Hunt API')
      .setDescription('REST API for the Job Hunt Tracker: job applications, their status and stats.')
      .setVersion('1.0')
      // Adds the "Authorize" button: paste the accessToken from /auth/login and every call sends it.
      .addBearerAuth()
      .build(),
  )
  SwaggerModule.setup('docs', app, document)
}

async function bootstrap() {
  // bufferLogs: hold startup messages until the pino logger is ready, so they're JSON too.
  const app = await NestFactory.create(AppModule, { bufferLogs: true })
  configureApp(app)
  setupSwagger(app)
  await app.listen(config.port)
  app.get(Logger).log(`Job Hunt API on http://localhost:${config.port} (docs at /docs)`)
}

// Only start the server when this file is the entry point (not when a test imports it).
if (process.env.NODE_ENV !== 'test') {
  void bootstrap()
}
