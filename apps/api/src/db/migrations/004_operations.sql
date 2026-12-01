-- 004_operations: risk alerts, reconciliation, notifications, transactional outbox, failed jobs.

CREATE TABLE risk_alerts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid REFERENCES users(id),
  rule         text NOT NULL,
  severity     text NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  score        integer NOT NULL CHECK (score BETWEEN 0 AND 100),
  reason       text NOT NULL,
  details      jsonb NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'dismissed', 'escalated')),
  dedupe_key   text NOT NULL UNIQUE,     -- the same rule for the same customer in the same window alerts once
  reviewed_by  uuid REFERENCES users(id),
  reviewed_at  timestamptz,
  review_note  text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX risk_alerts_status_idx ON risk_alerts (status, created_at DESC);

CREATE TABLE reconciliation_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider      text NOT NULL,
  currency      char(3) NOT NULL,
  clean         boolean NOT NULL,
  summary       jsonb NOT NULL,
  provider_total_minor bigint NOT NULL,
  ledger_total_minor   bigint NOT NULL,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reconciliation_items (
  id          bigserial PRIMARY KEY,
  run_id      uuid NOT NULL REFERENCES reconciliation_runs(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('matched', 'amount_mismatch', 'status_mismatch', 'missing_in_ledger', 'missing_at_provider', 'duplicate_at_provider')),
  ref         text NOT NULL,
  details     jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX reconciliation_items_run_idx ON reconciliation_items (run_id, kind);

-- Email/SMS sent through sandbox channels. dedupe_key stops a retried job from notifying twice.
CREATE TABLE notifications (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users(id),
  channel             text NOT NULL CHECK (channel IN ('email', 'sms')),
  template            text NOT NULL,
  subject             text NOT NULL,
  body                text NOT NULL,
  status              text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  attempts            integer NOT NULL DEFAULT 0,
  provider_message_id text,
  last_error          text,
  dedupe_key          text NOT NULL UNIQUE,
  created_at          timestamptz NOT NULL DEFAULT now(),
  sent_at             timestamptz
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_queued_idx ON notifications (created_at) WHERE status = 'queued';

-- Transactional outbox: written in the same transaction as the money movement, dispatched afterwards.
CREATE TABLE outbox_events (
  id            bigserial PRIMARY KEY,
  type          text NOT NULL,
  payload       jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz
);
CREATE INDEX outbox_events_pending_idx ON outbox_events (id) WHERE dispatched_at IS NULL;

CREATE TABLE failed_jobs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  queue       text NOT NULL,
  job_id      text NOT NULL,
  job_name    text NOT NULL,
  data        jsonb NOT NULL,
  error       text NOT NULL,
  attempts    integer NOT NULL,
  failed_at   timestamptz NOT NULL DEFAULT now(),
  retried_at  timestamptz,
  UNIQUE (queue, job_id)
);
