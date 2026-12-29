import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { errorMessage, RequestError } from '../common/errors.js';
import { JobBusyError } from '../jobs/jobs.js';
import { NotFoundError, type Application } from './application.js';

const PROJECT_ROOT = new URL('../../../', import.meta.url);
const STYLE_PATTERN = /^\/(styles\/\w+\.css)$/;
const SCRIPT_PATTERN = /^\/((?:\w+\/)*\w+\.js)$/;
const MAX_BODY_BYTES = 10_000_000;
const JSON_TYPE = 'application/json';

const STATUS = {
  ok: 200,
  badRequest: 400,
  forbidden: 403,
  notFound: 404,
  methodNotAllowed: 405,
  conflict: 409,
  unsupportedMediaType: 415,
  internalError: 500,
} as const;

/** 応答の状態コードを持つ例外 */
class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** IPアドレス、localhost、許可済みの名前だけの受け入れ(DNSリバインディング対策) */
function isAllowedHost(header: string | undefined, allowed: readonly string[]): boolean {
  const url = URL.parse(`http://${header ?? ''}`);
  if (url === null) {
    return false;
  }
  const name = url.hostname.replace(/^\[|\]$/g, '');
  return name === 'localhost' || isIP(name) !== 0 || allowed.includes(name);
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new RequestError('要求のサイズが不正');
    }
    chunks.push(chunk);
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RequestError('要求の形式が不正');
  }
  return { ...body };
}

function toStatus(error: unknown): number {
  if (error instanceof HttpError) {
    return error.status;
  }
  if (error instanceof NotFoundError) {
    return STATUS.notFound;
  }
  if (error instanceof JobBusyError) {
    return STATUS.conflict;
  }
  if (error instanceof RequestError || error instanceof SyntaxError) {
    return STATUS.badRequest;
  }
  return STATUS.internalError;
}

/** 画面用ファイルの場所と形式 */
function findAsset(path: string): { file: string; type: string } | null {
  if (path === '/') {
    return { file: 'static/index.html', type: 'text/html' };
  }
  const style = STYLE_PATTERN.exec(path)?.[1];
  if (style !== undefined) {
    return { file: `static/${style}`, type: 'text/css' };
  }
  const script = SCRIPT_PATTERN.exec(path)?.[1];
  if (script === undefined) {
    return null;
  }
  return { file: `dist/client/${script}`, type: 'text/javascript' };
}

function send(response: ServerResponse, status: number, type: string, content: string | Buffer): void {
  response.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`,
    'Content-Length': Buffer.byteLength(content),
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(content);
}

async function handle(
  application: Application, allowedHosts: readonly string[], request: IncomingMessage, response: ServerResponse,
): Promise<void> {
  if (!isAllowedHost(request.headers.host, allowedHosts)) {
    throw new HttpError(STATUS.forbidden, '許可されていないホスト名');
  }
  const path = (request.url ?? '/').replace(/\?.*$/, '');
  const asset = findAsset(path);
  let result: object;
  if (request.method === 'POST') {
    // 他サイトからの単純なPOSTの拒否
    if (request.headers['content-type']?.split(';')[0] !== JSON_TYPE) {
      throw new HttpError(STATUS.unsupportedMediaType, 'JSON以外の要求');
    }
    result = await application.post(path, await readBody(request));
  } else if (request.method !== 'GET') {
    throw new HttpError(STATUS.methodNotAllowed, '未対応のメソッド');
  } else if (asset !== null) {
    const content = await readFile(new URL(asset.file, PROJECT_ROOT)).catch(() => {
      throw new HttpError(STATUS.notFound, '存在しないファイル');
    });
    send(response, STATUS.ok, asset.type, content);
    return;
  } else {
    result = await application.get(path);
  }
  send(response, STATUS.ok, JSON_TYPE, JSON.stringify(result));
}

export function createWebServer(application: Application, allowedHosts: readonly string[]): Server {
  return createServer((request, response) => {
    handle(application, allowedHosts, request, response).catch((error: unknown) => {
      const status = toStatus(error);
      if (status === STATUS.internalError) {
        console.error(error);
      }
      send(response, status, JSON_TYPE, JSON.stringify({ error: errorMessage(error) }));
    });
  });
}
