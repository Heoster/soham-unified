/**
 * Failure that knows its own name.
 *
 * A workflow run that dies with "TypeError: fetch failed" tells whoever reads the
 * Render dashboard nothing about whether the question was bad, the backend was
 * down, or a provider changed its response shape. Every failure this service
 * raises on purpose carries a stable `code`, a message that names the cause, and
 * a `retryable` flag that decides whether a task's retry policy is worth the wait.
 */

export type ResearchErrorCode =
  | 'BAD_REQUEST'
  | 'BACKEND_UNAVAILABLE'
  | 'BACKEND_REJECTED'
  | 'MODEL_FAILED'
  | 'PLAN_UNREADABLE'
  | 'SYNTHESIS_UNREADABLE'
  | 'NO_SOURCES'
  | 'NO_EVIDENCE'
  | 'BUDGET_EXHAUSTED';

export class ResearchError extends Error {
  readonly code: ResearchErrorCode;
  readonly retryable: boolean;
  readonly details: Record<string, unknown>;

  constructor(
    code: ResearchErrorCode,
    message: string,
    options: { retryable?: boolean; details?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    super(message);
    this.name = 'ResearchError';
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.details = options.details ?? {};
    if (options.cause !== undefined) this.cause = options.cause;
  }

  toJSON(): Record<string, unknown> {
    return { code: this.code, message: this.message, retryable: this.retryable, ...this.details };
  }
}

/** True for anything worth another attempt: network blips, 5xx, 429. */
export function isRetryable(error: unknown): boolean {
  if (error instanceof ResearchError) return error.retryable;
  const message = error instanceof Error ? error.message : String(error);
  return /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|fetch failed|timed out/i.test(message);
}

/** A one-line description safe to put in a run's results or a log. */
export function describeError(error: unknown): string {
  if (error instanceof ResearchError) return `${error.code}: ${error.message}`;
  if (error instanceof Error) return error.message;
  return String(error);
}
