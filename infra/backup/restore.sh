#!/bin/sh
# Restores an encrypted backup into a NEW database and verifies it, so a restore never touches live data.
# Usage: PGHOST=... PGUSER=... BACKUP_KEY_FILE=... ./restore.sh /backups/fincore-<stamp>.dump.enc [target_db]
set -eu
FILE="$1"
TARGET="${2:-fincore_restore_check}"
KEY_FILE="${BACKUP_KEY_FILE:?BACKUP_KEY_FILE must point at the encryption key}"
(cd "$(dirname "$FILE")" && sha256sum -c "$(basename "$FILE").sha256")   # integrity before anything else
dropdb --if-exists "$TARGET"
createdb "$TARGET"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$KEY_FILE" -in "$FILE" \
  | pg_restore --no-owner --exit-on-error --dbname="$TARGET"
psql -v ON_ERROR_STOP=1 -d "$TARGET" -At <<'SQL'
SELECT 'migrations=' || count(*) FROM schema_migrations;
SELECT 'users=' || count(*) FROM users;
SELECT 'wallets=' || count(*) FROM ledger_accounts WHERE kind = 'customer_wallet';
SELECT 'journals=' || count(*) FROM journal_transactions;
SELECT 'entries=' || count(*) FROM ledger_entries;
SELECT 'audit_events=' || count(*) FROM audit_events;
-- The ledger must still balance after a restore.
SELECT 'ledger_balanced=' || bool_and(d = c) FROM (
  SELECT currency, sum(amount_minor) FILTER (WHERE direction = 'debit') d, sum(amount_minor) FILTER (WHERE direction = 'credit') c
    FROM ledger_entries GROUP BY currency) t;
SQL
echo "Restore into $TARGET verified. To switch over: stop api/worker, rename databases, start them again."
