// Pages 2..N a few at a time, waiting out a 429 (page 1 uses retryOn429 too): the API allows 20 requests
// per 5 s per IP, and one 429 used to fail the whole list (M-34).
import axios from "axios";

const CONCURRENCY = 4;
const MAX_429_RETRIES = 2;
// The limiter's window. Browsers can't read Retry-After (not CORS-exposed).
const DEFAULT_WAIT_MS = 5000;

/** fn(), retried after a wait each time it fails with a 429, up to `retries` times. */
export async function retryOn429<T>(fn: () => Promise<T>, retries = MAX_429_RETRIES): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!axios.isAxiosError(error) || error.response?.status !== 429 || attempt >= retries) throw error;
      const seconds = Number(error.response.headers?.["retry-after"]);
      await new Promise((r) => setTimeout(r, seconds > 0 ? Math.min(seconds, 10) * 1000 : DEFAULT_WAIT_MS));
    }
  }
}

/** Results of fetchPage(2..lastPage), in page order. */
export async function fetchRemainingPages<T>(lastPage: number, fetchPage: (page: number) => Promise<T>): Promise<T[]> {
  const pages = Array.from({ length: Math.max(0, lastPage - 1) }, (_, i) => i + 2);
  const results: T[] = new Array(pages.length);
  let next = 0;
  const worker = async () => {
    while (next < pages.length) {
      const i = next++;
      results[i] = await retryOn429(() => fetchPage(pages[i]));
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pages.length) }, worker));
  return results;
}
