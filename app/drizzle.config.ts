/**
 * Drizzle Kit config for generating SQL migrations from the schema.
 * Usage: pnpm db:generate
 */
import type { Config } from 'drizzle-kit';

export default {
  schema: './src/db/schema.ts',
  out: './migrations',
  dialect: 'sqlite',
  driver: 'd1-http',
  verbose: true,
  strict: true,
} satisfies Config;
