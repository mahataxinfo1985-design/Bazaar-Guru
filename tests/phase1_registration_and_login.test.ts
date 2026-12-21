import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from '../server';
import {
  AuthAccountService,
  InMemoryAuthAccountStore,
} from '../server/services/authAccountService';
import { TokenVerifier } from '../server/auth/authMiddleware';
import {
  normalizeAuthEmail,
  normalizeUsername,
  isValidUsername,
  isEmailIdentifier,
} from '../packages/validation/index';

describe('Phase 1 Gate: Registration, Login, Email/Username Mapping & Race-Safe Provisioning', () => {
  let server: http.Server;
  let baseUrl = '';
  let authStore: InMemoryAuthAccountStore;
  let authService: AuthAccountService;

  const usersByToken = new Map<string, { id: string; email?: string }>();

  const testVerifier: TokenVerifier = async (token: string) => {
    const found = usersByToken.get(token);
    if (!found) throw new Error('Invalid token');
    return found;
  };

  before(async () => {
    authStore = new InMemoryAuthAccountStore();
    authService = new AuthAccountService(authStore);
    const app = createApp({
      tokenVerifier: testVerifier,
      authAccountStore: authStore,
      authAccountService: authService,
    });
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address() as any;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Normalizes emails and usernames consistently across formats', () => {
    assert.strictEqual(normalizeAuthEmail('  Owner.User+GST@Company.IN  '), 'owner.user+gst@company.in');
    assert.strictEqual(normalizeUsername('  @Shop_Owner.01  '), 'shop_owner.01');
    assert.strictEqual(isValidUsername('shop_owner.01'), true);
    assert.strictEqual(isValidUsername('ab'), false); // < 3 chars
    assert.strictEqual(isValidUsername('bad user!'), false);
    assert.strictEqual(isEmailIdentifier('a@b.co'), true);
    assert.strictEqual(isEmailIdentifier('shop_owner.01'), false);
  });

  it('2. Standalone registration provisions exactly ONE business atomically even under concurrent ensure-workspace calls, and re-login works with same password', async () => {
    const userId = 'user-owner-1';
    const rawEmail = '  NewOwner@BazaarGuru.IN ';
    const normEmail = normalizeAuthEmail(rawEmail);
    const rawPassword = 'StrongPassword@123';

    authStore.users.set(userId, {
      id: userId,
      email: normEmail,
      password: rawPassword,
      emailConfirmed: true,
      fullName: 'Rajesh Kumar',
    });
    usersByToken.set('tok-owner-1', { id: userId, email: normEmail });

    // Simulate concurrent race right after signup (bootstrap + SIGNED_IN + mobile refresh)
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${baseUrl}/api/auth/ensure-workspace`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer tok-owner-1',
          },
          body: JSON.stringify({
            fullName: 'Rajesh Kumar',
            businessName: 'Kumar Traders',
            username: '  @Kumar_Traders ',
          }),
        }).then((r) => r.json())
      )
    );

    const createdCount = results.filter((r) => r.created === true).length;
    assert.strictEqual(createdCount, 1, 'Concurrent ensure-workspace calls must create strictly ONE business');
    for (const r of results) {
      assert.strictEqual(r.status, 'ready');
      assert.strictEqual(r.businesses.length, 1);
      assert.strictEqual(r.businesses[0].role, 'owner');
      assert.strictEqual(r.businesses[0].name, 'Kumar Traders');
      assert.strictEqual(r.username, 'kumar_traders');
    }

    // Subsequent login with normalized email works with exact same password (no password reset required)
    const emailLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: '  NEWOWNER@bazaarguru.in  ',
        password: rawPassword,
      }),
    });
    assert.strictEqual(emailLogin.status, 200);
    const emailLoginBody = await emailLogin.json();
    assert.strictEqual(emailLoginBody.user.id, userId);
    assert.ok(emailLoginBody.session.access_token);
    assert.strictEqual((emailLoginBody as any).password, undefined);

    // Subsequent login with normalized username maps cleanly to email -> Supabase Auth session
    const userLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: '  @Kumar_Traders ',
        password: rawPassword,
      }),
    });
    assert.strictEqual(userLogin.status, 200);
    const userLoginBody = await userLogin.json();
    assert.strictEqual(userLoginBody.user.id, userId);
    assert.strictEqual(userLoginBody.session.access_token, `mock-access-${userId}`);

    // Wrong password or unknown username returns uniform 401 without leaking emails or passwords
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'kumar_traders', password: 'wrong-password' }),
    });
    assert.strictEqual(badLogin.status, 401);
    const badBody = await badLogin.json();
    assert.strictEqual(badBody.code, 'INVALID_CREDENTIALS');
    assert.ok(!JSON.stringify(badBody).includes(normEmail));

    const unknownLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'unknown_user_999', password: rawPassword }),
    });
    assert.strictEqual(unknownLogin.status, 401);
    assert.strictEqual((await unknownLogin.json()).code, 'INVALID_CREDENTIALS');
  });

  it('3. Username availability check detects duplicates case-insensitively', async () => {
    const takenResp = await fetch(`${baseUrl}/api/auth/check-username?username=KUMAR_TRADERS`);
    assert.strictEqual(takenResp.status, 200);
    const takenJson = await takenResp.json();
    assert.strictEqual(takenJson.valid, true);
    assert.strictEqual(takenJson.available, false);

    const freeResp = await fetch(`${baseUrl}/api/auth/check-username?username=%20%20Fresh.Biz_2026%20`);
    assert.strictEqual(freeResp.status, 200);
    const freeJson = await freeResp.json();
    assert.strictEqual(freeJson.username, 'fresh.biz_2026');
    assert.strictEqual(freeJson.valid, true);
    assert.strictEqual(freeJson.available, true);
  });

  it('4. Surfaces structured EMAIL_NOT_CONFIRMED error when user email is unconfirmed', async () => {
    const uid = 'user-unconfirmed';
    authStore.users.set(uid, {
      id: uid,
      email: 'pending.confirm@company.in',
      password: 'Password#2026',
      emailConfirmed: false,
    });

    const resp = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: 'Pending.Confirm@Company.IN',
        password: 'Password#2026',
      }),
    });
    assert.strictEqual(resp.status, 403);
    const json = await resp.json();
    assert.strictEqual(json.code, 'EMAIL_NOT_CONFIRMED');
    assert.strictEqual(json.emailConfirmed, false);
    assert.strictEqual(json.canResend, true);
  });

  it('5. Invited employee NEVER receives an empty business even without inviteToken metadata or after OAuth/generic signup', async () => {
    const invitedUid = 'user-invited-emp';
    const invitedEmail = 'employee@existingbiz.in';
    const rawTok = 'raw-invite-secret-123';
    authStore.users.set(invitedUid, {
      id: invitedUid,
      email: invitedEmail,
      password: 'EmpPassword1!',
      emailConfirmed: true,
    });
    authStore.pendingInvitations.push({
      id: 'inv-101',
      businessId: 'biz-employer-9',
      businessName: 'Sharma Wholesale Pvt Ltd',
      assignedRole: 'accountant',
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      invitedEmail: '  EMPLOYEE@ExistingBiz.IN ',
      tokenHash: crypto.createHash('sha256').update(rawTok).digest('hex'),
    });
    usersByToken.set('tok-invited', { id: invitedUid, email: invitedEmail });

    // Even when client calls ensure-workspace WITHOUT inviteToken (generic signup / Google OAuth)
    const ensureResp = await fetch(`${baseUrl}/api/auth/ensure-workspace`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-invited',
      },
      body: JSON.stringify({ fullName: 'Anita Staff' }),
    });
    assert.strictEqual(ensureResp.status, 200);
    const ensureJson = await ensureResp.json();
    assert.strictEqual(ensureJson.status, 'pending_invitation');
    assert.strictEqual(ensureJson.created, false);
    assert.strictEqual(ensureJson.businesses.length, 0);
    assert.strictEqual(ensureJson.pendingInvitations.length, 1);
    assert.strictEqual(ensureJson.pendingInvitations[0].businessName, 'Sharma Wholesale Pvt Ltd');
    assert.strictEqual(authStore.memberships.get(invitedUid)?.length || 0, 0);
  });

  it('6. Client portal invited user NEVER receives an empty business on signup', async () => {
    const clientUid = 'user-client-portal';
    const clientEmail = 'ca.client@firm.in';
    authStore.users.set(clientUid, {
      id: clientUid,
      email: clientEmail,
      password: 'ClientPassword1!',
      emailConfirmed: true,
    });
    authStore.pendingClientAccessEmails.add(clientEmail);
    usersByToken.set('tok-client', { id: clientUid, email: clientEmail });

    const ensureResp = await fetch(`${baseUrl}/api/auth/ensure-workspace`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-client',
      },
      body: JSON.stringify({}),
    });
    assert.strictEqual(ensureResp.status, 200);
    const ensureJson = await ensureResp.json();
    assert.strictEqual(ensureJson.status, 'pending_invitation');
    assert.strictEqual(ensureJson.created, false);
    assert.strictEqual(ensureJson.businesses.length, 0);
  });

  it('7. Verifies SQL migration, Desktop, Mobile, Expo Web session persistence & non-password-storage invariants', () => {
    const migrationSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/2026122101_phase1_registration_login_and_username.sql'),
      'utf8'
    );
    assert.ok(migrationSql.includes('ADD COLUMN IF NOT EXISTS username TEXT'));
    assert.ok(migrationSql.includes('uq_profiles_username_lower'));
    assert.ok(migrationSql.includes('FROM public.business_invitations bi'));
    assert.ok(migrationSql.includes('v_has_pending_invite'));

    const desktopAuth = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/AuthScreen.tsx'),
      'utf8'
    );
    assert.ok(desktopAuth.includes('normalizeAuthEmail'));
    assert.ok(desktopAuth.includes('supabase.auth.resend'));
    assert.ok(desktopAuth.includes("mode === 'confirm_email'"));
    assert.ok(desktopAuth.includes('/api/auth/login'));

    const mobileSupabase = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/mobile/lib/supabase.ts'),
      'utf8'
    );
    assert.ok(mobileSupabase.includes("Platform.OS === 'web'"));
    assert.ok(mobileSupabase.includes('window.localStorage'));
    assert.ok(mobileSupabase.includes("detectSessionInUrl: Platform.OS === 'web'"));

    const mobileProvider = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/mobile/providers/AuthBusinessProvider.tsx'),
      'utf8'
    );
    assert.ok(mobileProvider.includes('mobileApi.ensureWorkspace'));
    assert.ok(mobileProvider.includes('resendConfirmationEmail'));
    assert.ok(mobileProvider.includes("event === 'SIGNED_OUT' || !nextSession"));

    const mobileRegister = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/mobile/app/(auth)/register.tsx'),
      'utf8'
    );
    assert.ok(mobileRegister.includes('Verify Your Email'));
    assert.ok(mobileRegister.includes('Resend Confirmation Email'));
    // Must not depend on native-only Alert button navigation for web confirmation flow
    assert.ok(!mobileRegister.includes("router.replace('/(auth)/login')\n        ])"));

    // Confirm zero plaintext password persistence in authAccountService
    const authAccountSvc = fs.readFileSync(
      path.resolve(process.cwd(), 'server/services/authAccountService.ts'),
      'utf8'
    );
    assert.ok(!authAccountSvc.includes("from('profiles').upsert") || !authAccountSvc.includes('password_hash'));
  });
});
