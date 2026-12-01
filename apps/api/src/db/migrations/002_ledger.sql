-- 002_ledger: double-entry ledger. Money is stored as bigint minor units (paise/cents), never floats.
--
-- Sign convention: balance_minor is kept in each account's normal-balance direction.
--   asset / expense      : balance = debits - credits
--   liability / revenue  : balance = credits - debits
-- A customer wallet is a liability (the platform owes the customer), so a credit increases it.

CREATE TABLE ledger_accounts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_number text NOT NULL UNIQUE CHECK (account_number ~ '^(FC[0-9]{10}|SYS-[A-Z_]+-[A-Z]{3})$'),
  owner_id       uuid REFERENCES users(id),
  kind           text NOT NULL CHECK (kind IN ('customer_wallet', 'provider_clearing', 'settlement_bank', 'fee_revenue', 'suspense')),
  type           text NOT NULL CHECK (type IN ('asset', 'liability', 'revenue', 'expense')),
  currency       char(3) NOT NULL CHECK (currency IN ('INR', 'USD')),
  name           text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'closed')),
  balance_minor  bigint NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wallet_has_owner CHECK ((kind = 'customer_wallet') = (owner_id IS NOT NULL)),
  CONSTRAINT wallet_is_liability CHECK (kind <> 'customer_wallet' OR type = 'liability'),
  -- The last line of defence against overdrafts: even a buggy service cannot drive a wallet negative.
  CONSTRAINT wallet_not_negative CHECK (kind <> 'customer_wallet' OR balance_minor >= 0)
);
CREATE INDEX ledger_accounts_owner_idx ON ledger_accounts (owner_id) WHERE owner_id IS NOT NULL;
CREATE UNIQUE INDEX ledger_accounts_one_system_account ON ledger_accounts (kind, currency) WHERE owner_id IS NULL;

CREATE SEQUENCE wallet_number_seq START 1000000001;

CREATE TABLE journal_transactions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type         text NOT NULL CHECK (type IN ('transfer', 'topup', 'refund', 'reversal', 'settlement', 'adjustment')),
  description  text NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
  reverses_id  uuid UNIQUE REFERENCES journal_transactions(id),   -- a journal can be reversed at most once
  created_by   uuid REFERENCES users(id),
  request_id   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reversal_points_back CHECK ((type = 'reversal') = (reverses_id IS NOT NULL))
);

CREATE TABLE ledger_entries (
  id             bigserial PRIMARY KEY,
  journal_id     uuid NOT NULL REFERENCES journal_transactions(id),
  account_id     uuid NOT NULL REFERENCES ledger_accounts(id),
  direction      text NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount_minor   bigint NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 100000000000000),
  currency       char(3) NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_entries_account_idx ON ledger_entries (account_id, created_at DESC, id DESC);
CREATE INDEX ledger_entries_journal_idx ON ledger_entries (journal_id);

-- Entries and journals are immutable. Corrections are new reversal journals, never edits.
CREATE TRIGGER ledger_entries_immutable BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER journal_transactions_immutable BEFORE UPDATE OR DELETE ON journal_transactions
  FOR EACH ROW EXECUTE FUNCTION reject_change();
CREATE TRIGGER ledger_no_truncate BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
CREATE TRIGGER journals_no_truncate BEFORE TRUNCATE ON journal_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION reject_change();

-- On insert: the entry's currency must match its account, and the account's cached balance moves.
CREATE FUNCTION apply_ledger_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  acct ledger_accounts%ROWTYPE;
  delta bigint;
BEGIN
  SELECT * INTO acct FROM ledger_accounts WHERE id = NEW.account_id;
  IF acct.currency <> NEW.currency THEN
    RAISE EXCEPTION 'entry currency % does not match account currency %', NEW.currency, acct.currency USING ERRCODE = '23514';
  END IF;
  IF acct.status = 'closed' THEN
    RAISE EXCEPTION 'account % is closed', acct.account_number USING ERRCODE = '23514';
  END IF;
  delta := CASE
    WHEN acct.type IN ('asset', 'expense') THEN CASE WHEN NEW.direction = 'debit' THEN NEW.amount_minor ELSE -NEW.amount_minor END
    ELSE CASE WHEN NEW.direction = 'credit' THEN NEW.amount_minor ELSE -NEW.amount_minor END
  END;
  UPDATE ledger_accounts SET balance_minor = balance_minor + delta WHERE id = NEW.account_id;
  RETURN NEW;
END $$;
CREATE TRIGGER ledger_entries_apply AFTER INSERT ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION apply_ledger_entry();

-- At COMMIT: every journal must have at least two entries, one currency, and debits = credits.
CREATE FUNCTION check_journal_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  debits bigint; credits bigint; n integer; currencies integer;
BEGIN
  SELECT coalesce(sum(amount_minor) FILTER (WHERE direction = 'debit'), 0),
         coalesce(sum(amount_minor) FILTER (WHERE direction = 'credit'), 0),
         count(*), count(DISTINCT currency)
    INTO debits, credits, n, currencies
    FROM ledger_entries WHERE journal_id = NEW.journal_id;
  IF n < 2 OR debits <> credits OR currencies <> 1 THEN
    RAISE EXCEPTION 'journal % is unbalanced (debits %, credits %, entries %, currencies %)', NEW.journal_id, debits, credits, n, currencies
      USING ERRCODE = '23514', CONSTRAINT = 'journal_balanced';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ledger_entries_balanced AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_balanced();

-- A hold reserves funds (e.g. a transfer waiting for confirmation). Available = balance - active holds.
CREATE TABLE holds (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES ledger_accounts(id),
  amount_minor  bigint NOT NULL CHECK (amount_minor > 0),
  reason        text NOT NULL,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'captured')),
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz,
  CONSTRAINT closed_when_not_active CHECK ((status = 'active') = (closed_at IS NULL))
);
CREATE INDEX holds_active_idx ON holds (account_id) WHERE status = 'active';

-- Provider payouts of collected top-ups to the platform's bank account.
CREATE TABLE settlements (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider                text NOT NULL,
  provider_settlement_id  text NOT NULL,
  currency                char(3) NOT NULL,
  amount_minor            bigint NOT NULL CHECK (amount_minor > 0),
  item_count              integer NOT NULL CHECK (item_count > 0),
  status                  text NOT NULL CHECK (status IN ('pending', 'settled', 'failed')),
  failure_reason          text,
  journal_id              uuid REFERENCES journal_transactions(id),
  created_by              uuid REFERENCES users(id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  closed_at               timestamptz,
  UNIQUE (provider, provider_settlement_id),
  CONSTRAINT settled_has_journal CHECK ((status = 'settled') = (journal_id IS NOT NULL)),
  CONSTRAINT failed_has_reason CHECK (status <> 'failed' OR failure_reason IS NOT NULL)
);
