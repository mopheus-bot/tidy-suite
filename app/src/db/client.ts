/**
 * Drizzle D1 client factory.
 * Pattern: each request gets a fresh Drizzle client bound to the request's D1 instance.
 */
import { drizzle } from 'drizzle-orm/d1';
import * as schema from './schema';

export type Db = ReturnType<typeof getDb>;

export function getDb(d1: D1Database) {
  return drizzle(d1, { schema, logger: false });
}

export { schema };
