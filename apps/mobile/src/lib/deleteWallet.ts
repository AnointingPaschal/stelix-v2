/**
 * DELETE WALLET — local-data cleanup for one wallet.
 *
 * The wallet's keys are deleted by wallet.ts removeWallet (called
 * through AppContext). This file removes that wallet's LOCAL data
 * only: its imported-token list, its hidden-token set + display
 * details, and its local transaction history. Every other wallet's
 * data is untouched, and the shared address book, watchlist and
 * settings stay — they belong to the device, not to one wallet.
 *
 * On-chain funds are never touched: removing a wallet from this
 * phone does not move any money, and the recovery phrase brings the
 * wallet back any time.
 *
 * Best-effort throughout: a storage failure never blocks the key
 * deletion or throws to the caller.
 */
import { clearImportedTokensForWallet } from './balances';
import { clearHiddenTokensForWallet } from './importToken';
import { clearLocalHistoryForWallet } from './localHistory';

export async function clearWalletLocalData(input: {
  address: string;
  solanaAddress?: string | null;
}): Promise<void> {
  const owners = [input.address, input.solanaAddress].filter(
    (a): a is string => typeof a === 'string' && a.trim() !== '',
  );
  const jobs: Promise<void>[] = [];
  for (const owner of owners) {
    jobs.push(clearImportedTokensForWallet(owner));
    jobs.push(clearHiddenTokensForWallet(owner));
    jobs.push(clearLocalHistoryForWallet(owner));
  }
  await Promise.allSettled(jobs);
}
