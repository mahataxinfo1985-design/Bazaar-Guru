import { supabase } from '../../lib/supabase';
import { initializeLocalDatabase, idbPut } from './idb';
import {
  bulkRestoreToCloud,
  fetchProfile,
  fetchParties,
  fetchItems,
  fetchInvoices,
  fetchExpenses,
} from '../../lib/db';

export interface MigrationSummary {
  success: boolean;
  message: string;
  pushed: {
    parties: number;
    items: number;
    invoices: number;
    expenses: number;
    accounts: number;
    journals: number;
    vouchers: number;
    bankAccounts: number;
    fundTransfers: number;
    cheques: number;
  };
  errors: string[];
}

/**
 * Pushes all business records to the authenticated Supabase cloud tenant using chunked batch upserts.
 */
export async function pushLocalDataToCloud(
  explicitData?: any,
  mode: 'empty_business' | 'safe_merge' = 'empty_business'
): Promise<MigrationSummary> {
  const summary: MigrationSummary = {
    success: false,
    message: '',
    pushed: {
      parties: 0,
      items: 0,
      invoices: 0,
      expenses: 0,
      accounts: 0,
      journals: 0,
      vouchers: 0,
      bankAccounts: 0,
      fundTransfers: 0,
      cheques: 0,
    },
    errors: [],
  };

  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user) {
      summary.errors.push('Authentication required. Please sign in to save restored records to the cloud.');
      summary.message = 'Not authenticated';
      return summary;
    }

    const userId = session.user.id;
    const dataset = explicitData || (await initializeLocalDatabase());
    const batchResult = await bulkRestoreToCloud(dataset, userId, mode);

    summary.pushed.parties = batchResult.syncedCounts.parties || 0;
    summary.pushed.items = batchResult.syncedCounts.items || 0;
    summary.pushed.invoices = batchResult.syncedCounts.invoices || 0;
    summary.pushed.expenses = batchResult.syncedCounts.expenses || 0;
    summary.pushed.accounts = batchResult.syncedCounts.accounts || 0;
    summary.pushed.journals = batchResult.syncedCounts.journalEntries || 0;
    summary.pushed.vouchers = batchResult.syncedCounts.paymentVouchers || 0;
    summary.pushed.bankAccounts = batchResult.syncedCounts.bankAccounts || 0;
    summary.errors = batchResult.errors;
    summary.success = batchResult.success;
    summary.message = batchResult.success
      ? 'All business data successfully synchronized with Cloud database!'
      : `Cloud restore completed with errors: ${batchResult.errors[0] || 'Unknown error'}`;

    return summary;
  } catch (err: any) {
    summary.errors.push(err.message || 'Unknown migration exception');
    summary.message = `Cloud sync failed: ${err.message}`;
    return summary;
  }
}

/**
 * Pulls all records from Supabase cloud into local IndexedDB cache.
 */
export async function pullCloudDataToLocal(): Promise<{ success: boolean; message: string; count: number }> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user) {
      return { success: false, message: 'Please sign in to load cloud data.', count: 0 };
    }

    const userId = session.user.id;
    let totalPulled = 0;

    const cloudProfile = await fetchProfile(userId);
    if (cloudProfile) {
      await idbPut('profile', { ...cloudProfile, id: 'primary_profile' });
      totalPulled++;
    }

    const cloudParties = await fetchParties();
    for (const p of cloudParties) {
      await idbPut('parties', p);
      totalPulled++;
    }

    const cloudItems = await fetchItems();
    for (const i of cloudItems) {
      await idbPut('items', i);
      totalPulled++;
    }

    const cloudInvoices = await fetchInvoices();
    for (const inv of cloudInvoices) {
      await idbPut('invoices', inv);
      totalPulled++;
    }

    const cloudExpenses = await fetchExpenses();
    for (const exp of cloudExpenses) {
      await idbPut('expenses', exp as any);
      totalPulled++;
    }

    return {
      success: true,
      message: `Successfully loaded ${totalPulled} records from cloud database into workspace.`,
      count: totalPulled
    };
  } catch (err: any) {
    return {
      success: false,
      message: `Failed to load from cloud: ${err.message}`,
      count: 0
    };
  }
}
