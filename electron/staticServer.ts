import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

export interface StaticServerHandle {
  server: http.Server;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.cur': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.py': 'text/x-python; charset=utf-8',
  '.swf': 'application/x-shockwave-flash',
  '.bin': 'application/octet-stream',
  '.tflite': 'application/octet-stream',
  '.task': 'application/octet-stream',
  '.fil': 'application/octet-stream',
  '.val': 'application/octet-stream',
  '.tri': 'application/octet-stream',
  '.lin': 'application/octet-stream',
  '.one': 'application/octet-stream',
  '.len': 'application/octet-stream',
  '.key': 'application/octet-stream',
  '.ent': 'application/octet-stream',
};

export function getMimeTypeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function sendPlainError(
  res: http.ServerResponse,
  statusCode: number,
  message: string
): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(message);
}

function hasTraversalSegment(rawPath: string): boolean {
  return rawPath.replace(/\\/g, '/').split('/').includes('..');
}

function parseRangeHeader(
  rangeHeader: string,
  totalSize: number
): { start: number; end: number } | 'invalid' | null {
  if (!rangeHeader.startsWith('bytes=')) {
    return null;
  }
  const spec = rangeHeader.slice('bytes='.length).split(',')[0].trim();
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) {
    return 'invalid';
  }

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  if (startStr === '' && endStr === '') {
    return 'invalid';
  }

  if (startStr === '') {
    const suffixLength = Number(endStr);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) {
      return 'invalid';
    }
    const start = Math.max(0, totalSize - suffixLength);
    const end = Math.max(start, totalSize - 1);
    return { start, end };
  }

  const start = Number(startStr);
  const end = endStr === '' ? totalSize - 1 : Number(endStr);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    start >= totalSize
  ) {
    return 'invalid';
  }
  return { start, end: Math.min(end, totalSize - 1) };
}

export async function startStaticServer(rootDir: string): Promise<StaticServerHandle> {
  const resolvedRoot = path.resolve(rootDir);

  const server = http.createServer((req, res) => {
    void handleRequest(resolvedRoot, req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind static server to an ephemeral port on 127.0.0.1');
  }

  const host = '127.0.0.1';
  const port = address.port;
  const url = `http://${host}:${port}/`;

  return {
    server,
    host,
    port,
    url,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function handleRequest(
  resolvedRoot: string,
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<void> {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    sendPlainError(res, 405, 'Method Not Allowed');
    return;
  }

  const rawReqUrl = req.url || '/';
  const rawPathname = rawReqUrl.split('?')[0].split('#')[0];

  // Reject directory traversal segments before WHATWG URL normalization collapses dot segments
  if (rawPathname.includes('\0') || hasTraversalSegment(rawPathname)) {
    sendPlainError(res, 403, 'Forbidden');
    return;
  }

  let decodedRawPathname: string;
  try {
    decodedRawPathname = decodeURIComponent(rawPathname);
  } catch {
    sendPlainError(res, 400, 'Bad Request');
    return;
  }

  if (decodedRawPathname.includes('\0')) {
    sendPlainError(res, 400, 'Bad Request');
    return;
  }

  if (hasTraversalSegment(decodedRawPathname)) {
    sendPlainError(res, 403, 'Forbidden');
    return;
  }

  const normalized = decodedRawPathname.replace(/\\/g, '/');

  const relUrl = normalized.replace(/^\/+/, '') || 'index.html';
  let filePath = path.resolve(resolvedRoot, relUrl);

  const relativeToRoot = path.relative(resolvedRoot, filePath);
  if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
    sendPlainError(res, 403, 'Forbidden');
    return;
  }

  try {
    let stat = await fs.promises.stat(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      stat = await fs.promises.stat(filePath);
    }
    if (!stat.isFile()) {
      sendPlainError(res, 404, 'Not Found');
      return;
    }

    const mimeType = getMimeTypeForPath(filePath);
    const isHtml = mimeType.startsWith('text/html');
    const cacheControl = isHtml ? 'no-cache' : 'public, max-age=3600';

    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string' && stat.size > 0) {
      const range = parseRangeHeader(rangeHeader, stat.size);
      if (range === 'invalid') {
        res.writeHead(416, {
          'Content-Range': `bytes */${stat.size}`,
          'X-Content-Type-Options': 'nosniff',
        });
        res.end();
        return;
      }
      if (range) {
        const chunkLength = range.end - range.start + 1;
        res.writeHead(206, {
          'Content-Type': mimeType,
          'Content-Length': String(chunkLength),
          'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': cacheControl,
          'X-Content-Type-Options': 'nosniff',
        });
        if (method === 'HEAD') {
          res.end();
          return;
        }
        streamFile(filePath, res, { start: range.start, end: range.end });
        return;
      }
    }

    res.writeHead(200, {
      'Content-Type': mimeType,
      'Content-Length': String(stat.size),
      'Accept-Ranges': 'bytes',
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    });

    if (method === 'HEAD') {
      res.end();
      return;
    }

    streamFile(filePath, res);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      sendPlainError(res, 404, 'Not Found');
      return;
    }
    sendPlainError(res, 500, 'Internal Server Error');
  }
}

function streamFile(
  filePath: string,
  res: http.ServerResponse,
  range?: { start: number; end: number }
): void {
  const stream = range
    ? fs.createReadStream(filePath, { start: range.start, end: range.end })
    : fs.createReadStream(filePath);

  stream.on('error', () => {
    if (!res.headersSent) {
      sendPlainError(res, 500, 'Internal Server Error');
    } else {
      res.destroy();
    }
  });

  res.on('close', () => {
    if (!stream.destroyed) {
      stream.destroy();
    }
  });

  stream.pipe(res);
}
