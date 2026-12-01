import client from 'prom-client';

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

export const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

export const jobsProcessed = new client.Counter({
  name: 'jobs_processed_total',
  help: 'Background jobs processed, by queue and outcome',
  labelNames: ['queue', 'outcome'] as const,
  registers: [registry],
});

export const moneyMovements = new client.Counter({
  name: 'fincore_money_movements_total',
  help: 'Ledger postings by journal type and outcome',
  labelNames: ['type', 'outcome'] as const,
  registers: [registry],
});

export const webhookEvents = new client.Counter({
  name: 'fincore_webhook_events_total',
  help: 'Provider webhook deliveries by outcome (applied, duplicate, rejected, flagged, ignored)',
  labelNames: ['outcome'] as const,
  registers: [registry],
});
