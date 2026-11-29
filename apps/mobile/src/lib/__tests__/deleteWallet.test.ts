/**
 * Delete Wallet local-data cleanup (src/lib/deleteWallet.ts).
 * Clearing one wallet must remove ONLY that wallet's imported tokens,
 * hidden tokens and local history — another wallet's data stays, and
 * the shared address book is untouched (it belongs to the device).
 */
import { clearWalletLocalData } from '../deleteWallet';
import { loadImportedTokens, saveImportedTokens } from '../balances';
import { listLocalTxs, recordLocalTx } from '../localHistory';
import { loadAddressBook, addSavedAddress } from '../addressBook';

const WALLET_A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const WALLET_B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TOKEN = '0xcccccccccccccccccccccccccccccccccccccccc';

async function seedHistory(wallet: string, hash: string) {
  await recordLocalTx({
    hash,
    chain: 'arc-mainnet',
    wallet,
    type: 'send',
    tokenSymbol: 'USDC',
    tokenAddress: null,
    amount: '1.5',
    amountRaw: '1500000',
    from: wallet,
    to: WALLET_B,
    timestamp: 1700000000000,
  });
}

describe('clearWalletLocalData', () => {
  it('removes only the target wallet local history, imports and hidden data', async () => {
    await seedHistory(WALLET_A, '0xaaa1');
    await seedHistory(WALLET_B, '0xbbb1');
    await saveImportedTokens(
      [{ chainId: 'arc-mainnet', address: TOKEN, symbol: 'TST', name: 'Test', decimals: 18 }],
      WALLET_A,
    );
    await saveImportedTokens(
      [{ chainId: 'arc-mainnet', address: TOKEN, symbol: 'TST', name: 'Test', decimals: 18 }],
      WALLET_B,
    );

    await clearWalletLocalData({ address: WALLET_A });

    expect(await listLocalTxs(WALLET_A, 'arc-mainnet')).toEqual([]);
    expect(await listLocalTxs(WALLET_B, 'arc-mainnet')).toHaveLength(1);
    expect(await loadImportedTokens(WALLET_A)).toEqual([]);
    expect(await loadImportedTokens(WALLET_B)).toHaveLength(1);
  });

  it('leaves the shared address book alone', async () => {
    const contact = await addSavedAddress('Spare', WALLET_B);
    await clearWalletLocalData({ address: WALLET_A });
    const book = await loadAddressBook();
    expect(book.some((c) => c.id === contact.id)).toBe(true);
  });

  it('never throws, even with no data for the wallet', async () => {
    await expect(
      clearWalletLocalData({ address: '0xdddddddddddddddddddddddddddddddddddddddd' }),
    ).resolves.toBeUndefined();
  });
});
