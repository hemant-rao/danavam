/**
 * Logger Tests
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { createLogger, getLogger, configureLogger, resetLogger, LogLevel } = require('../lib/logger');

const TEST_LOG_DIR = path.join(os.tmpdir(), `danavam-logger-test-${Date.now()}`);

function cleanup() {
  try {
    if (fs.existsSync(TEST_LOG_DIR)) {
      fs.rmSync(TEST_LOG_DIR, { recursive: true, force: true });
    }
  } catch { /* ignore */ }
}

test('logger: basic creation and logging', () => {
  cleanup();
  const logger = createLogger({
    level: LogLevel.DEBUG,
    console: false,
    file: true,
    logDir: TEST_LOG_DIR
  });
  
  logger.debug('debug message');
  logger.info('info message');
  logger.warn('warn message');
  logger.error('error message');
  
  const logFile = logger.getLogFile();
  assert.ok(fs.existsSync(logFile));
  
  const content = fs.readFileSync(logFile, 'utf8');
  const lines = content.trim().split('\n');
  assert.strictEqual(lines.length, 4);
  
  const entries = lines.map(l => JSON.parse(l));
  assert.strictEqual(entries[0].level, 'debug');
  assert.strictEqual(entries[1].level, 'info');
  assert.strictEqual(entries[2].level, 'warn');
  assert.strictEqual(entries[3].level, 'error');
  
  cleanup();
});

test('logger: level filtering', () => {
  cleanup();
  const logger = createLogger({
    level: LogLevel.WARN,
    console: false,
    file: true,
    logDir: TEST_LOG_DIR
  });
  
  logger.debug('should not appear');
  logger.info('should not appear');
  logger.warn('should appear');
  logger.error('should appear');
  
  const logFile = logger.getLogFile();
  const content = fs.readFileSync(logFile, 'utf8');
  const lines = content.trim().split('\n');
  assert.strictEqual(lines.length, 2);
  
  const entries = lines.map(l => JSON.parse(l));
  assert.strictEqual(entries[0].level, 'warn');
  assert.strictEqual(entries[1].level, 'error');
  
  cleanup();
});

test('logger: child logger with bindings', () => {
  cleanup();
  const logger = createLogger({
    level: LogLevel.DEBUG,
    console: false,
    file: true,
    logDir: TEST_LOG_DIR
  });
  
  const child = logger.child({ module: 'test-module', requestId: 'req-123' });
  child.info('child message');
  
  const logFile = logger.getLogFile();
  const content = fs.readFileSync(logFile, 'utf8');
  const entry = JSON.parse(content.trim());
  
  assert.strictEqual(entry.module, 'test-module');
  assert.strictEqual(entry.requestId, 'req-123');
  assert.strictEqual(entry.message, 'child message');
  
  cleanup();
});

test('logger: getRecentLogs', () => {
  cleanup();
  const logger = createLogger({
    level: LogLevel.DEBUG,
    console: false,
    file: true,
    logDir: TEST_LOG_DIR
  });
  
  for (let i = 0; i < 10; i++) {
    logger.info(`message ${i}`);
  }
  
  const logs = logger.getRecentLogs({ limit: 5 });
  assert.strictEqual(logs.length, 5);
  assert.strictEqual(logs[0].message, 'message 5');
  assert.strictEqual(logs[4].message, 'message 9');
  
  const warnLogs = logger.getRecentLogs({ level: 'warn' });
  assert.strictEqual(warnLogs.length, 0);
  
  logger.warn('warning 1');
  const warnLogs2 = logger.getRecentLogs({ level: 'warn' });
  assert.strictEqual(warnLogs2.length, 1);
  assert.strictEqual(warnLogs2[0].message, 'warning 1');
  
  cleanup();
});

test('logger: log rotation', () => {
  cleanup();
  const logger = createLogger({
    level: LogLevel.DEBUG,
    console: false,
    file: true,
    logDir: TEST_LOG_DIR,
    maxFileSize: 100, // Very small for testing
    maxFiles: 3
  });
  
  // Write enough to trigger rotation
  for (let i = 0; i < 50; i++) {
    logger.info(`x`.repeat(20)); // Each entry ~20 chars + JSON overhead
  }
  
  const files = logger.getLogFiles();
  assert.ok(files.length > 1, 'Should have rotated files');
  
  cleanup();
});

test('logger: global instance', () => {
  resetLogger();
  
  const logger1 = getLogger({ console: false, file: false });
  const logger2 = getLogger();
  
  assert.strictEqual(logger1, logger2, 'Should return same instance');
  
  resetLogger();
});

test('logger: configureLogger', () => {
  resetLogger();
  
  // First create a logger with default config
  getLogger({ console: false, file: false });
  
  // Then configure it
  configureLogger({ level: LogLevel.DEBUG, console: false, file: false });
  const logger = getLogger();
  
  assert.strictEqual(logger.config.level, LogLevel.DEBUG);
  
  resetLogger();
});

test('logger: environment variable config', () => {
  resetLogger();
  
  process.env.DANAVAM_LOG_LEVEL = 'debug';
  process.env.DANAVAM_LOG_CONSOLE = 'false';
  process.env.DANAVAM_LOG_FILE = 'false';
  
  const logger = getLogger();
  assert.strictEqual(logger.config.level, LogLevel.DEBUG);
  assert.strictEqual(logger.config.console, false);
  assert.strictEqual(logger.config.file, false);
  
  delete process.env.DANAVAM_LOG_LEVEL;
  delete process.env.DANAVAM_LOG_CONSOLE;
  delete process.env.DANAVAM_LOG_FILE;
  
  resetLogger();
});

test('logger: structured context', () => {
  cleanup();
  const logger = createLogger({
    level: LogLevel.INFO,
    console: false,
    file: true,
    logDir: TEST_LOG_DIR
  });
  
  logger.info('user action', { 
    userId: 'user-123', 
    action: 'click',
    metadata: { button: 'submit', page: '/dashboard' }
  });
  
  const logFile = logger.getLogFile();
  const entry = JSON.parse(fs.readFileSync(logFile, 'utf8').trim());
  
  assert.strictEqual(entry.userId, 'user-123');
  assert.strictEqual(entry.action, 'click');
  assert.deepStrictEqual(entry.metadata, { button: 'submit', page: '/dashboard' });
  
  cleanup();
});

test('logger: silent level', () => {
  cleanup();
  const logger = createLogger({
    level: LogLevel.SILENT,
    console: false,
    file: true,
    logDir: TEST_LOG_DIR
  });
  
  logger.info('should not appear');
  logger.error('should not appear');
  
  const logFile = logger.getLogFile();
  assert.ok(!fs.existsSync(logFile) || fs.readFileSync(logFile, 'utf8').trim() === '');
  
  cleanup();
});

test('logger: timestamp and pid included', () => {
  cleanup();
  const logger = createLogger({
    level: LogLevel.INFO,
    console: false,
    file: true,
    logDir: TEST_LOG_DIR,
    includeTimestamp: true,
    includePid: true,
    includeHostname: true
  });
  
  logger.info('test');
  
  const entry = JSON.parse(fs.readFileSync(logger.getLogFile(), 'utf8').trim());
  assert.ok(entry.timestamp);
  assert.strictEqual(entry.pid, process.pid);
  assert.ok(entry.hostname);
  
  cleanup();
});

test('logger: no timestamp/pid/hostname when disabled', () => {
  cleanup();
  const logger = createLogger({
    level: LogLevel.INFO,
    console: false,
    file: true,
    logDir: TEST_LOG_DIR,
    includeTimestamp: false,
    includePid: false,
    includeHostname: false
  });
  
  logger.info('test');
  
  const entry = JSON.parse(fs.readFileSync(logger.getLogFile(), 'utf8').trim());
  assert.strictEqual(entry.timestamp, undefined);
  assert.strictEqual(entry.pid, undefined);
  assert.strictEqual(entry.hostname, undefined);
  
  cleanup();
});
// The default level has to be a number, because `log()` filters with
// `level < config.level`. When the default was the string 'info', every
// comparison against it was NaN-false, so nothing was filtered and a plain
// install wrote every DEBUG line to the console and the log file. The suite
// never caught it because every other test passes a numeric LogLevel.
test('logger: the default level really filters debug lines', () => {
  cleanup();
  resetLogger();

  const logger = createLogger({ console: false, file: true, logDir: TEST_LOG_DIR });
  assert.strictEqual(typeof logger.config.level, 'number', 'the default level must be numeric');
  assert.strictEqual(logger.config.level, LogLevel.INFO);

  logger.debug('must not be written');
  logger.info('must be written');

  const entries = logger.getRecentLogs({ limit: 50 });
  assert.strictEqual(entries.some(e => e.level === 'debug'), false, 'a debug line passed the default filter');
  assert.ok(entries.some(e => e.level === 'info' && e.message === 'must be written'));

  resetLogger();
  cleanup();
});

test('logger: a level given as a name is stored as a number', () => {
  cleanup();
  resetLogger();

  const named = createLogger({ level: 'warn', console: false, file: false });
  assert.strictEqual(named.config.level, LogLevel.WARN);

  getLogger({ console: false, file: false });
  configureLogger({ level: 'error', console: false, file: false });
  assert.strictEqual(getLogger().config.level, LogLevel.ERROR);

  resetLogger();
  cleanup();
});

test('logger: configureLogger reaches the live logger and its children', () => {
  cleanup();
  resetLogger();

  // Every module logs through `getLogger().child({ module })`, created when
  // the module is first required. The child used to copy the config, and
  // configureLogger replaced the parent's config object instead of changing
  // it, so turning the console sink off did nothing at all. That is why a
  // self-test printed raw WARN/ERROR lines over its own report.
  const parent = getLogger({ level: LogLevel.INFO, console: true, file: false, logDir: TEST_LOG_DIR });
  const child = parent.child({ module: 'probe' });

  const printed = [];
  const realLog = console.log;
  const realWarn = console.warn;
  console.log = (...args) => printed.push(args.join(' '));
  console.warn = (...args) => printed.push(args.join(' '));
  try {
    child.info('before');
    configureLogger({ console: false });
    child.info('after');
    child.warn('after warn');
    configureLogger({ console: true });
    child.info('again');
  } finally {
    console.log = realLog;
    console.warn = realWarn;
  }

  assert.strictEqual(printed.filter(l => l.includes('before')).length, 1);
  assert.strictEqual(printed.filter(l => l.includes('after')).length, 0, 'the console sink stayed on for a child');
  assert.strictEqual(printed.filter(l => l.includes('again')).length, 1, 'the console sink did not come back');

  // The child still carries its bindings and writes to the parent's file.
  assert.strictEqual(child.getLogFile(), parent.getLogFile());

  resetLogger();
  cleanup();
});
