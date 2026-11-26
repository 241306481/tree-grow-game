import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStaticHandler } from './lib/static-server.js';
import { setupLanServer } from './lib/lan-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));

function argValue(...names) {
    const args = process.argv.slice(2);
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        const name = names.find(candidate => arg === candidate || arg.startsWith(`${candidate}=`));
        if (!name) continue;
        if (arg.includes('=')) return arg.slice(arg.indexOf('=') + 1);
        const value = args[index + 1];
        return value && !value.startsWith('-') ? value : '';
    }
    return '';
}

const positionalPort = process.argv.slice(2).find(arg => /^\d+$/.test(arg));
const PORT = Number(process.env.PORT || argValue('--port', '-p') || positionalPort || 4173);
const HOST = process.env.HOST || argValue('--host', '-H') || '0.0.0.0';
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
    console.error('无效的端口号，请使用 0-65535 之间的整数（0 表示自动分配）。');
    process.exit(1);
}

const STATIC_DIR = process.env.STATIC_DIR ? path.resolve(process.env.STATIC_DIR) : path.join(ROOT, 'static');
const TEMPLATE_DIR = process.env.TEMPLATE_DIR ? path.resolve(process.env.TEMPLATE_DIR) : path.join(ROOT, 'templates');
if (!fs.existsSync(path.join(TEMPLATE_DIR, 'index.html'))) {
    console.error(`未找到 ${path.join(TEMPLATE_DIR, 'index.html')}。`);
    process.exit(1);
}
if (!fs.existsSync(STATIC_DIR)) {
    console.error(`未找到静态资源目录 ${STATIC_DIR}。`);
    process.exit(1);
}

const server = http.createServer(createStaticHandler({
    staticDir: STATIC_DIR,
    templateDir: TEMPLATE_DIR
}));
setupLanServer(server);

server.on('error', error => {
    if (error.code === 'EADDRINUSE') {
        console.error(`端口 ${PORT} 已被占用。换端口：set PORT=xxxx 后重试。`);
    } else if (error.code === 'EACCES') {
        console.error(`没有权限绑定 ${HOST}:${PORT}。1024 以下端口需要管理员权限。`);
    } else {
        console.error('[Server Error]', error.message);
    }
    process.exit(1);
});

server.listen(PORT, HOST, () => {
    const address = server.address();
    const actualPort = address && typeof address === 'object' ? address.port : PORT;
    console.log(`生长树服务已启动：http://localhost:${actualPort}`);
    const addresses = [];
    for (const entries of Object.values(os.networkInterfaces())) {
        for (const entry of entries || []) {
            if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address);
        }
    }
    for (const networkAddress of addresses) {
        console.log(`局域网访问：http://${networkAddress}:${actualPort}`);
    }
    console.log('同一房间内的玩家请使用同一地址；房主创建房间，蓝方输入房间号加入。');
});

function shutdown() {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
