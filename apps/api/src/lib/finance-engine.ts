/** Client for the Python finance engine. Short timeout, bounded retries (every endpoint is a pure computation, so retrying is safe). */
import { env } from '../config/env.js';
import { AppError } from './errors.js';
import { fetchWithRetry } from './http-client.js';
import { signServiceToken } from './service-token.js';

export async function callEngine<T>(path: string, body: unknown, subject: string, requestId?: string): Promise<T> {
  try {
    const res = await fetchWithRetry(
      `${env.FINANCE_ENGINE_URL}${path}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${await signServiceToken(subject)}`,
          ...(requestId ? { 'X-Request-Id': requestId } : {}),
        },
        body: JSON.stringify(body),
      },
      { timeoutMs: 5_000, retries: 2, baseDelayMs: 150 },
    );
    return ((await res.json()) as { data: T }).data;
  } catch {
    throw new AppError(503, 'FINANCE_ENGINE_UNAVAILABLE', 'The analytics service is unavailable. Try again shortly; no data was changed.');
  }
}
