/** Accounts, password hashing and sessions. */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ApiError, forbidden, invalid } from './errors.js';

const scryptAsync = promisify(scrypt);
const SESSION_HOURS = 12;

export const id = (prefix, bytes = 6) => prefix + randomBytes(bytes).toString('hex');
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 32);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  const [, salt, key] = stored.split('$');
  const actual = await scryptAsync(password, Buffer.from(salt, 'base64'), 32);
  return timingSafeEqual(actual, Buffer.from(key, 'base64'));
}

// Verified against when the email is unknown, so response time does not reveal which accounts exist.
const decoyHash = hashPassword(randomBytes(12).toString('hex'));

const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  phone: u.phone,
  role: u.role,
  disabled: u.disabled,
  createdAt: u.created_at,
});

export class Auth {
  constructor(db) {
    this.db = db;
  }

  async createUser({ name, email, password, phone = '', role = 'passenger' }) {
    name = String(name ?? '').trim();
    email = String(email ?? '')
      .trim()
      .toLowerCase();
    password = String(password ?? '');
    phone = String(phone ?? '').trim();
    if (name.length < 2 || name.length > 60) throw invalid('Enter your full name');
    if (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw invalid('Enter a valid email address');
    if (password.length < 8 || password.length > 128 || !/\d/.test(password) || !/[A-Za-z]/.test(password))
      throw invalid('Password must be 8+ characters with letters and numbers');
    if (phone && !/^\d{10}$/.test(phone)) throw invalid('Enter a valid 10-digit mobile number');
    const { row } = await this.db.query(
      `INSERT INTO ~users (id, name, email, phone, role, password_hash) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (email) DO NOTHING RETURNING *`,
      [id('U'), name, email, phone, role, await hashPassword(password)],
    );
    if (!row) throw new ApiError('EMAIL_TAKEN', 'An account with this email already exists', 409);
    return publicUser(row);
  }

  async login(email, password) {
    const { row } = await this.db.query('SELECT * FROM ~users WHERE email = $1', [
      String(email ?? '')
        .trim()
        .toLowerCase(),
    ]);
    const ok = await verifyPassword(
      String(password ?? '').slice(0, 128),
      row?.password_hash ?? (await decoyHash),
    );
    if (!row || !ok) throw new ApiError('INVALID_CREDENTIALS', 'Incorrect email or password', 401);
    if (row.disabled) throw forbidden('This account has been disabled');
    return publicUser(row);
  }

  /** @returns the raw token; only its hash is stored */
  async startSession(userId) {
    const token = randomBytes(32).toString('base64url');
    await this.db.query(
      `INSERT INTO ~sessions (token_hash, user_id, expires_at)
       VALUES ($1, $2, now() + make_interval(hours => $3))`,
      [sha256(token), userId, SESSION_HOURS],
    );
    return token;
  }

  async endSession(token) {
    if (token) await this.db.query('DELETE FROM ~sessions WHERE token_hash = $1', [sha256(token)]);
  }

  /** Role and disabled state are read on every request, so changes apply immediately. */
  async authenticate(token) {
    if (!token) throw new ApiError('UNAUTHORIZED', 'Please sign in to continue', 401);
    const { row } = await this.db.query(
      `SELECT u.* FROM ~sessions s JOIN ~users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT u.disabled`,
      [sha256(token)],
    );
    if (!row) throw new ApiError('UNAUTHORIZED', 'Your session has expired. Please sign in again.', 401);
    return publicUser(row);
  }

  async listUsers() {
    const { rows } = await this.db.query(
      `SELECT u.*, (SELECT count(*) FROM ~bookings b WHERE b.user_id = u.id) AS bookings
       FROM ~users u ORDER BY u.created_at LIMIT 500`,
    );
    return rows.map((r) => ({ ...publicUser(r), bookings: r.bookings }));
  }

  async updateUser(admin, userId, { disabled, role }) {
    if (userId === admin.id)
      throw new ApiError('NOT_ALLOWED', 'You cannot change your own account here', 422);
    if (disabled !== undefined && typeof disabled !== 'boolean')
      throw invalid('disabled must be true or false');
    if (role !== undefined && !['admin', 'passenger'].includes(role)) throw invalid('Unknown role');
    const { row } = await this.db.query(
      `UPDATE ~users SET disabled = coalesce($2, disabled), role = coalesce($3, role) WHERE id = $1 RETURNING *`,
      [userId, disabled ?? null, role ?? null],
    );
    if (!row) throw new ApiError('NOT_FOUND', 'User not found', 404);
    return publicUser(row);
  }
}
