import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const MOBILE_ROOT = path.resolve(process.cwd(), 'apps/mobile');

function readMobile(relPath: string): string {
  return fs.readFileSync(path.join(MOBILE_ROOT, relPath), 'utf8');
}

function listTsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.expo' || entry.name === 'dist') continue;
      out.push(...listTsxFiles(full));
    } else if (entry.name.endsWith('.tsx') || entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('Phase 7: Mobile UX, Navigation, Modals, Biometrics & Web Storage Gate', () => {
  it('1. Dead (tabs)/more route is removed and no navigation references remain', () => {
    assert.strictEqual(fs.existsSync(path.join(MOBILE_ROOT, 'app/(tabs)/more.tsx')), false);
    const files = listTsxFiles(path.join(MOBILE_ROOT, 'app')).concat(
      listTsxFiles(path.join(MOBILE_ROOT, 'components'))
    );
    for (const f of files) {
      const content = fs.readFileSync(f, 'utf8');
      assert.ok(
        !content.includes('/(tabs)/more') && !content.includes('"(tabs)/more"'),
        `Leftover /more route reference in ${f}`
      );
    }
  });

  it('2. Every <Modal> across apps/mobile defines onRequestClose for Android back handling', () => {
    const files = listTsxFiles(MOBILE_ROOT);
    for (const f of files) {
      const content = fs.readFileSync(f, 'utf8');
      const modalMatches = content.match(/<Modal\b[\s\S]*?>/g) || [];
      for (const tag of modalMatches) {
        assert.ok(
          tag.includes('onRequestClose='),
          `Modal missing onRequestClose in ${path.relative(MOBILE_ROOT, f)}: ${tag.slice(0, 120)}`
        );
      }
    }
  });

  it('3. Bottom-sheet forms use ModalSheet with KeyboardAvoidingView & safe-area bottom insets', () => {
    const modalSheet = readMobile('components/ModalSheet.tsx');
    assert.ok(modalSheet.includes('KeyboardAvoidingView'));
    assert.ok(modalSheet.includes("Platform.OS === 'ios' ? 'padding' : 'height'"));
    assert.ok(modalSheet.includes('useSafeAreaInsets'));
    assert.ok(modalSheet.includes('onRequestClose={onClose}'));

    const screensUsingModalSheet = [
      'app/(tabs)/parties.tsx',
      'app/(tabs)/inventory.tsx',
      'app/screens/party-detail.tsx',
      'app/screens/expenses.tsx',
      'app/screens/team-members.tsx',
      'app/screens/backup-manager.tsx',
      'app/screens/create-invoice.tsx',
      'app/screens/banking-hub.tsx',
      'app/screens/inventory-ops.tsx',
      'app/screens/accounting-ops.tsx',
    ];
    for (const rel of screensUsingModalSheet) {
      const src = readMobile(rel);
      assert.ok(src.includes('<ModalSheet'), `${rel} must use shared <ModalSheet>`);
    }
  });

  it('4. Full-screen forms use Android height KeyboardAvoidingView and SafeAreaView', () => {
    for (const rel of [
      'app/(auth)/login.tsx',
      'app/(auth)/register.tsx',
      'app/(auth)/forgot-password.tsx',
      'app/workspace-select.tsx',
      'app/screens/create-invoice.tsx',
    ]) {
      const src = readMobile(rel);
      assert.ok(src.includes('KeyboardAvoidingView'), `${rel} missing KeyboardAvoidingView`);
      assert.ok(
        src.includes("Platform.OS === 'ios' ? 'padding' : 'height'"),
        `${rel} should use Android 'height' keyboard behavior`
      );
      assert.ok(src.includes('SafeAreaView'), `${rel} missing SafeAreaView`);
    }
  });

  it('5. Invoice creation/edit protects unsaved financial documents on Back navigation', () => {
    const src = readMobile('app/screens/create-invoice.tsx');
    assert.ok(src.includes('beforeRemove'));
    assert.ok(src.includes('Unsaved Document Changes'));
    assert.ok(src.includes('Save Draft & Exit'));
  });

  it('6. SearchableSelectField replaces static horizontal pickers on large collections', () => {
    for (const rel of [
      'app/screens/create-invoice.tsx',
      'app/screens/payments-expenses.tsx',
      'app/screens/accounting-reports.tsx',
      'app/screens/gst-workbench.tsx',
      'app/screens/party-detail.tsx',
    ]) {
      const src = readMobile(rel);
      assert.ok(src.includes('<SearchableSelectField'), `${rel} should use SearchableSelectField`);
    }
    const gstSrc = readMobile('app/screens/gst-workbench.tsx');
    assert.ok(
      !gstSrc.includes(".filter((i) => !i.deleted && i.status === 'Active').slice(0, 15)"),
      'E-Way invoice selector should not truncate at 15 invoices'
    );
  });

  it('7. Auth gate preserves invite deep links without workspace-select double redirect flash', () => {
    const indexSrc = readMobile('app/index.tsx');
    assert.ok(indexSrc.includes("workspaceConfirmed ? '/(tabs)/dashboard' : '/workspace-select'"));

    const layoutSrc = readMobile('app/_layout.tsx');
    assert.ok(layoutSrc.includes('pendingInviteToken'));

    const inviteSrc = readMobile('app/invite.tsx');
    assert.ok(inviteSrc.includes('Decline Invitation'));
    assert.ok(inviteSrc.includes('declineInvitation'));
  });

  it('8. Expo Web auth & draft storage use localStorage persistence (not volatile-only Map)', () => {
    const supaSrc = readMobile('lib/supabase.ts');
    assert.ok(supaSrc.includes('window.localStorage'));
    const draftSrc = readMobile('storage/draftStorage.ts');
    assert.ok(draftSrc.includes('window.localStorage'));
  });

  it('9. Biometric lock supports device passcode fallback, AppState resume, and query gating', () => {
    const bioSrc = readMobile('services/biometrics.ts');
    assert.ok(bioSrc.includes('getEnrolledLevelAsync'));
    assert.ok(bioSrc.includes('disableDeviceFallback: false'));

    const authSrc = readMobile('providers/AuthBusinessProvider.tsx');
    assert.ok(authSrc.includes('AppState.addEventListener'));
    assert.ok(authSrc.includes('queryClient.removeQueries'));

    const wsHook = readMobile('hooks/useWorkspaceData.ts');
    assert.ok(wsHook.includes('!isLocked'));
  });

  it('10. Cross-platform sign-out confirmation & FlatList virtualization on large registers', () => {
    const confirmSrc = readMobile('lib/confirm.ts');
    assert.ok(confirmSrc.includes('window.confirm'));
    assert.ok(confirmSrc.includes('Alert.alert'));

    for (const rel of [
      'components/LeftNavigationDrawer.tsx',
      'app/screens/settings.tsx',
      'app/workspace-select.tsx',
      'components/ui.tsx',
    ]) {
      assert.ok(readMobile(rel).includes('confirmAction('), `${rel} should use confirmAction`);
    }

    for (const rel of [
      'app/(tabs)/invoices.tsx',
      'app/(tabs)/parties.tsx',
      'app/(tabs)/inventory.tsx',
    ]) {
      assert.ok(readMobile(rel).includes('<FlatList'), `${rel} should use FlatList for large datasets`);
    }
  });

  it('11. app.json uses expo-splash-screen plugin without deprecated root splash key', () => {
    const appJson = JSON.parse(readMobile('app.json'));
    assert.strictEqual(appJson.expo.splash, undefined);
    const hasSplashPlugin = (appJson.expo.plugins || []).some(
      (p: any) => Array.isArray(p) && p[0] === 'expo-splash-screen'
    );
    assert.strictEqual(hasSplashPlugin, true);
  });
});
