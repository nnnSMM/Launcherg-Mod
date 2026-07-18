export const EXTERNAL_REQUEST_TIMEOUT_MS = 60_000;

export const withRequestTimeout = async <T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs = EXTERNAL_REQUEST_TIMEOUT_MS,
): Promise<T> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await operation(controller.signal);
  } finally {
    clearTimeout(timeout);
  }
};
