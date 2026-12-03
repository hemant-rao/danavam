/**
 * T0-05: Capture baseline before changing anything
 * Records test counts, times, proxy spawn time, etc.
 */

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

console.log('=== Danavam Baseline Capture ===\n');

// Record Node version
const nodeVersion = process.version;
console.log(`Node.js version: ${nodeVersion}`);

// Record test count
const { execSync } = require('child_process');
try {
  const testOutput = execSync('node --test test/*.test.js 2>&1', { maxBuffer: 10 * 1024 * 1024 }).toString();
  const passCount = (testOutput.match(/ℹ pass (\d+)/) || [])[1] || '?';
  const failCount = (testOutput.match(/ℹ fail (\d+)/) || [])[1] || '?';
  const suiteCount = (testOutput.match(/ℹ suites (\d+)/) || [])[1] || '?';
  console.log(`Tests: ${passCount} pass, ${failCount} fail, ${suiteCount} suites`);
} catch (e) {
  console.log('Tests: could not run (proxy not running)');
}

// Record proxy spawn time
const proxyProc = spawn('node', ['./proxy/server.js'], {
  env: { ...process.env, DANAVAM_HOME: '/tmp/danavam-bench-home', DANAVAM_PORT: '0' }
});

const startTime = Date.now();

proxyProc.on('exit', (code) => {
  const spawnTime = Date.now() - startTime;
  console.log(`Proxy spawn time: ${spawnTime}ms`);

  // Record proxy version
  console.log(`danavam version: ${require('../package.json').version}`);

  // Record tool count
  const SmartExecutor = require('../proxy/smart-executor');
  console.log(`Tool count: ${SmartExecutor.TOOL_DEFINITIONS.length}`);

  // Record browser status
  try {
    const http = require('http');
    const req = http.request({
      hostname: '127.0.0.1',
      port: 8083,
      path: '/health',
      method: 'GET',
      timeout: 3000
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        const health = JSON.parse(data);
        console.log(`Browser headless: ${health.browser.headless}`);
        console.log(`Open sessions: ${health.browser.open_sessions}`);
        console.log(`Tools available: ${health.tools_available}`);
        proxyProc.kill();
        console.log('\n=== Baseline capture complete ===');
      });
    });
    req.end();
  } catch (e) {
    console.log('Health check: proxy not running or error');
    console.log('\n=== Baseline capture complete ===');
    proxyProc.kill();
  }
});

setTimeout(() => {
  console.log('Timeout - proxy may not have started');
  console.log('\n=== Baseline capture complete ===');
  proxyProc.kill();
}, 5000);
