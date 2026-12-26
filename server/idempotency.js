import { ApiError, busy, invalid } from './errors.js';
import { sha256 } from './auth.js';

/** Describes one logical request. Returns null when the client sent no key. */
export function idempotent(userId, operation, key, request) {
  if (key === undefined || key === null) return null;
  if (typeof key !== 'string' || !/^[\w.:-]{1,80}$/.test(key)) throw invalid('Invalid Idempotency-Key');
  return { userId, operation, key, hash: sha256(JSON.stringify(request)) };
}

/**
 * Claim the key inside the caller's transaction. A concurrent duplicate waits here on the primary
 * key until the first request commits (then replays its response) or rolls back (then runs itself).
 * @returns the stored response if this request already completed, otherwise null
 */
export async function claimKey(t, idem) {
  if (!idem) return null;
  const params = [idem.userId, idem.operation, idem.key];
  const claimed = await t.query(
    `INSERT INTO ~idempotency_keys (user_id, operation, key, request_hash) VALUES ($1, $2, $3, $4)
     ON CONFLICT DO NOTHING RETURNING key`,
    [...params, idem.hash],
  );
  if (claimed.row) return null;
  const { row } = await t.query(
    'SELECT request_hash, response FROM ~idempotency_keys WHERE user_id = $1 AND operation = $2 AND key = $3',
    params,
  );
  if (!row?.response) throw busy();
  if (row.request_hash !== idem.hash)
    throw new ApiError(
      'IDEMPOTENCY_MISMATCH',
      'This Idempotency-Key was already used for a different request',
      422,
    );
  return { ...row.response, _replayed: true };
}

export async function storeResponse(t, idem, response) {
  if (!idem) return;
  await t.query(
    'UPDATE ~idempotency_keys SET response = $4 WHERE user_id = $1 AND operation = $2 AND key = $3',
    [idem.userId, idem.operation, idem.key, JSON.stringify(response)],
  );
}

export async function releaseKey(t, idem) {
  if (!idem) return;
  await t.query('DELETE FROM ~idempotency_keys WHERE user_id = $1 AND operation = $2 AND key = $3', [
    idem.userId,
    idem.operation,
    idem.key,
  ]);
}
