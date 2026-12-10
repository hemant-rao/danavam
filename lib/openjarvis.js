/**
 * OpenJarvis Integration for Danavam
 * 
 * This module provides a bridge between Danavam's Node.js architecture
 * and OpenJarvis's Python-based agent framework. It allows Danavam to
 * leverage OpenJarvis agents, skills, memory, and learning systems.
 */

const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { getLogger } = require('./logger');

const log = getLogger();

// OpenJarvis installation paths
const OPENJARVIS_HOME = process.env.OPENJARVIS_HOME || path.join(os.homedir(), '.openjarvis');
const OPENJARVIS_VENV = path.join(OPENJARVIS_HOME, 'venv');
const OPENJARVIS_BIN = process.platform === 'win32' 
  ? path.join(OPENJARVIS_VENV, 'Scripts', 'jarvis.exe')
  : path.join(OPENJARVIS_VENV, 'bin', 'jarvis');

// Python Scripts folder (pip install location on Windows)
const PYTHON_SCRIPTS = process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311', 'Scripts')
  : null;

/**
 * Check if OpenJarvis is installed and available
 */
function isOpenJarvisInstalled() {
  try {
    if (fs.existsSync(OPENJARVIS_BIN)) {
      return true;
    }
    if (PYTHON_SCRIPTS && fs.existsSync(path.join(PYTHON_SCRIPTS, 'jarvis.exe'))) {
      return true;
    }
    // Also check if 'jarvis' is in PATH
    execSync('jarvis --version', { stdio: 'ignore', env: getJarvisEnv() });
    return true;
  } catch {
    return false;
  }
}

/**
 * Get environment with Python Scripts in PATH and Danavam proxy credentials
 */
function getJarvisEnv() {
  const env = { ...process.env, OPENJARVIS_HOME };
  if (PYTHON_SCRIPTS && fs.existsSync(path.join(PYTHON_SCRIPTS, 'jarvis.exe'))) {
    env.PATH = PYTHON_SCRIPTS + path.delimiter + env.PATH;
  }
  
  // Add Danavam proxy credentials for OpenJarvis CloudEngine
  // Read from Danavam config
  try {
    const danavamHome = path.join(os.homedir(), '.danavam');
    const claudeSettingsPath = path.join(danavamHome, 'claude-settings.json');
    if (fs.existsSync(claudeSettingsPath)) {
      const settings = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8'));
      if (settings.env) {
        // Set environment variables that CloudEngine reads
        if (settings.env.ANTHROPIC_BASE_URL && !env.ANTHROPIC_BASE_URL) {
          env.ANTHROPIC_BASE_URL = settings.env.ANTHROPIC_BASE_URL;
        }
        if (settings.env.ANTHROPIC_AUTH_TOKEN && !env.ANTHROPIC_API_KEY) {
          env.ANTHROPIC_API_KEY = settings.env.ANTHROPIC_AUTH_TOKEN;
        }
        // Also set OpenAI-compatible vars (some tools use these)
        if (settings.env.ANTHROPIC_BASE_URL && !env.OPENAI_BASE_URL) {
          env.OPENAI_BASE_URL = settings.env.ANTHROPIC_BASE_URL.replace('/v1', '') + '/v1';
        }
        if (settings.env.ANTHROPIC_AUTH_TOKEN && !env.OPENAI_API_KEY) {
          env.OPENAI_API_KEY = settings.env.ANTHROPIC_AUTH_TOKEN;
        }
      }
    }
  } catch (e) {
    log.debug('Could not read Danavam settings for OpenJarvis env:', e.message);
  }
  
  // Add patch module to PYTHONPATH so it loads before OpenJarvis
  const patchPath = path.join(__dirname, 'openjarvis_patch.py');
  if (fs.existsSync(patchPath)) {
    const patchDir = path.dirname(patchPath);
    env.PYTHONPATH = patchDir + (env.PYTHONPATH ? path.delimiter + env.PYTHONPATH : '');
  }
  
  return env;
}

/**
 * Get the jarvis command to use
 * Using a wrapper script that applies the Danavam proxy patch
 */
function getJarvisCommand() {
  // Use full path to python.exe with the wrapper script
  const pythonExe = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python311', 'python.exe');
  const wrapperScript = path.join(__dirname, 'openjarvis_wrapper.py');
  if (fs.existsSync(pythonExe) && fs.existsSync(wrapperScript)) {
    return `"${pythonExe}" "${wrapperScript}"`;
  }
  // Fallback to direct module
  return 'python -m openjarvis.cli';
}

/**
 * Run a jarvis command and return the result
 */
function runJarvisCommand(args, options = {}) {
  const cmd = getJarvisCommand();
  const fullArgs = [cmd, ...args];
  
  log.debug(`Running OpenJarvis command: ${fullArgs.join(' ')}`);
  
  try {
    const result = execSync(fullArgs.join(' '), {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 10, // 10MB
      cwd: options.cwd || process.cwd(),
      env: { ...getJarvisEnv(), ...options.env },
      timeout: options.timeout || 300000, // 5 minutes default
    });
    return { success: true, stdout: result, stderr: '' };
  } catch (error) {
    return {
      success: false,
      stdout: error.stdout || '',
      stderr: error.stderr || error.message,
      code: error.status
    };
  }
}

/**
 * Run a jarvis command asynchronously with streaming output
 */
function spawnJarvisCommand(args, options = {}) {
  const cmd = getJarvisCommand();
  // Parse command string into executable and args for spawn
  let executable, cmdArgs;
  if (cmd.includes(' ')) {
    // Split on space, handling quoted paths
    // The format is: "C:\path\to\python.exe" "C:\path\to\wrapper.py"
    const parts = cmd.match(/"([^"]+)"|\S+/g) || [];
    executable = parts[0].replace(/"/g, '');
    cmdArgs = parts.slice(1).map(p => p.replace(/"/g, ''));
  } else {
    executable = cmd;
    cmdArgs = [];
  }
  const fullArgs = [...cmdArgs, ...args];
  
  const child = spawn(executable, fullArgs, {
    cwd: options.cwd || process.cwd(),
    env: { ...getJarvisEnv(), ...options.env },
    stdio: options.stdio || 'inherit'
  });
  
  return new Promise((resolve, reject) => {
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ success: true, code });
      } else {
        reject(new Error(`jarvis exited with code ${code}`));
      }
    });
    child.on('error', reject);
  });
}

/**
 * Initialize OpenJarvis with a preset
 */
function initOpenJarvis(preset, force = false) {
  const args = ['init'];
  if (preset) args.push('--preset', preset);
  if (force) args.push('--force');
  return runJarvisCommand(args);
}

/**
 * Ask OpenJarvis a question (single turn)
 */
function askOpenJarvis(question, options = {}) {
  const args = ['ask', question];
  if (options.agent) args.push('--agent', options.agent);
  if (options.model) args.push('--model', options.model);
  if (options.stream) args.push('--stream');
  return runJarvisCommand(args, { timeout: options.timeout });
}

/**
 * Start an interactive chat session with OpenJarvis
 */
function chatOpenJarvis(options = {}) {
  const args = ['chat'];
  if (options.agent) args.push('--agent', options.agent);
  if (options.model) args.push('--model', options.model);
  return spawnJarvisCommand(args, { stdio: 'inherit' });
}

/**
 * Start the OpenJarvis GUI
 */
function guiOpenJarvis(options = {}) {
  const args = ['gui'];
  if (options.port) args.push('--port', options.port);
  return spawnJarvisCommand(args, { stdio: 'inherit' });
}

/**
 * Run a morning digest
 */
function runDigest(options = {}) {
  const args = ['digest'];
  if (options.fresh) args.push('--fresh');
  return runJarvisCommand(args, { timeout: options.timeout || 600000 });
}

/**
 * Manage skills
 */
function skillCommand(subcommand, args = []) {
  const cmdArgs = ['skill', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Manage agents
 */
function agentCommand(subcommand, args = []) {
  const cmdArgs = ['agent', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Manage memory
 */
function memoryCommand(subcommand, args = []) {
  const cmdArgs = ['memory', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Run deep research
 */
function deepResearch(query, options = {}) {
  const args = ['ask', query, '--agent', 'deep_research'];
  if (options.model) args.push('--model', options.model);
  return runJarvisCommand(args, { timeout: options.timeout || 1200000 });
}

/**
 * Run code assistant
 */
function codeAssistant(task, options = {}) {
  const agent = getOpenJarvisAgent('coding');
  const args = ['ask', task, '--agent', agent];
  if (options.model) args.push('--model', options.model);
  return runJarvisCommand(args, { timeout: options.timeout || 600000 });
}

/**
 * Get OpenJarvis status/doctor info
 */
function doctorOpenJarvis() {
  return runJarvisCommand(['doctor']);
}

/**
 * Get OpenJarvis version
 */
function getVersion() {
  return runJarvisCommand(['--version']);
}

/**
 * List available agents
 */
function listAgents() {
  return runJarvisCommand(['agent', 'list']);
}

/**
 * List available skills
 */
function listSkills() {
  return runJarvisCommand(['skill', 'list']);
}

/**
 * Install a skill
 */
function installSkill(skillName, source = 'hermes') {
  return skillCommand('install', [`${source}:${skillName}`]);
}

/**
 * Sync skills from a source
 */
function syncSkills(source, category) {
  const args = ['sync', source];
  if (category) args.push('--category', category);
  return skillCommand('sync', args);
}

/**
 * Optimize skills from trace history
 */
function optimizeSkills(policy = 'dspy') {
  return skillCommand('optimize', ['--policy', policy]);
}

/**
 * Benchmark skills
 */
function benchSkills(options = {}) {
  const args = ['bench', 'skills'];
  if (options.maxSamples) args.push('--max-samples', options.maxSamples);
  if (options.seeds) args.push('--seeds', options.seeds);
  return runJarvisCommand(args);
}

/**
 * Connect to external services (Gmail, Calendar, etc.)
 */
function connectService(service) {
  return runJarvisCommand(['connect', service]);
}

/**
 * Start the OpenJarvis daemon/server
 */
function startDaemon(options = {}) {
  const args = ['start'];
  if (options.foreground) args.push('--foreground');
  return spawnJarvisCommand(args, { stdio: options.foreground ? 'inherit' : 'ignore' });
}

/**
 * Stop the OpenJarvis daemon
 */
function stopDaemon() {
  return runJarvisCommand(['stop']);
}

/**
 * Check daemon status
 */
function daemonStatus() {
  return runJarvisCommand(['status']);
}

/**
 * Run OpenJarvis self-update
 */
function selfUpdate() {
  return runJarvisCommand(['self-update']);
}

/**
 * Get OpenJarvis configuration
 */
function getConfig(key) {
  const args = ['config'];
  if (key) args.push('get', key);
  return runJarvisCommand(args);
}

/**
 * Set OpenJarvis configuration
 */
function setConfig(key, value) {
  return runJarvisCommand(['config', 'set', key, value]);
}

/**
 * Run evaluations
 */
function runEval(args = []) {
  const cmdArgs = ['eval', ...args];
  return runJarvisCommand(cmdArgs, { timeout: 600000 });
}

/**
 * Run benchmarks
 */
function runBench(args = []) {
  const cmdArgs = ['bench', ...args];
  return runJarvisCommand(cmdArgs, { timeout: 600000 });
}

/**
 * Compose/optimize prompts
 */
function composePrompt(args = []) {
  const cmdArgs = ['compose', ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Mining commands (Pearl)
 */
function miningCommand(subcommand, args = []) {
  const cmdArgs = ['mine', subcommand, ...args];
  return runJarvisCommand(cmdArgs, { timeout: 600000 });
}

/**
 * Workflow commands
 */
function workflowCommand(subcommand, args = []) {
  const cmdArgs = ['workflow', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Channel commands
 */
function channelCommand(subcommand, args = []) {
  const cmdArgs = ['channel', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Scheduler commands
 */
function schedulerCommand(subcommand, args = []) {
  const cmdArgs = ['scheduler', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Operators commands (persistent agents)
 */
function operatorsCommand(subcommand, args = []) {
  const cmdArgs = ['operators', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Pearl (automated prompt optimization)
 */
function pearlCommand(args = []) {
  const cmdArgs = ['pearl', ...args];
  return runJarvisCommand(cmdArgs, { timeout: 600000 });
}

/**
 * Gateway commands (API server)
 */
function gatewayCommand(subcommand, args = []) {
  const cmdArgs = ['gateway', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Registry commands
 */
function registryCommand(subcommand, args = []) {
  const cmdArgs = ['registry', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Vault commands (secrets management)
 */
function vaultCommand(subcommand, args = []) {
  const cmdArgs = ['vault', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Feedback commands
 */
function feedbackCommand(subcommand, args = []) {
  const cmdArgs = ['feedback', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Telemetry commands
 */
function telemetryCommand(subcommand, args = []) {
  const cmdArgs = ['telemetry', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Quickstart commands
 */
function quickstartCommand(args = []) {
  const cmdArgs = ['quickstart', ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Add commands (data/connectors)
 */
function addCommand(subcommand, args = []) {
  const cmdArgs = ['add', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Model management
 */
function modelCommand(subcommand, args = []) {
  const cmdArgs = ['model', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Host commands (model hosting)
 */
function hostCommand(subcommand, args = []) {
  const cmdArgs = ['host', subcommand, ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Serve command (API server)
 */
function serveCommand(options = {}) {
  const args = ['serve'];
  if (options.host) args.push('--host', options.host);
  if (options.port) args.push('--port', options.port);
  return spawnJarvisCommand(args, { stdio: 'inherit' });
}

/**
 * Scan command
 */
function scanCommand(args = []) {
  const cmdArgs = ['scan', ...args];
  return runJarvisCommand(cmdArgs);
}

/**
 * Deep research setup
 */
function deepResearchSetup() {
  return runJarvisCommand(['deep-research-setup']);
}

/**
 * Check if we're in a Danavam task context and should use OpenJarvis
 */
function shouldUseOpenJarvis(taskType) {
  const openjarvisTasks = ['research', 'digest', 'monitor', 'operative', 'coding'];
  return openjarvisTasks.includes(taskType);
}

/**
 * Map Danavam agent types to OpenJarvis agents
 * Note: OpenJarvis 1.0.4 uses different agent names than expected
 */
const AGENT_MAPPING = {
  'orchestrator': 'orchestrator',
  'operative': 'operative',
  'react': 'native_react',
  'research': 'deep_research',
  'coding': 'native_react',  // Use native_react for coding tasks
  'simple': 'simple',
  'monitor': 'monitor_operative',
  'openhands': 'native_openhands'
};

/**
 * Get OpenJarvis agent name for a Danavam agent type
 */
function getOpenJarvisAgent(danavamAgent) {
  return AGENT_MAPPING[danavamAgent] || 'orchestrator';
}

module.exports = {
  // Core functions
  isOpenJarvisInstalled,
  getJarvisCommand,
  runJarvisCommand,
  spawnJarvisCommand,
  
  // High-level commands
  initOpenJarvis,
  askOpenJarvis,
  chatOpenJarvis,
  guiOpenJarvis,
  runDigest,
  deepResearch,
  codeAssistant,
  doctorOpenJarvis,
  getVersion,
  listAgents,
  listSkills,
  
  // Skill management
  installSkill,
  syncSkills,
  optimizeSkills,
  benchSkills,
  
  // Service connections
  connectService,
  
  // Daemon management
  startDaemon,
  stopDaemon,
  daemonStatus,
  
  // Self-update
  selfUpdate,
  
  // Configuration
  getConfig,
  setConfig,
  
  // Evaluations and benchmarks
  runEval,
  runBench,
  
  // Advanced features
  composePrompt,
  miningCommand,
  workflowCommand,
  channelCommand,
  schedulerCommand,
  operatorsCommand,
  pearlCommand,
  gatewayCommand,
  registryCommand,
  vaultCommand,
  feedbackCommand,
  telemetryCommand,
  quickstartCommand,
  addCommand,
  modelCommand,
  hostCommand,
  serveCommand,
  scanCommand,
  deepResearchSetup,
  
  // Agent mapping
  getOpenJarvisAgent,
  shouldUseOpenJarvis,
  AGENT_MAPPING,
  
  // Constants
  OPENJARVIS_HOME,
  OPENJARVIS_VENV,
  OPENJARVIS_BIN,
  PYTHON_SCRIPTS,
  getJarvisEnv
};