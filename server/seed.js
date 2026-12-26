import { Auth, hashPassword } from './auth.js';
import { ApiError } from './errors.js';

/** Demonstration accounts. ADMIN_PASSWORD, when set, replaces the published admin password. */
export const DEMO = {
  passenger: {
    name: 'Demo Passenger',
    email: 'demo@railsetu.test',
    password: 'Demo@1234',
    phone: '9800000000',
  },
  admin: { name: 'Station Master', email: 'admin@railsetu.test', password: 'Admin@1234', role: 'admin' },
};

export const adminIsPublic = () => !process.env.ADMIN_PASSWORD;

export async function seedAccounts(db) {
  const auth = new Auth(db);
  const secret = process.env.ADMIN_PASSWORD;
  for (const account of [DEMO.passenger, { ...DEMO.admin, password: secret || DEMO.admin.password }]) {
    try {
      await auth.createUser(account);
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'EMAIL_TAKEN')) throw e;
    }
  }
  if (secret)
    await db.query('UPDATE ~users SET password_hash = $2 WHERE email = $1', [
      DEMO.admin.email,
      await hashPassword(secret),
    ]);
}
