import { ApiError } from './errors.js';

/** Fixed one-minute windows counted in the database, so the limit holds across server instances. */
export async function rateLimit(db, bucket, limit) {
  const { row } = await db.query(
    `INSERT INTO ~rate_limits (bucket, window_start) VALUES ($1, date_trunc('minute', now()))
     ON CONFLICT (bucket, window_start) DO UPDATE SET hits = ~rate_limits.hits + 1
     RETURNING hits, ceil(60 - extract(second FROM now()))::int AS retry_after`,
    [bucket],
  );
  if (row.hits > limit)
    throw new ApiError('RATE_LIMITED', `Too many requests. Try again in ${row.retry_after}s.`, 429, {
      retryAfter: row.retry_after,
    });
}
