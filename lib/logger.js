/**
 * Danavam Logger
 * Structured logging with console output and file persistence.
 * Uses atomic-store for safe, rotated log files.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { appendJsonl, readJsonl } = require('./atomic-store');
const { danavamHome } = require('./paths');
const chalk = require('chalk').default || require('chalk');

// Detect test environment
const IS_TEST = process.env.NODE_TEST_CONTEXT === '1' || 
                process.env.NODE_ENV === 'test' || 
                process.argv.some(arg => arg.includes('test'));

// Log levels in order of severity
const LEVELS = Object.freeze({
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
  SILENT: 4
});

const LEVEL_NAMES = Object.freeze(['debug', 'info', 'warn', 'error', 'silent']);

// Console colors for each level
const LEVEL_COLORS = Object.freeze({
  debug: chalk.gray,
  info: chalk.cyan,
  warn: chalk.yellow,
  error: chalk.red,
  silent: () => ''
});

// Default configuration
const DEFAULTS = Object.freeze({
  // Numeric, like every other level in this file. A string here silently
  // turned off all filtering: `log()` compares `level < config.level`, and
  // `0 < 'info'` is NaN-false, so a default install logged every DEBUG line.
  level: 1, // LEVELS.INFO - LEVELS is declared above, but keep this literal
            // so DEFAULTS stays a plain frozen object with no forward reads.
  console: !IS_TEST, // Disable console in test environments by default
  file: true,
  jsonConsole: false,
  maxFileSize: 8 * 1024 * 1024, // 8 MB
  maxFiles: 5,
  logDir: null, // null = use danavamHome
  includeTimestamp: true,
  includePid: true,
  includeHostname: true
});

// Global logger instance
let _globalLogger = null;
let _config = { ...DEFAULTS };

/**
 * Parse log level from string or number
 */
function parseLevel(value) {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4) {
    return value;
  }
  if (typeof value === 'string') {
    const upper = value.trim().toUpperCase();
    if (LEVELS[upper] !== undefined) return LEVELS[upper];
    const lower = value.trim().toLowerCase();
    const idx = LEVEL_NAMES.indexOf(lower);
    if (idx !== -1) return idx;
  }
  return LEVELS.INFO;
}

/**
 * Load configuration from environment variables
 */
function loadConfigFromEnv(env = process.env) {
  const config = { ...DEFAULTS };

  // DANAVAM_LOG_LEVEL: debug, info, warn, error, silent
  if (env.DANAVAM_LOG_LEVEL) {
    config.level = parseLevel(env.DANAVAM_LOG_LEVEL);
  }

  // DANAVAM_LOG_CONSOLE: true/false
  if (env.DANAVAM_LOG_CONSOLE !== undefined) {
    config.console = ['1', 'true', 'yes', 'on'].includes(String(env.DANAVAM_LOG_CONSOLE).trim().toLowerCase());
  }

  // DANAVAM_LOG_FILE: true/false
  if (env.DANAVAM_LOG_FILE !== undefined) {
    config.file = ['1', 'true', 'yes', 'on'].includes(String(env.DANAVAM_LOG_FILE).trim().toLowerCase());
  }

  // DANAVAM_LOG_JSON_CONSOLE: true/false
  if (env.DANAVAM_LOG_JSON_CONSOLE !== undefined) {
    config.jsonConsole = ['1', 'true', 'yes', 'on'].includes(String(env.DANAVAM_LOG_JSON_CONSOLE).trim().toLowerCase());
  }

  // DANAVAM_LOG_DIR: custom log directory
  if (env.DANAVAM_LOG_DIR) {
    config.logDir = path.resolve(env.DANAVAM_LOG_DIR.trim());
  }

  // DANAVAM_LOG_MAX_SIZE: max file size in bytes
  if (env.DANAVAM_LOG_MAX_SIZE) {
    const size = parseInt(env.DANAVAM_LOG_MAX_SIZE, 10);
    if (Number.isInteger(size) && size > 0) config.maxFileSize = size;
  }

  // DANAVAM_LOG_MAX_FILES: number of rotated files to keep
  if (env.DANAVAM_LOG_MAX_FILES) {
    const files = parseInt(env.DANAVAM_LOG_MAX_FILES, 10);
    if (Number.isInteger(files) && files > 0) config.maxFiles = files;
  }

  return config;
}

/**
 * Format a log entry for console output
 */
function formatConsoleEntry(entry, useJson) {
  if (useJson) {
    return JSON.stringify(entry);
  }

  const parts = [];
  
  if (entry.timestamp) {
    parts.push(chalk.gray(`[${entry.timestamp}]`));
  }
  
  const levelColor = LEVEL_COLORS[entry.level] || chalk.white;
  parts.push(levelColor(`[${entry.level.toUpperCase()}]`));
  
  if (entry.logger) {
    parts.push(chalk.magenta(`[${entry.logger}]`));
  }
  
  if (entry.pid) {
    parts.push(chalk.gray(`(pid:${entry.pid})`));
  }
  
  parts.push(entry.message);
  
  // Add context if present
  const contextKeys = Object.keys(entry).filter(k => 
    !['timestamp', 'level', 'logger', 'message', 'pid', 'hostname', 'seq'].includes(k)
  );
  
  if (contextKeys.length > 0) {
    const context = {};
    for (const key of contextKeys) {
      context[key] = entry[key];
    }
    parts.push(chalk.gray(JSON.stringify(context)));
  }
  
  return parts.join(' ');
}

/**
 * Create a logger instance
 */
function createLogger(options = {}) {
  const config = { ..._config, ...options };
  // A caller may pass a name ('debug') or a number; store a number either way.
  config.level = parseLevel(config.level);
  const logDir = config.logDir || path.join(danavamHome(), 'logs');
  const logFile = path.join(logDir, 'danavam.log');
  
  // Ensure log directory exists
  if (config.file) {
    try {
      fs.mkdirSync(logDir, { recursive: true });
    } catch (error) {
      // If we can't create the log dir, disable file logging
      config.file = false;
    }
  }
  
  let sequence = 0;
  const hostname = config.includeHostname ? os.hostname() : undefined;
  const pid = config.includePid ? process.pid : undefined;
  
  const logger = {
    config,
    logDir,
    logFile,
    
    /**
     * Core logging method
     */
    log(level, message, context = {}) {
      if (level < config.level) return;
      
      const entry = {
        timestamp: config.includeTimestamp ? new Date().toISOString() : undefined,
        level: LEVEL_NAMES[level],
        logger: context.logger || 'danavam',
        message: String(message),
        pid,
        hostname,
        seq: ++sequence,
        ...context
      };
      
      // Remove undefined values
      Object.keys(entry).forEach(key => entry[key] === undefined && delete entry[key]);
      
      // Console output
      if (config.console) {
        try {
          const formatted = formatConsoleEntry(entry, config.jsonConsole);
          const consoleMethod = level === LEVELS.ERROR ? 'error' : 
                               level === LEVELS.WARN ? 'warn' : 
                               level === LEVELS.DEBUG ? 'debug' : 'log';
          console[consoleMethod](formatted);
        } catch {
          // Ignore console errors
        }
      }
      
      // File output
      if (config.file) {
        try {
          appendJsonl(logFile, entry, {
            maxBytes: config.maxFileSize,
            keep: config.maxFiles
          });
        } catch {
          // Best effort - don't throw on logging failures
        }
      }
      
      return entry;
    },
    
    debug(message, context) {
      return this.log(LEVELS.DEBUG, message, context);
    },
    
    info(message, context) {
      return this.log(LEVELS.INFO, message, context);
    },
    
    warn(message, context) {
      return this.log(LEVELS.WARN, message, context);
    },
    
    error(message, context) {
      return this.log(LEVELS.ERROR, message, context);
    },
    
    /**
     * Create a child logger with additional context
     */
    child(bindings) {
      // The child shares the parent's live config object (it inherits it)
      // instead of copying it. A copy meant `configureLogger({ console: false })`
      // never reached a child made at import time, and every module logs
      // through a child, so turning the console off had no effect at all.
      const parentLog = this.log.bind(this);
      const childLogger = Object.create(this);
      childLogger.log = (level, message, context) => parentLog(level, message, { ...bindings, ...context });
      return childLogger;
    },
    
    /**
     * Get recent log entries from file
     */
    getRecentLogs({ limit = 100, level = null, filter = null } = {}) {
      if (!config.file) return [];
      try {
        const entries = readJsonl(logFile, { limit });
        return entries.filter(e => {
          if (level && e.level !== level) return false;
          if (filter && !filter(e)) return false;
          return true;
        });
      } catch {
        return [];
      }
    },
    
    /**
     * Get log file path
     */
    getLogFile() {
      return logFile;
    },
    
    /**
     * Get all rotated log files
     */
    getLogFiles() {
      const files = [logFile];
      for (let i = 1; i <= config.maxFiles; i++) {
        const rotated = `${logFile}.${i}`;
        try {
          if (fs.existsSync(rotated)) files.push(rotated);
        } catch { /* ignore */ }
      }
      return files;
    }
  };
  
  return logger;
}

/**
 * Get or create the global logger instance
 */
function getLogger(options) {
  if (!_globalLogger) {
    _config = loadConfigFromEnv();
    _globalLogger = createLogger(options);
  } else if (options) {
    // Update config if new options provided. `log()` reads the config object
    // the logger was built with, so it must be changed in place: replacing
    // the property left the old object in the closure and did nothing.
    _config = Object.assign(_globalLogger.config, options);
    _config.level = parseLevel(_config.level);
  }
  return _globalLogger;
}

/**
 * Configure the global logger
 */
function configureLogger(options) {
  if (_globalLogger) {
    // In place, for the reason given in getLogger: the live logger and every
    // child read this exact object.
    _config = Object.assign(_globalLogger.config, options);
  } else {
    _config = { ..._config, ...options };
  }
  _config.level = parseLevel(_config.level);
  return getLogger();
}

/**
 * Reset the global logger (mainly for testing)
 */
function resetLogger() {
  _globalLogger = null;
  _config = { ...DEFAULTS };
}

/**
 * Log levels for external use
 */
const LogLevel = Object.freeze({
  DEBUG: LEVELS.DEBUG,
  INFO: LEVELS.INFO,
  WARN: LEVELS.WARN,
  ERROR: LEVELS.ERROR,
  SILENT: LEVELS.SILENT
});

module.exports = {
  createLogger,
  getLogger,
  configureLogger,
  resetLogger,
  LogLevel,
  LEVELS,
  LEVEL_NAMES,
  loadConfigFromEnv
};