/**
 * Shared signing-modal helpers (pure — unit-tested).
 *
 * Every on-chain activity in the wallet (Send, Swap, Create Lock, Claim,
 * Claim Stage, Request/Execute Break) signs through ONE bottom-sheet
 * modal (components/SignTransactionModal.tsx). The session password is
 * typed ONLY inside that modal — never in a field sitting on a page —
 * and is never stored, logged or kept after the modal closes. A wrong
 * password throws at decrypt time (see lib/wallet.ts unlockWallet /
 * lib/crypto.ts decryptSecret) and nothing is sent.
 */

/** The session password is at least 8 characters (see lib/crypto.ts
 *  assertStrongPassword). Shorter input cannot be right — reject it in
 *  the modal before touching the wallet. */
export function validateSignPassword(password: string): string | null {
  if (!password || password.length < 8) return 'Enter your session password (at least 8 characters).';
  return null;
}

/** True when an error is a wrong-password decrypt failure: the modal
 *  shows "Wrong password — nothing was sent" and keeps the user on the
 *  review step instead of treating it as a chain error. */
export function isWrongPasswordError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /wrong password/i.test(msg);
}

/**
 * Plain-language signing errors (2026-11-29: a swap failed at signing
 * and the user only ever saw the red catch-all "Signing failed —
 * nothing was sent", which said nothing about what actually went
 * wrong — wrong password, stale quote, no network, or a reverted tx
 * all collapsed into one dead end).
 *
 * Every signing failure anywhere in the app goes through this: it maps
 * an error to ONE plain message the user can act on, never a raw error
 * string, never a contract address, never a code. Messages this
 * codebase itself throws in plain language (the "did not go through"
 * family) pass through unchanged. Everything unrecognised becomes the
 * generic retry message — never the raw text.
 */
export function classifySignError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  // Our own plain messages — already safe to show.
  if (/did not go through/i.test(msg)) return msg;
  if (/wrong password/i.test(msg)) return 'Wrong password — nothing was sent. Try again.';
  if (/stale|out of date/i.test(msg)) {
    return 'This quote is out of date — get a fresh quote and try again. Nothing was sent.';
  }
  if (/insufficient|not enough to pay|not enough balance/i.test(msg)) {
    return 'Not enough balance to cover this and the network fee. Nothing was sent.';
  }
  if (/not available|unavailable|not supported|no .*? wallet stored|no wallet stored/i.test(msg)) {
    return 'This is not available on this network right now. Nothing was sent.';
  }
  if (/network|timeout|timed out|fetch failed|connection|offline|RPC|rate limit|too many requests/i.test(msg)) {
    return 'The network could not be reached. Nothing was sent. Try again.';
  }
  if (/user rejected|rejected/i.test(msg)) {
    return 'The transaction was not approved. Nothing was sent.';
  }
  return 'Something went wrong — nothing was sent. Try again.';
}

/**
 * A mined receipt with status 0 means the transaction ran out of gas
 * or reverted on-chain: it was mined, but nothing it was supposed to
 * do happened. Without this check the app reported such a tx as a
 * success (hash + block number) — and, just as badly, a failure in
 * the code AFTER a broadcast used to surface as "Signing failed" even
 * though the money had moved. Callers pass their own plain message;
 * only an explicit status of 0 throws — a missing status (mocks,
 * older providers) is treated as success.
 */
export function assertReceiptOk(
  receipt: { status?: number | null } | null | undefined,
  failedMessage: string,
): void {
  if (receipt && receipt.status === 0) throw new Error(failedMessage);
}

/** The shape waitForReceipt needs from a broadcast tx — its hash /
 *  block / logs when it mines, its status to tell success from a
 *  revert. An ethers TransactionReceipt satisfies it. */
export interface MinedReceipt {
  status?: number | null;
  hash?: string;
  blockNumber?: number | null;
  // Readonly on purpose: an ethers TransactionReceipt carries
  // `readonly Log[]` with `readonly` topics, which must stay
  // assignable to this shape.
  logs?: readonly { topics: readonly string[]; data: string }[];
}

/**
 * Wait for a broadcast tx to mine, and report a reverted receipt
 * with the caller's plain message.
 *
 * ROOT CAUSE (2026-11-29): ethers v6 `tx.wait()` itself THROWS a
 * CALL_EXCEPTION ("transaction execution reverted") when the mined
 * receipt has status 0 — it never returns the receipt, so the
 * `assertReceiptOk(await tx.wait(), …)` check after every wait()
 * was dead code for reverts. A reverted swap / send / lock / claim /
 * bridge step surfaced as that raw ethers error — which even embeds
 * the destination contract address — instead of the plain "did not
 * go through" message. The receipt rides on the thrown error, so
 * this catches it, checks its status, and throws the plain message
 * for a real revert. Anything else (network, timeout) rethrows
 * untouched, for classifySignError to map to a plain retry message.
 */
export async function waitForReceipt(
  tx: { wait: () => Promise<MinedReceipt | null> },
  failedMessage: string,
): Promise<MinedReceipt | null> {
  try {
    const receipt = await tx.wait();
    assertReceiptOk(receipt, failedMessage);
    return receipt;
  } catch (e) {
    const receipt = (e as { receipt?: { status?: number | null } } | null)?.receipt;
    if (receipt && receipt.status === 0) throw new Error(failedMessage);
    throw e;
  }
}

/** True only for 0x addresses — labels like "Set when the swap is
 *  built" are shown whole. */
export function shortAddr(addr: string, chars = 6): string {
  if (!addr || !addr.startsWith('0x') || addr.length <= chars * 2 + 3) return addr;
  return `${addr.slice(0, chars)}…${addr.slice(-4)}`;
}
