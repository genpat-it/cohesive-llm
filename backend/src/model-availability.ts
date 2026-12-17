export interface ModelAvailabilityIssue {
  phase: 'readiness' | 'inference' | 'stream';
  code: string;
  retryable: boolean;
  httpStatus?: number;
}

export class ModelAvailabilityError extends Error {
  constructor(readonly issue: ModelAvailabilityIssue) {
    super(`Model ${issue.phase} unavailable (${issue.code})`);
    this.name = 'ModelAvailabilityError';
  }
}

const connectionCodes = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT',
  'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
  'ERR_STREAM_PREMATURE_CLOSE',
]);

export function modelAvailabilityIssue(error: unknown): ModelAvailabilityIssue | undefined {
  if (error instanceof ModelAvailabilityError) return error.issue;
  const seen = new Set<unknown>();
  const inspect = (value: unknown, depth = 0): ModelAvailabilityIssue | undefined => {
    if (!value || depth > 5 || seen.has(value)) return;
    seen.add(value);
    const info = typeof value === 'object' ? value as {code?: unknown; name?: unknown; message?: unknown; cause?: unknown; errors?: unknown} : {message: value};
    if ('cause' in info) {
      const nested = inspect(info.cause, depth + 1);
      if (nested) return nested;
    }
    for (const child of 'errors' in info && Array.isArray(info.errors) ? info.errors.slice(0, 4) : []) {
      const nested = inspect(child, depth + 1);
      if (nested) return nested;
    }
    if ('code' in info && typeof info.code === 'string' && connectionCodes.has(info.code)) {
      return {phase: info.code === 'ERR_STREAM_PREMATURE_CLOSE' || info.code === 'UND_ERR_BODY_TIMEOUT' ? 'stream' : 'inference', code: info.code, retryable: true};
    }
    if ('name' in info && info.name === 'TimeoutError') return {phase: 'inference', code: 'TIMEOUT', retryable: true};
    const message = typeof info.message === 'string' ? info.message.trim() : '';
    if (/^(?:terminated|premature close|response stream closed|socket hang up)\.?$/i.test(message)) return {phase: 'stream', code: 'STREAM_TERMINATED', retryable: true};
    if (/^(?:connection error|fetch failed|network error)\.?$/i.test(message)) return {phase: 'inference', code: 'CONNECTION_UNAVAILABLE', retryable: true};
  };
  return inspect(error);
}

export function modelHttpIssue(status: number, phase: ModelAvailabilityIssue['phase']): ModelAvailabilityIssue | undefined {
  if ((status >= 200 && status < 300) || (phase !== 'readiness' && ![401, 403, 404, 408, 429].includes(status) && status < 500)) return;
  return {phase, code: 'MODEL_HTTP_ERROR', httpStatus: status, retryable: status === 408 || status === 429 || status >= 500};
}

export function modelStreamIssue(error: unknown, finishReason?: string): ModelAvailabilityIssue | undefined {
  const transport = modelAvailabilityIssue(error);
  if (transport) return {...transport, phase: 'stream'};
  if (error === 'Stream ended without finish_reason') return {phase: 'stream', code: 'STREAM_INCOMPLETE', retryable: true};
  if (finishReason === 'network_error') return {phase: 'stream', code: 'STREAM_NETWORK_ERROR', retryable: true};
  if (finishReason === 'abort') return {phase: 'stream', code: 'STREAM_PROVIDER_ABORT', retryable: true};
  if (finishReason && error === `Provider finish_reason: ${finishReason}`) return;
  // Pi flattens SSE error payloads to strings. After successful headers the
  // phase is known, but a message alone cannot prove a transient server error.
  return {phase: 'stream', code: 'STREAM_RESPONSE_ERROR', retryable: false};
}

export async function verifyModelEndpoint(options: {url: string; model: string; context: number; signal?: AbortSignal; fetch?: typeof fetch} & ({revision: string; root?: never}|{root: string; revision?: never})) {
  const deadline = AbortSignal.timeout(10_000);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(options.url.replace(/\/$/, '') + '/models', {signal});
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const issue = modelAvailabilityIssue(error);
    throw new ModelAvailabilityError({phase: 'readiness', code: issue?.code ?? 'READINESS_FETCH_ERROR', retryable: true});
  }
  const http = modelHttpIssue(response.status, 'readiness');
  if (http) throw new ModelAvailabilityError(http);
  let models: unknown;
  try {
    models = await response.json();
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const issue = modelAvailabilityIssue(error);
    throw new ModelAvailabilityError({phase: 'readiness', code: issue?.code ?? 'INVALID_MODEL_LIST', retryable: true});
  }
  const data = (models as {data?: unknown} | null)?.data;
  const model = Array.isArray(data) ? data.find(item => item?.id === options.model) : undefined;
  if (!model || model.max_model_len !== options.context || typeof model.root !== 'string' ||
   !(options.root!==undefined?model.root===options.root:model.root.includes(options.revision))) {
    throw new ModelAvailabilityError({phase: 'readiness', code: 'MODEL_IDENTITY_MISMATCH', retryable: false});
  }
}
