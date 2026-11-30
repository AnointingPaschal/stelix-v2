/** Screen 17 — Advanced Settings (v1): centred title, grouped cards under
 *  SECURITY & BACKUP / NETWORK & WEB3 / APP PREFERENCES / SYSTEM, icon
 *  circles, chevron rows, red Wipe Wallet Environment button. Network
 *  picker lists all six chains with Arc first (default).
 *
 *  Double-nav fix: this screen is both the Settings tab (re-exported by
 *  (tabs)/settings.tsx) and the /settings stack route. usePathname()
 *  returns the URL path WITHOUT group segments, so the old
 *  usePathname().includes('(tabs)') check was always false and BottomNav
 *  rendered in the tab too — two bottom nav bars stacked. useSegments()
 *  DOES include the '(tabs)' group, so inTabs is now true only in the
 *  tab: no BottomNav and no back chevron there; the stack route gets
 *  both. There is exactly one header on both routes (AppHeader; both
 *  navigators have headerShown: false).
 *
 *  Every detail/update opens as a half-screen BottomSheet modal (see
 *  components/ui.tsx), never as a separate screen and never as an
 *  inline expanding card: Auto-Lock Timer, Change Password, Export
 *  Secrets, Address Book, Notifications, About, Delete Wallet.
 *  Biometric Auth stays an inline toggle.
 *
 *  Every row does something real — no Alert.alert anywhere (it is a
 *  no-op on web):
 *  - Address Book is a real saved-address list (see lib/addressBook.ts),
 *    also used by the Send screen's recipient picker. Contacts can be
 *    added, edited (tap the pencil) and deleted.
 *  - Notifications shows the same stored + lock-derived alerts as the
 *    Notifications screen; Push notifications is wired to the push
 *    system (lib/pushNotifications.ts): turning it on asks the phone
 *    permission first and registers this device, turning it off
 *    unregisters it.
 *  - About is a full overview of what Stelix does, in plain language.
 *  - Delete Wallet removes one wallet from this device after the app
 *    password or biometric check (see lib/deleteWallet.ts for its
 *    local-data cleanup). Money is never moved — the recovery phrase
 *    brings the wallet back any time.
 *  - Wipe Wallet Environment (below) removes every wallet from the
 *    device. Password change / wipe confirm inline inside their sheet
 *    / card. */
import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { router, useSegments } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Bell,
  BookUser,
  ChevronRight,
  Copy,
  Fingerprint,
  Globe,
  Info,
  KeyRound,
  Lock,
  Mail,
  Paintbrush,
  Pencil,
  ShieldCheck,
  Timer,
  Trash2,
  X,
} from 'lucide-react-native';
import { COLORS } from '../theme';
import { useApp } from '../store/AppContext';
import { useCircleWalletOptional } from '../store/CircleWalletContext';
import { getChainDisplayName } from '../lib/chains';
import { CIRCLE_AUTH_METHOD_LABELS, CIRCLE_LINKED_METHOD_ORDER, type CircleAuthMethod, type CircleSocialProvider } from '../lib/circle';
import { changePassword, clearBiometricSessionPassword, exportSecret, verifySessionPassword, wipeWallet, type WalletMeta } from '../lib/wallet';
import { authenticateBiometrics, isBiometricsAvailable } from '../lib/biometrics';
import {
  addSavedAddress,
  displaySavedAddress,
  loadAddressBook,
  removeSavedAddress,
  updateSavedAddress,
  type SavedAddress,
} from '../lib/addressBook';
import { clearLogoCache } from '../lib/tokenLogos';
import { clearWalletLocalData } from '../lib/deleteWallet';
import { getRunningVersion } from '../lib/appUpdate';
import { wipeLocalData, kvGet, kvSet } from '../lib/storage';
import { deriveLockNotifications } from '../lib/notifications';
import { fmtDateTime, shortAddress } from '../lib/format';
import { AppHeader, BottomNav } from '../components/AppShell';
import * as Clipboard from 'expo-clipboard';
import * as Linking from 'expo-linking';
import {
  decidePushToggle,
  ensurePushRegistration,
  getPushPermission,
  requestPushPermission,
} from '../lib/pushNotifications';
import { BottomSheet, Btn, Card, NetworkSheet, OptionSheet, RiskNote, centeredContent } from '../components/ui';

const AUTO_LOCK_OPTIONS = [0, 1, 5, 15];
const autoLockLabel = (m: number) => (m === 0 ? 'Immediately' : `${m} min`);

/** Same key as the Notifications screen: which derived alerts the user
 *  has marked read. */
const READ_DERIVED_KEY = 'stelix_read_derived_notifications_v1';

interface NotifRow {
  id: string;
  title: string;
  body: string;
  at: number;
  read: boolean;
}

export default function Settings() {
  const { settings, updateSettings, chain, resetState, notifications, markNotificationsRead, locks, tokens, availableChains, address, wallets, activeWalletId, removeWallet } = useApp();
  const circle = useCircleWalletOptional();
  const insets = useSafeAreaInsets();
  // This screen is both the Settings tab (re-exported by
  // (tabs)/settings.tsx) and the /settings stack route. useSegments
  // includes the '(tabs)' group segment; usePathname does not, so a
  // pathname check can never tell the two apart. In the tab the native
  // tab bar is already showing, so no back chevron and no BottomNav;
  // as a stack screen it gets both.
  const inTabs = useSegments().includes('(tabs)');

  const [netOpen, setNetOpen] = useState(false);
  const [wipeText, setWipeText] = useState('');
  const [wipeMsg, setWipeMsg] = useState('');
  const [showWipe, setShowWipe] = useState(false);
  // Auto-lock timer — half-screen option sheet.
  const [autoLockOpen, setAutoLockOpen] = useState(false);
  // Change password — wired to wallet.ts changePassword (decrypt with the
  // old password, re-encrypt under the new one). Wrong old password throws.
  const [pwOpen, setPwOpen] = useState(false);
  const [oldPw, setOldPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [newPw2, setNewPw2] = useState('');
  const [pwMsg, setPwMsg] = useState('');
  const [pwOk, setPwOk] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);
  // Export secrets — wired to wallet.ts exportSecret (password re-entry
  // required; the secret is shown once and never logged or stored).
  const [exportOpen, setExportOpen] = useState(false);
  const [exportPw, setExportPw] = useState('');
  const [exported, setExported] = useState('');
  const [exportMsg, setExportMsg] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  // Address book — real saved recipients (lib/addressBook.ts).
  // editingId set when the pencil on a row is tapped: the form below
  // the list is pre-filled and Add becomes Save Changes.
  const [bookOpen, setBookOpen] = useState(false);
  const [contacts, setContacts] = useState<SavedAddress[]>([]);
  const [newLabel, setNewLabel] = useState('');
  const [newAddress, setNewAddress] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [bookMsg, setBookMsg] = useState('');
  const [bookBusy, setBookBusy] = useState(false);
  // Notifications — half-screen sheet with the same stored + lock-derived
  // alerts as the Notifications screen (see lib/notifications.ts).
  const [notifOpen, setNotifOpen] = useState(false);
  const [readDerived, setReadDerived] = useState<string[]>([]);
  // Push notifications toggle — turning on asks the phone permission
  // first (it can only be asked once by the system); turning on with
  // a denied permission stays off and points at phone settings.
  const [pushHint, setPushHint] = useState('');
  const [pushNeedsSystem, setPushNeedsSystem] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const pushPlatform = Platform.OS === 'android' ? 'android' : Platform.OS === 'ios' ? 'ios' : 'web';
  // Sign-in methods (Circle wallet) — linking a second sign-in, in a
  // half-screen sheet. Each method opens its OWN Circle wallet (the
  // SDK cannot link methods to one user), so the sheet says so before
  // the user taps. There is no Unlink: the SDK has no way to remove a
  // method — a method is stopped by switching it off where it was set
  // up, and it then disappears from this list.
  const [signInOpen, setSignInOpen] = useState(false);
  const [signInMethod, setSignInMethod] = useState<CircleAuthMethod | null>(null);
  const [signInEmail, setSignInEmail] = useState('');
  const [signInCode, setSignInCode] = useState('');
  const [signInMsg, setSignInMsg] = useState('');
  const [signInBusy, setSignInBusy] = useState(false);

  /** Which sign-in method this session is using (null before any
   *  Circle session). Social sessions resolve to a provider; email
   *  sessions to the code method. */
  const currentSignInMethod: CircleAuthMethod | null = useMemo(() => {
    if (!circle) return null;
    if (circle.authMethod === 'pin') return 'pin';
    if (circle.authMethod === 'email') return 'emailOtp';
    if (circle.authMethod === 'social') {
      const provider = circle.loginIdentity?.provider;
      return provider === 'Google' ? 'google' : provider === 'Apple' ? 'apple' : provider === 'Facebook' ? 'facebook' : null;
    }
    return null;
  }, [circle]);

  /** One row per method, for the Sign-in methods section: In use /
   *  Linked / Available / Not available. Only shown when a Circle
   *  wallet exists on this device. */
  const signInRows = useMemo(() => {
    if (!circle?.activeWallet) return [];
    return CIRCLE_LINKED_METHOD_ORDER.map((method) => {
      const linked = circle.linkedMethods.find((m) => m.method === method);
      const enabled = circle.visibleAuthMethods.includes(method);
      const inUse = currentSignInMethod === method;
      return {
        method,
        label: CIRCLE_AUTH_METHOD_LABELS[method],
        status: inUse
          ? 'In use'
          : linked
            ? `Linked · ${linked.label}`
            : enabled
              ? 'Available'
              : 'Not available',
        canLink: enabled && !inUse,
      };
    });
  }, [circle, currentSignInMethod]);

  function openSignIn(method: CircleAuthMethod) {
    setSignInMethod(method);
    setSignInEmail('');
    setSignInCode('');
    setSignInMsg('');
    setSignInOpen(true);
  }

  function closeSignIn() {
    setSignInOpen(false);
    setSignInMethod(null);
    setSignInMsg('');
    setSignInCode('');
    if (circle) circle.loginWithEmailCancel();
  }

  async function onLinkPin() {
    if (!circle) return;
    setSignInBusy(true);
    setSignInMsg('');
    try {
      await circle.signInWithPin();
      closeSignIn();
    } catch (e) {
      setSignInMsg(e instanceof Error ? e.message : 'Could not sign in with PIN. Try again.');
    } finally {
      setSignInBusy(false);
    }
  }

  async function onLinkSocial(provider: CircleSocialProvider) {
    if (!circle) return;
    setSignInBusy(true);
    setSignInMsg('');
    try {
      await circle.loginWithSocial(provider);
      closeSignIn();
    } catch (e) {
      setSignInMsg(e instanceof Error ? e.message : 'Sign-in did not work. Try again.');
    } finally {
      setSignInBusy(false);
    }
  }

  async function onLinkEmailStart() {
    if (!circle) return;
    setSignInBusy(true);
    setSignInMsg('');
    try {
      await circle.loginWithEmailStart(signInEmail);
    } catch (e) {
      setSignInMsg(e instanceof Error ? e.message : 'Could not send the code. Try again.');
    } finally {
      setSignInBusy(false);
    }
  }

  async function onLinkEmailVerify() {
    if (!circle) return;
    setSignInBusy(true);
    setSignInMsg('');
    try {
      await circle.loginWithEmailVerify(signInCode);
      closeSignIn();
    } catch (e) {
      setSignInMsg(e instanceof Error ? e.message : 'That code did not work. Try again.');
    } finally {
      setSignInBusy(false);
    }
  }

  async function onPushToggle(v: boolean) {
    if (pushBusy) return;
    if (!v) {
      updateSettings({ pushEnabled: false });
      setPushHint('');
      setPushNeedsSystem(false);
      // Tell the server once, so it never sends to this device again.
      void ensurePushRegistration({ walletAddress: address, platform: pushPlatform, enabled: false });
      return;
    }
    setPushBusy(true);
    setPushHint('');
    setPushNeedsSystem(false);
    const permission = await getPushPermission();
    const decision = decidePushToggle({ turningOn: true, permission });
    if (decision.needsSystemSettings) {
      setPushHint('Notifications are off in your phone settings — turn them on there first.');
      setPushNeedsSystem(true);
      setPushBusy(false);
      return;
    }
    let finalPermission = permission;
    if (decision.needsPermissionRequest) {
      finalPermission = await requestPushPermission();
      if (finalPermission !== 'granted') {
        setPushHint(
          finalPermission === 'denied'
            ? 'Notifications are off in your phone settings — turn them on there first.'
            : 'Notifications were not turned on.',
        );
        setPushNeedsSystem(finalPermission === 'denied');
        setPushBusy(false);
        return;
      }
    }
    updateSettings({ pushEnabled: true });
    setPushHint('Notifications are on — you will get alerts when money moves.');
    void ensurePushRegistration({ walletAddress: address, platform: pushPlatform, enabled: true });
    setPushBusy(false);
  }
  // About — full overview sheet; the running version is read on mount
  // so the row and the sheet never show a stale number.
  const [aboutOpen, setAboutOpen] = useState(false);
  const [aboutVersion, setAboutVersion] = useState('');
  // Delete Wallet — two steps inside one sheet: pick the wallet, then
  // confirm with the app password (or fingerprint / face when
  // biometrics are on). The wallet's keys are removed by
  // AppContext.removeWallet; its local data is cleared first by
  // lib/deleteWallet.ts. Money is never moved.
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WalletMeta | null>(null);
  const [deletePw, setDeletePw] = useState('');
  const [deleteMsg, setDeleteMsg] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  // Biometric Auth toggle — turning on runs a real fingerprint / face
  // check first; the toggle only flips on when that check passes, so
  // it can never claim biometrics work when nothing is set up or the
  // check failed.
  const [bioHint, setBioHint] = useState('');
  const [bioBusy, setBioBusy] = useState(false);

  async function onBiometricsToggle(v: boolean) {
    if (bioBusy) return;
    if (!v) {
      updateSettings({ biometrics: false });
      setBioHint('');
      // Switching biometrics off wipes the stored copy of the session
      // password, so it can never sign again.
      void clearBiometricSessionPassword();
      return;
    }
    setBioBusy(true);
    setBioHint('');
    if (!(await isBiometricsAvailable())) {
      setBioHint('Biometrics aren’t set up on this device — add a fingerprint or face in your phone settings first.');
      setBioBusy(false);
      return;
    }
    const ok = await authenticateBiometrics('Authenticate to turn on biometric signing');
    if (!ok) {
      setBioHint('Authentication needed — biometric signing was not turned on.');
      setBioBusy(false);
      return;
    }
    updateSettings({ biometrics: true });
    setBioHint('Biometric signing is on — you’ll be asked for your fingerprint or face when you sign.');
    setBioBusy(false);
  }

  // Load on mount too, so the Address Book row shows the real saved
  // count; reload whenever the sheet opens or closes.
  useEffect(() => {
    void loadAddressBook().then(setContacts);
  }, [bookOpen]);

  useEffect(() => {
    let live = true;
    void getRunningVersion().then((v) => {
      if (live) setAboutVersion(v);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!notifOpen) return;
    void kvGet(READ_DERIVED_KEY).then((raw) => {
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as string[];
        if (Array.isArray(parsed)) setReadDerived(parsed);
      } catch {
        // Corrupt read-state: start unread.
      }
    });
  }, [notifOpen]);

  const notifRows: NotifRow[] = useMemo(() => {
    if (!notifOpen) return [];
    const derived = deriveLockNotifications(
      locks,
      (symbol) => tokens.find((t) => t.symbol === symbol)?.price ?? null,
    ).filter((d) => settings.maturityReminders || d.kind !== 'maturity');
    const stored: NotifRow[] = notifications.map((n) => ({
      id: n.id,
      title: n.title,
      body: n.body,
      at: n.at,
      read: n.read,
    }));
    const live: NotifRow[] = derived.map((d) => ({
      id: d.id,
      title: d.title,
      body: d.body,
      at: d.at,
      read: readDerived.includes(d.id),
    }));
    return [...stored, ...live].sort((a, b) => b.at - a.at);
  }, [notifOpen, locks, tokens, settings.maturityReminders, notifications, readDerived]);

  const notifUnread = notifRows.filter((r) => !r.read).length;

  function markAllNotifRead() {
    markNotificationsRead();
    const derived = deriveLockNotifications(
      locks,
      (symbol) => tokens.find((t) => t.symbol === symbol)?.price ?? null,
    ).filter((d) => settings.maturityReminders || d.kind !== 'maturity');
    const next = Array.from(new Set([...readDerived, ...derived.map((d) => d.id)]));
    setReadDerived(next);
    void kvSet(READ_DERIVED_KEY, JSON.stringify(next));
  }

  async function submitPasswordChange() {
    if (newPw.length < 8) {
      setPwOk(false);
      setPwMsg('New password must be at least 8 characters.');
      return;
    }
    if (newPw !== newPw2) {
      setPwOk(false);
      setPwMsg('New passwords do not match.');
      return;
    }
    setPwBusy(true);
    setPwMsg('');
    setPwOk(false);
    try {
      await changePassword(oldPw, newPw);
      setOldPw('');
      setNewPw('');
      setNewPw2('');
      setPwOk(true);
      setPwMsg('Password changed — all your wallets are now encrypted under the new password.');
    } catch (e) {
      setPwOk(false);
      setPwMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setPwBusy(false);
    }
  }

  async function submitExport() {
    setExportBusy(true);
    setExportMsg('');
    try {
      const secret = await exportSecret(exportPw);
      setExported(secret);
      setExportPw('');
    } catch (e) {
      setExportMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setExportBusy(false);
    }
  }

  async function submitAddContact() {
    setBookBusy(true);
    setBookMsg('');
    try {
      if (editingId) {
        const updated = await updateSavedAddress(editingId, newLabel, newAddress);
        setContacts((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        setEditingId(null);
        setNewLabel('');
        setNewAddress('');
        setBookMsg(`Updated ${updated.label} — Send will use the new details.`);
      } else {
        const contact = await addSavedAddress(newLabel, newAddress);
        setContacts((prev) => [contact, ...prev]);
        setNewLabel('');
        setNewAddress('');
        setBookMsg(`Saved ${contact.label} — it now appears in Send.`);
      }
    } catch (e) {
      setBookMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBookBusy(false);
    }
  }

  function startEditContact(c: SavedAddress) {
    setEditingId(c.id);
    setNewLabel(c.label);
    setNewAddress(c.address);
    setBookMsg('');
  }

  function cancelEditContact() {
    setEditingId(null);
    setNewLabel('');
    setNewAddress('');
    setBookMsg('');
  }

  async function deleteContact(id: string) {
    if (editingId === id) cancelEditContact();
    setContacts(await removeSavedAddress(id));
  }

  /** Run the actual removal once the user has proved who they are.
   *  Local data first, then the keys (AppContext.removeWallet switches
   *  to another wallet, or resets the app when this was the last one). */
  async function runDeleteWallet(target: WalletMeta) {
    const wasLast = wallets.length <= 1;
    setDeleteBusy(true);
    setDeleteMsg('');
    try {
      await clearWalletLocalData({ address: target.address, solanaAddress: target.solanaAddress });
      await removeWallet(target.id);
      setDeleteOpen(false);
      setDeleteTarget(null);
      setDeletePw('');
      if (wasLast) router.replace('/onboarding');
    } catch (e) {
      setDeleteMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setDeleteBusy(false);
    }
  }

  async function confirmDeleteWithPassword() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteMsg('');
    try {
      const ok = await verifySessionPassword(deletePw);
      if (!ok) {
        setDeleteMsg('That password is not correct — the wallet was not deleted.');
        return;
      }
      await runDeleteWallet(deleteTarget);
    } finally {
      setDeleteBusy(false);
    }
  }

  async function confirmDeleteWithBiometrics() {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteMsg('');
    try {
      const ok = await authenticateBiometrics('Confirm to delete this wallet');
      if (!ok) {
        setDeleteMsg('Authentication needed — the wallet was not deleted.');
        return;
      }
      await runDeleteWallet(deleteTarget);
    } finally {
      setDeleteBusy(false);
    }
  }

  function closeDeleteSheet() {
    setDeleteOpen(false);
    setDeleteTarget(null);
    setDeletePw('');
    setDeleteMsg('');
  }

  async function wipe() {
    if (wipeText.trim().toUpperCase() !== 'WIPE') {
      setWipeMsg('Type WIPE to confirm — wiping removes all wallets from this device. Your seed phrase is the only recovery.');
      return;
    }
    await wipeWallet();
    // Wiping the wallet alone left imported tokens, the address book,
    // watchlist and settings behind in local storage — wipe those too.
    await wipeLocalData();
    clearLogoCache();
    resetState();
    router.replace('/onboarding');
  }

  return (
    <View style={styles.shell}>
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={insets.top}>
      <ScrollView style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.inner, centeredContent, { paddingTop: 12 + insets.top, paddingBottom: 32 + insets.bottom }]}>
        <AppHeader showBack={!inTabs} />
        <Text style={styles.title}>Advanced Settings</Text>

        <Text style={styles.section}>SECURITY & BACKUP</Text>
        <Card style={styles.group}>
          <Row icon={<Fingerprint size={18} color={COLORS.text} />} title="Biometric Auth" sub="Use your fingerprint or face to approve transactions">
            <Switch
              value={settings.biometrics}
              disabled={bioBusy}
              onValueChange={(v) => void onBiometricsToggle(v)}
              trackColor={{ true: COLORS.mint }}
            />
          </Row>
          {bioHint ? <Text style={styles.pushHint}>{bioHint}</Text> : null}
          <Divider />
          <Row
            icon={<Timer size={18} color={COLORS.text} />}
            title="Auto-Lock Timer"
            sub={autoLockLabel(settings.autoLockMinutes)}
            onPress={() => setAutoLockOpen(true)}
          />
          <Divider />
          <Row
            icon={<Lock size={18} color={COLORS.text} />}
            title="Change Password"
            sub="Update the password used to approve transactions"
            onPress={() => setPwOpen(true)}
          />
          <Divider />
          <Row
            icon={<KeyRound size={18} color={COLORS.text} />}
            title="Export Secrets"
            sub="Backup Seed Phrases & Private Keys"
            onPress={() => setExportOpen(true)}
          />
          <Divider />
          <Row
            icon={<Trash2 size={18} color={COLORS.red} />}
            title="Delete Wallet"
            sub="Remove a wallet from this device"
            onPress={() => setDeleteOpen(true)}
          />
        </Card>

        <Text style={styles.section}>NETWORK & WEB3</Text>
        <Card style={styles.group}>
          <Row icon={<Globe size={18} color={COLORS.text} />} title="Active Network" sub={getChainDisplayName(chain, availableChains)} onPress={() => setNetOpen(true)} />
        </Card>

        {/* Sign-in methods (Circle wallet) — only when a Circle wallet
            exists on this device. Each method opens its OWN wallet, so
            linking a second one is the backup: if one sign-in stops
            working, sign in with another linked one. There is no
            Unlink in the app — a method is stopped where it was set
            up, and it then disappears from this list. */}
        {circle?.activeWallet && signInRows.length > 0 ? (
          <>
            <Text style={styles.section}>SIGN-IN METHODS</Text>
            <Card style={styles.group}>
              {signInRows.map((row, i) => (
                <View key={row.method}>
                  {i > 0 ? <Divider /> : null}
                  <Row
                    icon={
                      row.method === 'pin' ? (
                        <KeyRound size={18} color={COLORS.text} />
                      ) : row.method === 'google' ? (
                        <Globe size={18} color={COLORS.text} />
                      ) : row.method === 'emailOtp' ? (
                        <Mail size={18} color={COLORS.text} />
                      ) : (
                        <ShieldCheck size={18} color={COLORS.text} />
                      )
                    }
                    title={row.label}
                    sub={row.status}
                    onPress={row.canLink ? () => openSignIn(row.method) : undefined}
                  />
                </View>
              ))}
              <Text style={styles.pushHint}>
                Each sign-in opens its own Circle wallet. If one sign-in stops working, sign in with another linked one — your wallets stay safe either way. A sign-in can only be removed where it was set up; it cannot be removed from inside the app.
              </Text>
            </Card>
          </>
        ) : null}

        <Text style={styles.section}>APP PREFERENCES</Text>
        <Card style={styles.group}>
          <Row
            icon={<BookUser size={18} color={COLORS.text} />}
            title="Address Book"
            sub={contacts.length > 0 ? `${contacts.length} saved address${contacts.length === 1 ? '' : 'es'}` : 'Manage saved wallet addresses'}
            onPress={() => setBookOpen(true)}
          />
          <Divider />
          <Row icon={<Bell size={18} color={COLORS.text} />} title="Notifications" sub="Targets, maturity and security alerts" onPress={() => setNotifOpen(true)} />
          <Divider />
          <Row icon={<Bell size={18} color={COLORS.text} />} title="Maturity reminders" sub="Lock maturing / matured alerts in Notifications">
            <Switch value={settings.maturityReminders} onValueChange={(v) => updateSettings({ maturityReminders: v })} trackColor={{ true: COLORS.mint }} />
          </Row>
          <Divider />
          <Row icon={<Bell size={18} color={COLORS.text} />} title="Push notifications" sub={pushPlatform === 'web' ? 'Not available on web' : 'Alerts on your phone when money moves'}>
            <Switch
              value={settings.pushEnabled}
              disabled={pushBusy || pushPlatform === 'web'}
              onValueChange={(v) => void onPushToggle(v)}
              trackColor={{ true: COLORS.mint }}
            />
          </Row>
          {pushHint ? (
            <Text style={styles.pushHint}>{pushHint}</Text>
          ) : null}
          {pushNeedsSystem ? (
            <Pressable onPress={() => void Linking.openSettings()} hitSlop={8}>
              <Text style={styles.pushLink}>Open phone settings</Text>
            </Pressable>
          ) : null}
          <Divider />
          <Row icon={<Paintbrush size={18} color={COLORS.text} />} title="Hide spam tokens" sub={settings.hideSpam ? 'On' : 'Off'}>
            <Switch value={settings.hideSpam} onValueChange={(v) => updateSettings({ hideSpam: v })} trackColor={{ true: COLORS.mint }} />
          </Row>
        </Card>

        <Text style={styles.section}>SYSTEM</Text>
        <Card style={styles.group}>
          <Row icon={<Info size={18} color={COLORS.text} />} title="About Stelix" sub={aboutVersion ? `Version ${aboutVersion}` : 'Version 2.0.0'} onPress={() => setAboutOpen(true)} />
        </Card>

        <View style={styles.wipeWrap}>
          {!showWipe ? (
            <Pressable style={styles.wipeBtn} onPress={() => setShowWipe(true)}>
              <Trash2 size={16} color={COLORS.red} />
              <Text style={styles.wipeText}>Wipe Wallet Environment</Text>
            </Pressable>
          ) : (
            <Card style={styles.wipeCard}>
              <Text style={styles.wipeHint}>Type WIPE to remove the wallet from this device. Recovery needs your seed phrase.</Text>
              <TextInput style={styles.wipeInput} placeholder="WIPE" autoCapitalize="characters" value={wipeText} onChangeText={setWipeText} />
              {wipeMsg ? <Text style={styles.formErr}>{wipeMsg}</Text> : null}
              <Btn label="Confirm Wipe" variant="danger" onPress={wipe} />
            </Card>
          )}
        </View>
        <RiskNote />

        <NetworkSheet visible={netOpen} onClose={() => setNetOpen(false)} />

        <BottomSheet visible={signInOpen} onClose={closeSignIn} title="Link a sign-in">
          {signInMethod && circle ? (
            <View>
              <Text style={styles.formHint}>
                Each sign-in opens its own Circle wallet. Signing in with {CIRCLE_AUTH_METHOD_LABELS[signInMethod]} opens the wallet for that {signInMethod === 'pin' ? 'PIN' : 'account'} — your current wallet stays safe, and signing in with {currentSignInMethod ? CIRCLE_AUTH_METHOD_LABELS[currentSignInMethod] : 'your other sign-in'} opens it again.
              </Text>
              {signInMethod === 'pin' ? (
                <View style={styles.formBtn}>
                  <Btn label={signInBusy ? 'Working…' : 'Sign in with PIN'} onPress={() => void onLinkPin()} disabled={signInBusy} loading={signInBusy} />
                </View>
              ) : signInMethod === 'emailOtp' ? (
                <View>
                  {circle.emailLogin ? (
                    <View>
                      <Text style={styles.formHint}>A code was sent to {circle.emailLogin.email}.</Text>
                      <TextInput
                        style={styles.formInput}
                        value={signInCode}
                        onChangeText={setSignInCode}
                        placeholder="6-digit code"
                        keyboardType="number-pad"
                        autoCapitalize="none"
                        autoCorrect={false}
                        maxLength={6}
                      />
                      <View style={styles.formBtn}>
                        <Btn label={signInBusy ? 'Working…' : 'Verify code'} onPress={() => void onLinkEmailVerify()} disabled={signInBusy || signInCode.length !== 6} loading={signInBusy} />
                      </View>
                      <View style={styles.formBtn}>
                        <Btn
                          label="Use a different email"
                          variant="ghost"
                          onPress={() => {
                            circle.loginWithEmailCancel();
                            setSignInCode('');
                          }}
                          disabled={signInBusy}
                        />
                      </View>
                    </View>
                  ) : (
                    <View>
                      <TextInput
                        style={styles.formInput}
                        value={signInEmail}
                        onChangeText={setSignInEmail}
                        placeholder="you@example.com"
                        keyboardType="email-address"
                        autoCapitalize="none"
                        autoCorrect={false}
                      />
                      <View style={styles.formBtn}>
                        <Btn label={signInBusy ? 'Working…' : 'Send code'} onPress={() => void onLinkEmailStart()} disabled={signInBusy || !signInEmail} loading={signInBusy} />
                      </View>
                    </View>
                  )}
                </View>
              ) : (
                <View style={styles.formBtn}>
                  <Btn
                    label={signInBusy ? 'Working…' : `Continue with ${CIRCLE_AUTH_METHOD_LABELS[signInMethod]}`}
                    onPress={() => void onLinkSocial(signInMethod === 'google' ? 'Google' : signInMethod === 'apple' ? 'Apple' : 'Facebook')}
                    disabled={signInBusy}
                    loading={signInBusy}
                  />
                </View>
              )}
              {signInMsg ? <Text style={styles.formErr}>{signInMsg}</Text> : null}
            </View>
          ) : null}
        </BottomSheet>

        <OptionSheet
          visible={autoLockOpen}
          onClose={() => setAutoLockOpen(false)}
          title="Auto-Lock Timer"
          options={AUTO_LOCK_OPTIONS.map((m) => ({
            key: String(m),
            label: autoLockLabel(m),
            selected: settings.autoLockMinutes === m,
          }))}
          onSelect={(key) => updateSettings({ autoLockMinutes: Number(key) })}
        />

        <BottomSheet visible={pwOpen} onClose={() => setPwOpen(false)} title="Change password">
          <View style={styles.sheetBody}>
            <TextInput style={styles.formInput} placeholder="Current password" secureTextEntry value={oldPw} onChangeText={setOldPw} autoCapitalize="none" />
            <TextInput style={styles.formInput} placeholder="New password (min 8 characters)" secureTextEntry value={newPw} onChangeText={setNewPw} autoCapitalize="none" />
            <TextInput style={styles.formInput} placeholder="Confirm new password" secureTextEntry value={newPw2} onChangeText={setNewPw2} autoCapitalize="none" />
            {pwMsg ? <Text style={pwOk ? styles.formOk : styles.formErr}>{pwMsg}</Text> : null}
            <Btn label={pwBusy ? 'Changing…' : 'Change Password'} onPress={() => void submitPasswordChange()} disabled={pwBusy || !oldPw || !newPw || !newPw2} />
          </View>
        </BottomSheet>

        <BottomSheet visible={exportOpen} onClose={() => { setExportOpen(false); setExported(''); }} title="Export secrets">
          <View style={styles.sheetBody}>
            <Text style={styles.formHint}>Your seed phrase or private key is shown once, after you re-enter your password. Never share it with anyone, including support.</Text>
            {exported ? (
              <>
                <Text style={styles.secret} selectable>{exported}</Text>
                <Btn
                  label="Copy Secret"
                  onPress={() => void Clipboard.setStringAsync(exported)}
                  style={styles.formBtn}
                />
                <Btn label="Hide Secret" variant="ghost" onPress={() => setExported('')} />
              </>
            ) : (
              <>
                <TextInput style={styles.formInput} placeholder="Password" secureTextEntry value={exportPw} onChangeText={setExportPw} autoCapitalize="none" />
                {exportMsg ? <Text style={styles.formErr}>{exportMsg}</Text> : null}
                <Btn label={exportBusy ? 'Checking…' : 'Reveal Secret'} onPress={() => void submitExport()} disabled={exportBusy || !exportPw} />
              </>
            )}
          </View>
        </BottomSheet>

        <BottomSheet visible={bookOpen} onClose={() => setBookOpen(false)} title="Address book">
          <View style={styles.sheetBody}>
            <Text style={styles.formHint}>Saved recipients appear in Send. Only real wallet addresses can be saved.</Text>
            {contacts.map((c) => (
              <View key={c.id} style={[styles.contactRow, editingId === c.id && styles.contactRowEditing]}>
                <View style={styles.contactMid}>
                  <Text style={styles.contactLabel}>{c.label}</Text>
                  <Text style={styles.contactAddr}>{displaySavedAddress(c.address)}</Text>
                </View>
                <Pressable onPress={() => startEditContact(c)} hitSlop={8} accessibilityLabel={`Edit ${c.label}`}>
                  <Pencil size={16} color={COLORS.textMuted} />
                </Pressable>
                <Pressable onPress={() => void Clipboard.setStringAsync(c.address)} hitSlop={8}>
                  <Copy size={16} color={COLORS.textMuted} />
                </Pressable>
                <Pressable onPress={() => void deleteContact(c.id)} hitSlop={8}>
                  <X size={16} color={COLORS.red} />
                </Pressable>
              </View>
            ))}
            {contacts.length === 0 ? <Text style={styles.formHint}>No saved addresses yet.</Text> : null}
            <TextInput style={styles.formInput} placeholder="Label (e.g. Mum)" value={newLabel} onChangeText={setNewLabel} autoCapitalize="words" />
            <TextInput style={styles.formInput} placeholder="Wallet address (0x… or Solana)" value={newAddress} onChangeText={setNewAddress} autoCapitalize="none" autoCorrect={false} />
            {bookMsg ? <Text style={styles.formErr}>{bookMsg}</Text> : null}
            <Btn label={bookBusy ? 'Saving…' : editingId ? 'Save Changes' : 'Add Address'} onPress={() => void submitAddContact()} disabled={bookBusy || !newLabel.trim() || !newAddress.trim()} />
            {editingId ? <Btn label="Cancel Edit" variant="ghost" onPress={cancelEditContact} /> : null}
          </View>
        </BottomSheet>

        <BottomSheet visible={notifOpen} onClose={() => setNotifOpen(false)} title="Notifications">
          <View style={styles.sheetBody}>
            {notifRows.length > 0 && notifUnread > 0 ? (
              <Btn label={`Mark all read (${notifUnread})`} variant="ghost" onPress={markAllNotifRead} />
            ) : null}
            {notifRows.length === 0 ? (
              <Text style={styles.formHint}>No notifications yet. Target progress, maturity reminders, auto-sell results and security alerts will appear here.</Text>
            ) : (
              notifRows.map((n) => (
                <View key={n.id} style={[styles.notifRow, !n.read && styles.notifUnread]}>
                  <View style={styles.notifIcon}>
                    <Bell size={16} color={n.read ? COLORS.textMuted : COLORS.mintDark} />
                  </View>
                  <View style={styles.notifMid}>
                    <Text style={styles.notifTitle}>{n.title}</Text>
                    <Text style={styles.notifBody}>{n.body}</Text>
                    <Text style={styles.notifDate}>{fmtDateTime(n.at)}</Text>
                  </View>
                  {!n.read && <View style={styles.notifDot} />}
                </View>
              ))
            )}
            <Text style={styles.formHint}>
              Alerts are derived from your locks and appear here when you open the app: target at 50% / 80% / 100%,
              target hit and auto-sell result, trailing-stop activation, maturity at 7 days / 1 day / 1 hour, break
              cooling-off, and security events. They also arrive on your phone when push notifications are turned
              on in Settings.
            </Text>
          </View>
        </BottomSheet>

        <BottomSheet visible={aboutOpen} onClose={() => setAboutOpen(false)} title="About Stelix">
          <View style={styles.sheetBody}>
            <Text style={styles.aboutTitle}>Stelix {aboutVersion || '2.0.0'}</Text>
            <Text style={styles.aboutTag}>A wallet that helps you hold on to your money — and grow it with discipline.</Text>

            <Text style={styles.aboutHead}>What Stelix is</Text>
            <Text style={styles.aboutBody}>
              Stelix is your own wallet for digital money. You hold your keys on this device, so only you can move
              your money — Stelix never holds it for you. It works across the networks you use every day, and it is
              built around one idea: decide your plan when you are calm, and let the wallet stick to it when the
              market gets noisy.
            </Text>

            <Text style={styles.aboutHead}>What you can do</Text>
            <AboutItem lead="Hold and send. ">
              Keep your money in one place and send it to anyone, anywhere, in seconds.
            </AboutItem>
            <AboutItem lead="Lock it away. ">
              Lock money until a date you choose, or until it reaches a price you set — so a sudden dip can&apos;t
              shake you out of your own plan.
            </AboutItem>
            <AboutItem lead="Sell at your price. ">
              Set a target and Stelix sells for you when the price gets there, even while you sleep.
            </AboutItem>
            <AboutItem lead="Swap and move between networks. ">
              Swap one token for another, or move money from one network to another, without leaving the app.
            </AboutItem>
            <AboutItem lead="Discover new tokens. ">
              Find new and trending tokens early, check the details, and decide for yourself before you buy.
            </AboutItem>
            <AboutItem lead="Stay informed. ">
              Get alerts when a target is hit, a lock matures, or money moves in or out.
            </AboutItem>

            <Text style={styles.aboutHead}>Your keys, your money</Text>
            <Text style={styles.aboutBody}>
              Your recovery phrase never leaves this device. Write it down on paper and keep it somewhere safe —
              it is the only way to bring a wallet back if this phone is lost. Stelix can&apos;t move your money,
              and nobody at Stelix can see your phrase. If you share it with anyone, they can take everything.
            </Text>

            <Text style={styles.aboutHead}>Version</Text>
            <Text style={styles.aboutBody}>
              Stelix {aboutVersion || '2.0.0'} · If something looks wrong, check for an update in your app store.
            </Text>
          </View>
        </BottomSheet>

        <BottomSheet visible={deleteOpen} onClose={closeDeleteSheet} title="Delete wallet">
          <View style={styles.sheetBody}>
            {!deleteTarget ? (
              <>
                <Text style={styles.formHint}>
                  Choose a wallet to remove from this device. Money is never moved — the recovery phrase brings
                  the wallet back any time.
                </Text>
                {wallets.map((w) => (
                  <Pressable
                    key={w.id}
                    style={styles.contactRow}
                    onPress={() => {
                      setDeleteTarget(w);
                      setDeleteMsg('');
                      setDeletePw('');
                    }}
                  >
                    <View style={styles.contactMid}>
                      <Text style={styles.contactLabel}>{w.name ?? 'Wallet'}</Text>
                      <Text style={styles.contactAddr}>{shortAddress(w.address)}</Text>
                    </View>
                    {w.id === activeWalletId ? <Text style={styles.activeBadge}>In use</Text> : null}
                    <ChevronRight size={16} color={COLORS.textMuted} />
                  </Pressable>
                ))}
                {wallets.length === 0 ? <Text style={styles.formHint}>No wallets on this device.</Text> : null}
              </>
            ) : (
              <>
                <Text style={styles.formHint}>
                  Remove {deleteTarget.name ?? 'this wallet'} ({shortAddress(deleteTarget.address)}) from this
                  device? Its saved tokens and history on this phone go with it. Money stays where it is, and the
                  recovery phrase brings the wallet back any time.
                </Text>
                <TextInput
                  style={styles.formInput}
                  placeholder="App password"
                  secureTextEntry
                  value={deletePw}
                  onChangeText={setDeletePw}
                  autoCapitalize="none"
                />
                {deleteMsg ? <Text style={styles.formErr}>{deleteMsg}</Text> : null}
                <Btn
                  label={deleteBusy ? 'Deleting…' : 'Delete Wallet'}
                  variant="danger"
                  onPress={() => void confirmDeleteWithPassword()}
                  disabled={deleteBusy || !deletePw}
                />
                {settings.biometrics ? (
                  <Btn
                    label="Confirm with fingerprint or face"
                    variant="ghost"
                    onPress={() => void confirmDeleteWithBiometrics()}
                    disabled={deleteBusy}
                  />
                ) : null}
                <Btn
                  label="Back"
                  variant="ghost"
                  onPress={() => {
                    setDeleteTarget(null);
                    setDeletePw('');
                    setDeleteMsg('');
                  }}
                />
              </>
            )}
          </View>
        </BottomSheet>
      </ScrollView>
    </KeyboardAvoidingView>
    {!inTabs ? <BottomNav /> : null}
    </View>
  );
}

function Divider() {
  return <View style={styles.divider} />;
}

function AboutItem({ lead, children }: { lead: string; children: React.ReactNode }) {
  return (
    <View style={styles.aboutRow}>
      <Text style={styles.aboutBullet}>•</Text>
      <Text style={styles.aboutItem}>
        <Text style={styles.aboutLead}>{lead}</Text>
        {children}
      </Text>
    </View>
  );
}

function Row({
  icon,
  title,
  sub,
  onPress,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  sub: string;
  onPress?: () => void;
  children?: React.ReactNode;
}) {
  const body = (
    <View style={styles.row}>
      <View style={styles.rowIcon}>{icon}</View>
      <View style={styles.rowMid}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text style={styles.rowSub}>{sub}</Text>
      </View>
      {children ?? (onPress ? <ChevronRight size={16} color={COLORS.textMuted} /> : null)}
    </View>
  );
  return onPress ? <Pressable onPress={onPress}>{body}</Pressable> : body;
}

const styles = StyleSheet.create({
  aboutBody: { color: COLORS.textMuted, fontSize: 13, lineHeight: 19 },
  aboutBullet: { color: COLORS.mintDark, fontSize: 13, fontWeight: '800' },
  aboutHead: { color: COLORS.text, fontSize: 14, fontWeight: '800', marginTop: 6 },
  aboutItem: { color: COLORS.textMuted, flex: 1, fontSize: 13, lineHeight: 19 },
  aboutLead: { color: COLORS.text, fontWeight: '700' },
  aboutRow: { flexDirection: 'row', gap: 8 },
  aboutTag: { color: COLORS.textMuted, fontSize: 13, lineHeight: 19 },
  aboutTitle: { color: COLORS.text, fontSize: 18, fontWeight: '800' },
  activeBadge: { backgroundColor: COLORS.mintSoft, borderRadius: 999, color: COLORS.mintDark, fontSize: 11, fontWeight: '800', paddingHorizontal: 8, paddingVertical: 3 },
  contactAddr: { color: COLORS.textMuted, fontSize: 12, marginTop: 2 },
  contactLabel: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  contactMid: { flex: 1 },
  contactRow: { alignItems: 'center', borderBottomColor: COLORS.border, borderBottomWidth: 1, flexDirection: 'row', gap: 12, paddingVertical: 8 },
  contactRowEditing: { backgroundColor: COLORS.mintSoft, borderRadius: 12, marginHorizontal: -8, paddingHorizontal: 8 },
  divider: { backgroundColor: COLORS.border, height: 1, marginLeft: 52 },
  formBtn: { marginTop: 10 },
  formErr: { color: COLORS.red, fontSize: 12, lineHeight: 17 },
  formHint: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17 },
  formInput: { backgroundColor: COLORS.bgMuted, borderRadius: 12, fontSize: 14, padding: 12 },
  formOk: { color: COLORS.mintDark, fontSize: 12, fontWeight: '700', lineHeight: 17 },
  group: { paddingVertical: 4 },
  inner: { padding: 12 },
  inlineOk: { color: COLORS.mintDark, fontSize: 12, fontWeight: '700', lineHeight: 17, marginTop: 10, textAlign: 'center' },
  notifBody: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, marginTop: 2 },
  notifDate: { color: COLORS.textMuted, fontSize: 11, marginTop: 4 },
  notifDot: { backgroundColor: COLORS.mint, borderRadius: 999, height: 8, width: 8 },
  notifIcon: { alignItems: 'center', backgroundColor: COLORS.bgMuted, borderRadius: 999, height: 36, justifyContent: 'center', width: 36 },
  notifMid: { flex: 1 },
  notifRow: { alignItems: 'flex-start', borderBottomColor: COLORS.border, borderBottomWidth: 1, flexDirection: 'row', gap: 10, paddingVertical: 12 },
  notifTitle: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  notifUnread: { backgroundColor: COLORS.mintSoft, borderRadius: 12, marginHorizontal: -8, paddingHorizontal: 8 },
  pushHint: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17, paddingBottom: 8, paddingLeft: 52 },
  pushLink: { color: COLORS.mintDark, fontSize: 13, fontWeight: '700', paddingBottom: 8, paddingLeft: 52 },
  root: { backgroundColor: COLORS.bg, flex: 1 },
  row: { alignItems: 'center', flexDirection: 'row', gap: 12, paddingVertical: 12 },
  rowIcon: {
    alignItems: 'center',
    borderColor: COLORS.border,
    borderRadius: 999,
    borderWidth: 1,
    height: 40,
    justifyContent: 'center',
    width: 40,
  },
  rowMid: { flex: 1, minWidth: 0 },
  rowSub: { color: COLORS.textMuted, fontSize: 12, lineHeight: 16, marginTop: 2 },
  rowTitle: { color: COLORS.text, fontSize: 14, fontWeight: '700' },
  secret: { backgroundColor: COLORS.bgMuted, borderRadius: 12, color: COLORS.text, fontSize: 12, lineHeight: 18, padding: 12 },
  section: { color: COLORS.textMuted, fontSize: 11, fontWeight: '700', letterSpacing: 1, marginBottom: 8, marginTop: 18 },
  sheetBody: { gap: 10 },
  shell: { backgroundColor: COLORS.bg, flex: 1 },
  title: { color: COLORS.text, fontSize: 18, fontWeight: '800', textAlign: 'center' },
  wipeBtn: {
    alignItems: 'center',
    backgroundColor: COLORS.redSoft,
    borderColor: '#FECACA',
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'center',
    paddingVertical: 14,
  },
  wipeCard: { gap: 10 },
  wipeHint: { color: COLORS.textMuted, fontSize: 12, lineHeight: 17 },
  wipeInput: { backgroundColor: COLORS.bgMuted, borderRadius: 12, fontSize: 14, padding: 12 },
  wipeText: { color: COLORS.red, fontSize: 14, fontWeight: '800' },
  wipeWrap: { marginTop: 18 },
});
