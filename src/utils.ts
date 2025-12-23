import pino from "pino";

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function withErrorBoundary<T>(fn: () => Promise<T>, onError: (err: unknown) => void) {
  return fn().catch(onError);
}

export type RetryOptions = {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
};

export async function retry<T>(
  fn: () => Promise<T>,
  { maxRetries = 3, baseDelayMs = 1000, maxDelayMs = 30000 }: RetryOptions = {},
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        const delay = Math.min(baseDelayMs * 2 ** attempt, maxDelayMs);
        await sleep(delay);
      }
    }
  }
  throw lastError;
}

export function createLogger(logLevel?: string) {
  // Use pino-pretty in development/non-production environments
  const usePretty = process.env.NODE_ENV !== "production";
  
  return pino({
    level: logLevel || process.env.LOG_LEVEL || "info",
    ...(usePretty ? {
      transport: {
        target: "pino-pretty",
        options: {
          colorize: true,
          translateTime: "HH:MM:ss",
          ignore: "pid,hostname",
          singleLine: true,
        },
      },
    } : {}),
  });
}

let lastRequestTime: number = 0;

export async function fetchWithRateLimit(
  url: string | URL,
  options?: RequestInit,
  minIntervalMs: number = 200,
): Promise<Response> {
  const now = Date.now();
  const timeSinceLastRequest = now - lastRequestTime;
  
  if (timeSinceLastRequest < minIntervalMs) {
    const waitTime = minIntervalMs - timeSinceLastRequest;
    await sleep(waitTime);
  }

  let response: Response;
  try {
    response = await fetch(url, options);
  } finally {
    lastRequestTime = Date.now();
  }

  // Handle rate limiting (429 Too Many Requests)
  if (response.status === 429) {
    const retryAfter = response.headers.get("Retry-After");
    const waitSeconds = retryAfter ? parseInt(retryAfter, 10) : 60;
    await sleep(waitSeconds * 1000);
    // Retry the request once after waiting (recursively call to maintain rate limiting)
    return fetchWithRateLimit(url, options, minIntervalMs);
  }

  return response;
}
