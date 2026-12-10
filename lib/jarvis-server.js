/**
 * Jarvis + Danavam Unified Server
 * 
 * Serves the Jarvis UI and integrates with Danavam proxy
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const url = require('url');

// Configuration
const PORT = process.env.JARVIS_PORT || 8084;
const DANAVAM_PROXY = process.env.DANAVAM_PROXY || 'http://127.0.0.1:8083';
const DANAVAM_TOKEN = process.env.DANAVAM_TOKEN || '';
const OPENJARVIS_WRAPPER = path.join(__dirname, 'openjarvis_wrapper.py');
const PYTHON_EXE = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311', 'python.exe');

// MIME types
const MIME_TYPES = {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.eot': 'application/vnd.ms-fontobject'
};

// Jarvis subprocess
let jarvisProcess = null;
let jarvisReady = false;

// Start OpenJarvis as a background service
function startJarvisService() {
    if (!fs.existsSync(OPENJARVIS_WRAPPER)) {
        console.log('[Jarvis] Wrapper not found, skipping service start');
        return;
    }
    
    console.log('[Jarvis] Starting OpenJarvis service...');
    
    const env = {
        ...process.env,
        ANTHROPIC_API_KEY: DANAVAM_TOKEN,
        ANTHROPIC_BASE_URL: DANAVAM_PROXY,
        OPENAI_API_KEY: DANAVAM_TOKEN,
        OPENAI_BASE_URL: DANAVAM_PROXY + '/v1',
        PYTHONPATH: __dirname
    };
    
    // Start jarvis serve command for API access
    jarvisProcess = spawn(PYTHON_EXE, [OPENJARVIS_WRAPPER, 'serve', '--port', '8085', '--host', '127.0.0.1'], {
        env,
        stdio: ['ignore', 'pipe', 'pipe']
    });
    
    jarvisProcess.stdout.on('data', (data) => {
        const output = data.toString();
        console.log('[Jarvis]', output.trim());
        if (output.includes('Uvicorn running') || output.includes('Started server')) {
            jarvisReady = true;
        }
    });
    
    jarvisProcess.stderr.on('data', (data) => {
        console.error('[Jarvis ERR]', data.toString().trim());
    });
    
    jarvisProcess.on('close', (code) => {
        console.log('[Jarvis] Process exited with code', code);
        jarvisReady = false;
    });
    
    // Give it time to start
    setTimeout(() => {
        jarvisReady = true;
    }, 5000);
}

// Stop Jarvis service
function stopJarvisService() {
    if (jarvisProcess) {
        jarvisProcess.kill();
        jarvisProcess = null;
        jarvisReady = false;
    }
}

// Proxy request to Danavam
function proxyToDanavam(req, res, body) {
    const parsedUrl = url.parse(req.url, true);
    const targetPath = parsedUrl.pathname;
    
    // Forward the Authorization header from the incoming request
    const authHeader = req.headers['authorization'];
    
    console.log('[Proxy] Incoming auth header:', authHeader ? 'PRESENT' : 'MISSING');
    console.log('[Proxy] Using auth:', authHeader || (DANAVAM_TOKEN ? 'ENV_TOKEN' : 'NONE'));
    
    const options = {
        hostname: '127.0.0.1',
        port: 8083,
        path: targetPath + (parsedUrl.search || ''),
        method: req.method,
        headers: {
            'Content-Type': 'application/json',
            ...(authHeader ? { 'Authorization': authHeader } : (DANAVAM_TOKEN ? { 'Authorization': `Bearer ${DANAVAM_TOKEN}` } : {})),
            'Content-Length': Buffer.byteLength(body)
        }
    };
    
    console.log('[Proxy] Outgoing headers:', JSON.stringify(options.headers));
    
    const proxyReq = http.request(options, (proxyRes) => {
        console.log('[Proxy] Response status:', proxyRes.statusCode);
        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        proxyRes.pipe(res);
    });
    
    proxyReq.on('error', (err) => {
        console.error('[Proxy] Error:', err.message);
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Bad gateway', message: err.message }));
    });
    
    proxyReq.write(body);
    proxyReq.end();
}

// Serve static files
function serveStatic(req, res) {
    let filePath = req.url === '/' ? '/jarvis-ui.html' : req.url;
    filePath = path.join(__dirname, 'center-ui', filePath);
    
    // Security: prevent directory traversal
    const baseDir = path.join(__dirname, 'center-ui');
    if (!filePath.startsWith(baseDir)) {
        res.writeHead(403);
        return res.end('Forbidden');
    }
    
    fs.readFile(filePath, (err, data) => {
        if (err) {
            if (err.code === 'ENOENT') {
                // Try index.html for SPA routing
                if (filePath !== path.join(baseDir, 'jarvis-ui.html')) {
                    fs.readFile(path.join(baseDir, 'jarvis-ui.html'), (err2, data2) => {
                        if (err2) {
                            res.writeHead(404);
                            return res.end('Not found');
                        }
                        res.writeHead(200, { 'Content-Type': 'text/html' });
                        res.end(data2);
                    });
                } else {
                    res.writeHead(404);
                    res.end('Not found');
                }
            } else {
                res.writeHead(500);
                res.end('Server error');
            }
            return;
        }
        
        const ext = path.extname(filePath);
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(data);
    });
}

// Handle API requests
function handleApi(req, res, body) {
    const parsedUrl = url.parse(req.url, true);
    const path = parsedUrl.pathname;
    
    // Health check
    if (path === '/health' || path === '/jarvis/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
            status: 'ok',
            jarvis: jarvisReady ? 'ready' : 'starting',
            danavam: 'connected',
            timestamp: new Date().toISOString()
        }));
    }
    
    // Jarvis status
    if (path === '/jarvis/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
            ready: jarvisReady,
            tools: 'danavam',
            agents: ['orchestrator', 'native_react', 'deep_research', 'simple', 'operative', 'monitor_operative', 'native_openhands']
        }));
    }
    
    // Tool execution endpoint (for UI)
    if (path === '/jarvis/execute' && req.method === 'POST') {
        try {
            const { tool, params } = JSON.parse(body);
            // Forward to Danavam proxy
            return proxyToDanavam(req, res, body);
        } catch (e) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: 'Invalid request' }));
        }
    }
    
    // Default: proxy to Danavam
    return proxyToDanavam(req, res, body);
}

// Main request handler
const server = http.createServer(async (req, res) => {
    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    
    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
    }
    
    // Read body for POST requests
    let body = '';
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
        for await (const chunk of req) {
            body += chunk;
        }
    }
    
    const parsedUrl = url.parse(req.url, true);
    const path = parsedUrl.pathname;
    
    // API routes
    if (path.startsWith('/api') || path.startsWith('/jarvis') || path.startsWith('/v1')) {
        return handleApi(req, res, body);
    }
    
    // Health check
    if (path === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ status: 'ok', service: 'jarvis-danavam' }));
    }
    
    // Serve static files
    return serveStatic(req, res);
});

// Start server
server.listen(PORT, () => {
    console.log(`[Jarvis+Danavam] Server running on http://127.0.0.1:${PORT}`);
    console.log(`[Jarvis+Danavam] UI: http://127.0.0.1:${PORT}/`);
    console.log(`[Jarvis+Danavam] Danavam proxy: ${DANAVAM_PROXY}`);
    
    // Start Jarvis service after a delay
    setTimeout(startJarvisService, 2000);
});

// Graceful shutdown
process.on('SIGINT', () => {
    console.log('\n[Jarvis+Danavam] Shutting down...');
    stopJarvisService();
    server.close(() => {
        process.exit(0);
    });
});

process.on('SIGTERM', () => {
    stopJarvisService();
    server.close(() => {
        process.exit(0);
    });
});

// Export for testing
module.exports = { server, startJarvisService, stopJarvisService };