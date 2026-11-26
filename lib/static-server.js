import fs from 'node:fs';
import path from 'node:path';

const MIME_TYPES = Object.freeze({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.sav': 'application/octet-stream',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.wasm': 'application/wasm',
    '.map': 'application/json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8'
});

const DEFAULT_PREFIXES = Object.freeze(['js/', 'css/', 'vendor/', 'assets/']);

function resolveInside(root, relativePath) {
    const candidate = path.resolve(root, relativePath);
    if (candidate !== root && !candidate.startsWith(root + path.sep)) return null;
    return candidate;
}

function isFile(filePath) {
    try {
        return fs.statSync(filePath).isFile();
    } catch {
        return false;
    }
}

function sendFile(req, res, filePath, cacheControl) {
    let stat;
    try {
        stat = fs.statSync(filePath);
    } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
    }
    res.writeHead(200, {
        'Content-Type': MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': cacheControl
    });
    if (req.method === 'HEAD') {
        res.end();
        return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error');
    });
    stream.pipe(res);
}

export function createStaticHandler({
    rootDir = null, staticDir = null, templateDir = null,
    indexFile = 'index.html', allowedPrefixes = null, fallbackToIndex = false
} = {}) {
    const root = path.resolve(rootDir || templateDir || staticDir || process.cwd());
    const legacyStaticRoot = staticDir ? path.resolve(staticDir) : null;
    const indexFilepath = path.join(root, indexFile);
    const prefixes = allowedPrefixes || (rootDir ? DEFAULT_PREFIXES : null);

    return function handleRequest(req, res) {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'SAMEORIGIN');
        res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');

        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Method Not Allowed');
            return;
        }

        let pathname;
        try {
            pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        } catch {
            res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Bad Request');
            return;
        }

        if (pathname.split(/[\\/]/).includes('..') || pathname.includes('\0')) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Forbidden');
            return;
        }

        if (pathname === '/favicon.ico') {
            res.writeHead(204);
            res.end();
            return;
        }

        if (pathname === '/' || pathname === `/${indexFile}`) {
            sendFile(req, res, indexFilepath, 'no-cache');
            return;
        }

        if (pathname.startsWith('/static/') && legacyStaticRoot) {
            const filePath = resolveInside(legacyStaticRoot, pathname.slice('/static/'.length));
            if (filePath && isFile(filePath)) {
                sendFile(req, res, filePath, 'public, max-age=300');
                return;
            }
        }

        const relativePath = pathname.replace(/^\/+/, '');
        const filePath = resolveInside(root, relativePath);
        if (filePath && isFile(filePath) &&
            (!prefixes || prefixes.some(prefix => relativePath.startsWith(prefix)))) {
            sendFile(req, res, filePath, 'public, max-age=300');
            return;
        }
        if (fallbackToIndex && !path.extname(relativePath)) {
            sendFile(req, res, indexFilepath, 'no-cache');
            return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
    };
}
