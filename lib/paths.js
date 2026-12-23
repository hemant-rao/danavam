/**
 * Where Danavam keeps its runtime data. Everything lives under one folder
 * (default ~/.danavam). DANAVAM_HOME moves it, which keeps tests and side-by-side
 * installs away from the user's real data.
 */

const os = require('os');
const path = require('path');

function danavamHome(env = process.env) {
  const override = typeof env.DANAVAM_HOME === 'string' ? env.DANAVAM_HOME.trim() : '';
  return override ? path.resolve(override) : path.join(os.homedir(), '.danavam');
}

module.exports = {
  danavamHome,
  tasksDir: (env) => path.join(danavamHome(env), 'tasks'),
  schedulesFile: (env) => path.join(danavamHome(env), 'schedules.json'),
  modelCapabilitiesFile: (env) => path.join(danavamHome(env), 'model-capabilities.json'),
  agentsConfigFile: (env) => path.join(danavamHome(env), 'agents.json'),
  centerTokenFile: (env) => path.join(danavamHome(env), 'center-token'),
  desktopSessionsFile: (env) => path.join(danavamHome(env), 'desktop-sessions.json'),
  auditLogFile: (env) => path.join(danavamHome(env), 'audit.jsonl')
};
