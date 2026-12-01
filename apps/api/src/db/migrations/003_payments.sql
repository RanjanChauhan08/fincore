-- 003_payments: beneficiaries, transfers, payment intents, refunds, disputes, provider events.

CREATE TABLE beneficiaries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid NOT NULL REFERENCES users(id),
  account_id  uuid NOT NULL REFERENCES ledger_accounts(id),
  nickname    text NOT NULL CHECK (length(nickname) BETWEEN 1 AND 60),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  removed_at  timestamptz
);
CREATE UNIQUE INDEX beneficiaries_one_active ON beneficiaries (owner_id, account_id) WHERE status = 'active';

CREATE TABLE transfers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id         uuid NOT NULL REFERENCES users(id),
  from_account_id  uuid NOT NULL REFERENCES ledger_accounts(id),
  to_account_id    uuid NOT NULL REFERENCES ledger_accounts(id),
  beneficiary_id   uuid REFERENCES beneficiaries(id),
  amount_minor     bigint NOT NULL CHECK (amount_minor > 0),
  fee_minor        bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  currency         char(3) NOT NULL,
  note             text CHECK (length(note) <= 140),
  status           text NOT NULL CHECK (status IN ('pending_confirmation', 'completed', 'failed', 'cancelled', 'reversed')),
  failure_code     text,
  idempotency_key  text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9_-]{8,100}$'),
  request_hash     text NOT NULL,
  hold_id          uuid REFERENCES holds(id),
  journal_id       uuid UNIQUE REFERENCES journal_transactions(id),
  reversal_journal_id uuid UNIQUE REFERENCES journal_transactions(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- The same key from the same customer can only ever create one transfer, even under concurrent retries.
  UNIQUE (owner_id, idempotency_key),
  CONSTRAINT different_accounts CHECK (from_account_id <> to_account_id),
  CONSTRAINT completed_has_journal CHECK (status NOT IN ('completed', 'reversed') OR journal_id IS NOT NULL),
  CONSTRAINT reversed_has_reversal CHECK ((status = 'reversed') = (reversal_journal_id IS NOT NULL)),
  CONSTRAINT failed_has_code CHECK (status <> 'failed' OR failure_code IS NOT NULL)
);
CREATE INDEX transfers_owner_idx ON transfers (owner_id, created_at DESC, id DESC);
CREATE INDEX transfers_to_idx ON transfers (to_account_id, created_at DESC);
CREATE INDEX transfers_status_idx ON transfers (status, created_at DESC);

-- A top-up collected through the payment provider (test mode only).
CREATE TABLE payment_intents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id            uuid NOT NULL REFERENCES users(id),
  account_id          uuid NOT NULL REFERENCES ledger_accounts(id),
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  currency            char(3) NOT NULL,
  status              text NOT NULL CHECK (status IN ('requires_confirmation', 'processing', 'succeeded', 'failed', 'canceled')),
  provider            text NOT NULL,
  provider_intent_id  text NOT NULL,
  idempotency_key     text NOT NULL,
  request_hash        text NOT NULL,
  journal_id          uuid UNIQUE REFERENCES journal_transactions(id),
  refunded_minor      bigint NOT NULL DEFAULT 0,
  settlement_id       uuid REFERENCES settlements(id),
  failure_reason      text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_intent_id),
  UNIQUE (owner_id, idempotency_key),
  CONSTRAINT refund_within_amount CHECK (refunded_minor BETWEEN 0 AND amount_minor),
  CONSTRAINT succeeded_has_journal CHECK ((status = 'succeeded') = (journal_id IS NOT NULL))
);
CREATE INDEX payment_intents_owner_idx ON payment_intents (owner_id, created_at DESC, id DESC);
CREATE INDEX payment_intents_unsettled_idx ON payment_intents (currency) WHERE status = 'succeeded' AND settlement_id IS NULL;

CREATE TABLE refunds (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_intent_id   uuid NOT NULL REFERENCES payment_intents(id),
  amount_minor        bigint NOT NULL CHECK (amount_minor > 0),
  reason              text NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  status              text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  provider_refund_id  text NOT NULL UNIQUE,
  journal_id          uuid UNIQUE REFERENCES journal_transactions(id),
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT refund_succeeded_has_journal CHECK ((status = 'succeeded') = (journal_id IS NOT NULL))
);

-- Every webhook received, verified or not. The unique key is what makes duplicate deliveries harmless.
CREATE TABLE provider_events (
  id                 bigserial PRIMARY KEY,
  provider           text NOT NULL,
  provider_event_id  text NOT NULL,
  type               text NOT NULL,
  object_id          text,
  payload            jsonb NOT NULL,
  received_at        timestamptz NOT NULL DEFAULT now(),
  processed_at       timestamptz,
  outcome            text CHECK (outcome IN ('applied', 'ignored', 'flagged')),
  detail             text,
  UNIQUE (provider, provider_event_id)
);

-- The simulated provider's own records ("their side" of reconciliation). A real provider keeps this remotely.
CREATE TABLE sim_provider_objects (
  id          text PRIMARY KEY,
  type        text NOT NULL CHECK (type IN ('payment_intent', 'refund', 'payout')),
  amount_minor bigint NOT NULL,
  currency    char(3) NOT NULL,
  status      text NOT NULL,
  metadata    jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE disputes (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id           uuid NOT NULL REFERENCES users(id),
  transfer_id        uuid REFERENCES transfers(id),
  payment_intent_id  uuid REFERENCES payment_intents(id),
  reason             text NOT NULL CHECK (reason IN ('unauthorized', 'wrong_amount', 'not_received', 'duplicate', 'other')),
  description        text NOT NULL CHECK (length(description) BETWEEN 10 AND 1000),
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'under_review', 'resolved_customer', 'resolved_rejected')),
  assigned_to        uuid REFERENCES users(id),
  resolution_note    text,
  version            integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT one_target CHECK ((transfer_id IS NULL) <> (payment_intent_id IS NULL)),
  CONSTRAINT resolved_has_note CHECK (status NOT LIKE 'resolved_%' OR resolution_note IS NOT NULL)
);
CREATE UNIQUE INDEX disputes_one_open_per_transfer ON disputes (transfer_id) WHERE transfer_id IS NOT NULL AND status IN ('open', 'under_review');
CREATE UNIQUE INDEX disputes_one_open_per_payment ON disputes (payment_intent_id) WHERE payment_intent_id IS NOT NULL AND status IN ('open', 'under_review');
CREATE INDEX disputes_status_idx ON disputes (status, created_at DESC);
