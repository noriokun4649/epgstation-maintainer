const TIMEOUT = 10_000;
const MAX_ERROR_LENGTH = 200;

export async function request(url: string, method = 'GET', timeout = TIMEOUT): Promise<Response> {
  const response = await fetch(url, { method, signal: AbortSignal.timeout(timeout) });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, MAX_ERROR_LENGTH);
    throw new Error(`HTTP ${response.status}: ${detail}`);
  }
  return response;
}

export async function requestJson<Result>(url: string): Promise<Result> {
  return await (await request(url)).json() as Result;
}
