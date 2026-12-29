/** 不正な要求 */
export class RequestError extends Error {}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
