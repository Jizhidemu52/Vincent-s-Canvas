import { readProviderSubmissionDiagnostics } from "./provider-submission-transport";

/** A provider explicitly rejected this submission before creating paid work. */
export class ProviderSubmissionRejected extends Error {
  readonly httpStatus?: number;
  private readonly retryAfterMs: number;

  constructor(message: string, response?: Response) {
    super(message);
    this.httpStatus = response?.status;
    const header = response?.headers.get("retry-after")?.trim() ?? "";
    const milliseconds = /^\d+$/.test(header) ? Number(header) * 1000
      : /^[A-Z][a-z]{2}, /.test(header) ? Date.parse(header) - Date.now() : 0;
    this.retryAfterMs = Number.isNaN(milliseconds) ? 0 : Math.max(0, milliseconds);
  }

  retryDelay(attempts: number) {
    if (this.httpStatus !== 429 || attempts < 1 || attempts >= 3 || this.retryAfterMs > 900_000) return null;
    return Math.max(this.retryAfterMs, 15_000 * 2 ** (attempts - 1));
  }
}

export function isDefinitiveSubmissionRejection(status: number) {
  // Timeouts/conflicts and 5xx can occur after acceptance. Never infer failure from those.
  return [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(status);
}

export function submissionWasNotSent(error: unknown) {
  const phase = readProviderSubmissionDiagnostics(error)?.phase;
  return phase === "initial_tls" || phase === "preflight";
}
