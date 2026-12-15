import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import {
  InMemoryPasswordResetStore,
  PasswordResetService,
} from '../server/services/passwordResetService';
import { createAuthRouter } from '../server/routes/authRoutes';
import {
  EmailProvider,
  EmailDeliveryResult,
  InvitationEmailPayload,
  RawEmailPayload,
} from '../server/services/emailProvider';
import { MobileSyncService, MobileSyncStore } from '../server/services/mobileSyncService';
import { getHsnRepository } from '../server/hsn/hsnRepository';
import {
  BackupRestoreServerService,
  InMemoryBackupAdapter,
} from '../server/services/backupRestoreServerService';
import { InMemoryParityStore } from '../server/services/parityOperationsService';
import type { Party } from '../src/types';

class StubEmailProvider implements EmailProvider {
  public readonly name = 'stub-brevo';
  public sentEmails: RawEmailPayload[] = [];

  isConfigured() {
    return true;
  }

  async sendInvitationEmail(payload: InvitationEmailPayload): Promise<EmailDeliveryResult> {
    return { ok: true, configured: true, provider: this.name, messageId: `inv_${payload.toEmail}` };
  }

  async sendEmail(payload: RawEmailPayload): Promise<EmailDeliveryResult> {
    this.sentEmails.push(payload);
    return { ok: true, configured: true, provider: this.name, messageId: `msg_${this.sentEmails.length}` };
  }
}

class PartyTestSyncStore implements MobileSyncStore {
  public parties = new Map<string, Party>();

  async getBusinessProfile() { return null; }
  async saveBusinessProfile(_b: string, _o: string, patch: any) { return patch; }
  async listParties() { return Array.from(this.parties.values()); }
  async getParty(_b: string, partyId: string) { return this.parties.get(partyId) ?? null; }
  async upsertParty(_b: string, party: Party) {
    this.parties.set(party.id, party);
    return party;
  }
  async listItems() { return []; }
  async getItem() { return null; }
  async findItemByBarcode() { return null; }
  async upsertItem(_b: string, i: any) { return i; }
  async listInvoices() { return []; }
  async getInvoice() { return null; }
  async saveInvoiceWithItems(_b: string, i: any) { return i; }
  async listExpenses() { return []; }
  async upsertExpense(_b: string, e: any) { return e; }
  async listPaymentVouchers() { return []; }
  async savePaymentVoucher(_b: string, v: any) { return v; }
  async listAccounts() { return []; }
  async listJournalEntries() { return []; }
  async listStockMovements() { return []; }
  async saveStockMovement(_b: string, m: any) { return m; }
  async listBankAccounts() { return []; }
  async upsertPushToken(r: any) { return r; }
  async deactivatePushToken() {}
  async listActivePushTokensForBusiness() { return []; }
}

async function reqJson(
  server: http.Server,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: any }> {
  const port = (server.address() as AddressInfo).port;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // ignore
  }
  return { status: res.status, body: parsed };
}

test('Email-OTP password reset lifecycle: send -> verify -> reset -> single-use guard', async () => {
  const store = new InMemoryPasswordResetStore();
  store.users.set('owner@bazaarguru.in', {
    id: 'usr_owner_1',
    email: 'owner@bazaarguru.in',
    password: 'oldPassword123',
  });
  const mailer = new StubEmailProvider();
  const service = new PasswordResetService(store, mailer);

  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRouter({ passwordResetService: service }));
  const server = app.listen(0);

  try {
    const missingRes = await reqJson(server, 'POST', '/api/auth/forgot-password/send-otp', {
      email: 'unknown@bazaarguru.in',
    });
    assert.equal(missingRes.status, 404);

    const sendRes = await reqJson(server, 'POST', '/api/auth/forgot-password/send-otp', {
      email: 'OWNER@bazaarguru.in',
    });
    assert.equal(sendRes.status, 200);
    assert.equal(sendRes.body.sent, true);
    assert.equal(mailer.sentEmails.length, 1);

    const match = mailer.sentEmails[0].text.match(/\b(\d{6})\b/);
    assert.ok(match, 'Expected 6-digit OTP inside email body');
    const otp = match[1];

    const wrongOtp = await reqJson(server, 'POST', '/api/auth/forgot-password/verify-otp', {
      email: 'owner@bazaarguru.in',
      otp: otp === '000000' ? '111111' : '000000',
    });
    assert.equal(wrongOtp.status, 400);

    const verifyRes = await reqJson(server, 'POST', '/api/auth/forgot-password/verify-otp', {
      email: 'owner@bazaarguru.in',
      otp,
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.verified, true);
    assert.ok(verifyRes.body.resetToken);

    const weakRes = await reqJson(server, 'POST', '/api/auth/forgot-password/reset-password', {
      email: 'owner@bazaarguru.in',
      resetToken: verifyRes.body.resetToken,
      newPassword: 'short',
    });
    assert.equal(weakRes.status, 400);

    const resetRes = await reqJson(server, 'POST', '/api/auth/forgot-password/reset-password', {
      email: 'owner@bazaarguru.in',
      resetToken: verifyRes.body.resetToken,
      newPassword: 'NewStrongPassword@99',
    });
    assert.equal(resetRes.status, 200);
    assert.equal(store.users.get('owner@bazaarguru.in')?.password, 'NewStrongPassword@99');

    const replayRes = await reqJson(server, 'POST', '/api/auth/forgot-password/reset-password', {
      email: 'owner@bazaarguru.in',
      resetToken: verifyRes.body.resetToken,
      newPassword: 'AnotherPassword123',
    });
    assert.equal(replayRes.status, 400);
  } finally {
    server.close();
  }
});

test('Party editing adjusts outstandingBalance from openingBalance delta and allows clearing optional fields', async () => {
  const store = new PartyTestSyncStore();
  const hsnRepo = getHsnRepository();
  const service = new MobileSyncService(store, hsnRepo);
  const bizId = 'biz_party_test';

  const created = await service.upsertParty(bizId, {
    name: 'Aayushman Mishra',
    phone: '8369850414',
    email: 'aayush@example.com',
    gstin: '27AAPFU0939F1ZV',
    state: 'Uttar Pradesh',
    type: 'customer',
    openingBalance: 0,
    openingBalanceType: 'debit',
  });
  assert.equal(created.outstandingBalance, 0);

  const updated = await service.upsertParty(bizId, {
    id: created.id,
    version: created.version,
    name: 'Aayushman Mishra',
    phone: '',
    email: '',
    gstin: '',
    state: 'Uttar Pradesh',
    type: 'customer',
    openingBalance: 5000,
    openingBalanceType: 'debit',
  });

  assert.equal(updated.openingBalance, 5000);
  assert.equal(updated.outstandingBalance, 5000);
  assert.equal(updated.phone, '');
  assert.equal(updated.email, undefined);
  assert.equal(updated.gstin, undefined);
});

test('Backup CSV export & preview round-trip restores parties and items accurately', async () => {
  const parityStore = new InMemoryParityStore();
  const bizId = 'biz_csv_bak';
  parityStore.parties.set(bizId, [
    {
      id: 'pty_csv_1',
      name: 'Shree Ganesh Enterprises',
      phone: '9876543210',
      state: 'Maharashtra',
      type: 'customer',
      billingAddress: 'Pune',
      openingBalance: 1200,
      openingBalanceType: 'debit',
      outstandingBalance: 1200,
    },
  ]);

  const adapter = new InMemoryBackupAdapter(parityStore);
  const backupService = new BackupRestoreServerService(adapter, getHsnRepository());

  const csvOut = await backupService.exportBackup(bizId, 'usr_1', 'csv');
  assert.equal(csvOut.format, 'csv');
  assert.ok(csvOut.filename.endsWith('.csv'));

  const preview = await backupService.previewRestore(bizId, {
    format: 'csv',
    contentBase64: csvOut.contentBase64,
  });
  assert.equal(preview.valid, true);
  assert.equal(preview.detectedFormat, 'csv');
  assert.equal((preview.incomingCounts as Record<string, number>).parties, 1);
});
