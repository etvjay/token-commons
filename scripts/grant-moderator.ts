/**
 * Grant the moderator role: `npm run moderator:grant -- <accountId|wallet> ...`.
 *
 * This is the only writer of `accounts.role`. There is deliberately no route,
 * button or form that sets it: a moderation power the interface can hand out is
 * a moderation power anyone who reaches the interface can ask for. A person with
 * database access runs this, and the run prints exactly which account changed.
 *
 * Arguments are account ids (`acc_...`) or Solana wallet addresses. With no
 * arguments it reads `TC_MODERATOR_ACCOUNTS` (comma separated), which is how a
 * deployment bootstraps its first moderator without a shell.
 *
 * Revoking is the same act in reverse: `--revoke` sets the role back to member.
 * The column is constrained to `member` / `moderator`, so an unknown role cannot
 * be written at all.
 */
import { config as loadEnv } from "dotenv";
loadEnv();

import { closePool, query } from "../lib/db";

interface AccountRow {
  id: string;
  display_name: string | null;
  role: string;
}

async function accountFor(token: string): Promise<AccountRow | undefined> {
  const byId = await query<AccountRow>(
    "SELECT id, display_name, role FROM accounts WHERE id = $1",
    [token],
  );
  if (byId[0]) return byId[0];
  const byWallet = await query<AccountRow>(
    `SELECT a.id, a.display_name, a.role
       FROM accounts a
       JOIN wallet_identities wi ON wi.account_id = a.id
      WHERE wi.wallet_address = $1
      LIMIT 1`,
    [token],
  );
  return byWallet[0];
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const revoke = args.includes("--revoke");
  const raw = args.filter((a) => !a.startsWith("--")).join(",") || process.env.TC_MODERATOR_ACCOUNTS || "";
  const tokens = raw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    console.error(
      "Nothing to do. Pass account ids or wallet addresses, or set TC_MODERATOR_ACCOUNTS=a,b.",
    );
    process.exitCode = 1;
    return;
  }

  const role = revoke ? "member" : "moderator";
  let changed = 0;
  for (const token of tokens) {
    const account = await accountFor(token);
    if (!account) {
      console.error(`  ! ${token}: no account with that id or wallet`);
      continue;
    }
    if (account.role === role) {
      console.log(`  · ${account.id} (${account.display_name ?? "no handle"}) is already ${role}`);
      continue;
    }
    await query("UPDATE accounts SET role = $2 WHERE id = $1", [account.id, role]);
    changed += 1;
    console.log(`  ✓ ${account.id} (${account.display_name ?? "no handle"}): ${account.role} -> ${role}`);
  }
  console.log(`${changed} account(s) set to ${role}.`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
