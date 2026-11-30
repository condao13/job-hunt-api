import swc from 'unplugin-swc'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Vitest's default transformer (esbuild) does not emit decorator metadata, which NestJS needs
  // for dependency injection. SWC does.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    // The e2e tests share one database: run test files one after another.
    fileParallelism: false,
    env: {
      QUEUE_POLLING_SECONDS: '0.5', // workers check for due jobs quickly in tests
      LOG_LEVEL: 'silent', // the observability tests capture logs on purpose
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/jobhunt_test',
    },
  },
})
