'use strict';

const test = require('node:test');
const assert = require('node:assert');
const openjarvis = require('../lib/openjarvis');

test('openjarvis module exports expected functions', () => {
  assert.ok(typeof openjarvis.isOpenJarvisInstalled === 'function');
  assert.ok(typeof openjarvis.getJarvisCommand === 'function');
  assert.ok(typeof openjarvis.runJarvisCommand === 'function');
  assert.ok(typeof openjarvis.spawnJarvisCommand === 'function');
  assert.ok(typeof openjarvis.initOpenJarvis === 'function');
  assert.ok(typeof openjarvis.askOpenJarvis === 'function');
  assert.ok(typeof openjarvis.chatOpenJarvis === 'function');
  assert.ok(typeof openjarvis.guiOpenJarvis === 'function');
  assert.ok(typeof openjarvis.runDigest === 'function');
  assert.ok(typeof openjarvis.deepResearch === 'function');
  assert.ok(typeof openjarvis.codeAssistant === 'function');
  assert.ok(typeof openjarvis.doctorOpenJarvis === 'function');
  assert.ok(typeof openjarvis.getVersion === 'function');
  assert.ok(typeof openjarvis.listAgents === 'function');
  assert.ok(typeof openjarvis.listSkills === 'function');
  assert.ok(typeof openjarvis.installSkill === 'function');
  assert.ok(typeof openjarvis.syncSkills === 'function');
  assert.ok(typeof openjarvis.optimizeSkills === 'function');
  assert.ok(typeof openjarvis.benchSkills === 'function');
  assert.ok(typeof openjarvis.connectService === 'function');
  assert.ok(typeof openjarvis.startDaemon === 'function');
  assert.ok(typeof openjarvis.stopDaemon === 'function');
  assert.ok(typeof openjarvis.daemonStatus === 'function');
  assert.ok(typeof openjarvis.selfUpdate === 'function');
  assert.ok(typeof openjarvis.getConfig === 'function');
  assert.ok(typeof openjarvis.setConfig === 'function');
  assert.ok(typeof openjarvis.runEval === 'function');
  assert.ok(typeof openjarvis.runBench === 'function');
  assert.ok(typeof openjarvis.composePrompt === 'function');
  assert.ok(typeof openjarvis.miningCommand === 'function');
  assert.ok(typeof openjarvis.workflowCommand === 'function');
  assert.ok(typeof openjarvis.channelCommand === 'function');
  assert.ok(typeof openjarvis.schedulerCommand === 'function');
  assert.ok(typeof openjarvis.operatorsCommand === 'function');
  assert.ok(typeof openjarvis.pearlCommand === 'function');
  assert.ok(typeof openjarvis.gatewayCommand === 'function');
  assert.ok(typeof openjarvis.registryCommand === 'function');
  assert.ok(typeof openjarvis.vaultCommand === 'function');
  assert.ok(typeof openjarvis.feedbackCommand === 'function');
  assert.ok(typeof openjarvis.telemetryCommand === 'function');
  assert.ok(typeof openjarvis.quickstartCommand === 'function');
  assert.ok(typeof openjarvis.addCommand === 'function');
  assert.ok(typeof openjarvis.modelCommand === 'function');
  assert.ok(typeof openjarvis.hostCommand === 'function');
  assert.ok(typeof openjarvis.serveCommand === 'function');
  assert.ok(typeof openjarvis.scanCommand === 'function');
  assert.ok(typeof openjarvis.deepResearchSetup === 'function');
  assert.ok(typeof openjarvis.shouldUseOpenJarvis === 'function');
  assert.ok(typeof openjarvis.getOpenJarvisAgent === 'function');
  assert.ok(openjarvis.AGENT_MAPPING);
  assert.ok(openjarvis.OPENJARVIS_HOME);
  assert.ok(openjarvis.OPENJARVIS_VENV);
  assert.ok(openjarvis.OPENJARVIS_BIN);
});

test('AGENT_MAPPING has expected agents', () => {
  const mapping = openjarvis.AGENT_MAPPING;
  assert.ok(mapping.orchestrator === 'orchestrator');
  assert.ok(mapping.operative === 'operative');
  assert.ok(mapping.react === 'native_react');
  assert.ok(mapping.research === 'deep_research');
  // Note: coding maps to native_react because OpenJarvis 1.0.4 doesn't have a code_assistant agent
  assert.ok(mapping.coding === 'native_react');
  assert.ok(mapping.simple === 'simple');
  assert.ok(mapping.monitor === 'monitor_operative');
  assert.ok(mapping.openhands === 'native_openhands');
});

test('getOpenJarvisAgent returns correct mappings', () => {
  assert.strictEqual(openjarvis.getOpenJarvisAgent('orchestrator'), 'orchestrator');
  assert.strictEqual(openjarvis.getOpenJarvisAgent('operative'), 'operative');
  assert.strictEqual(openjarvis.getOpenJarvisAgent('react'), 'native_react');
  assert.strictEqual(openjarvis.getOpenJarvisAgent('research'), 'deep_research');
  // Note: coding maps to native_react because OpenJarvis 1.0.4 doesn't have a code_assistant agent
  assert.strictEqual(openjarvis.getOpenJarvisAgent('coding'), 'native_react');
  assert.strictEqual(openjarvis.getOpenJarvisAgent('simple'), 'simple');
  assert.strictEqual(openjarvis.getOpenJarvisAgent('monitor'), 'monitor_operative');
  assert.strictEqual(openjarvis.getOpenJarvisAgent('openhands'), 'native_openhands');
  // Unknown agent defaults to orchestrator
  assert.strictEqual(openjarvis.getOpenJarvisAgent('unknown'), 'orchestrator');
});

test('shouldUseOpenJarvis returns true for known task types', () => {
  assert.strictEqual(openjarvis.shouldUseOpenJarvis('research'), true);
  assert.strictEqual(openjarvis.shouldUseOpenJarvis('digest'), true);
  assert.strictEqual(openjarvis.shouldUseOpenJarvis('monitor'), true);
  assert.strictEqual(openjarvis.shouldUseOpenJarvis('operative'), true);
  assert.strictEqual(openjarvis.shouldUseOpenJarvis('coding'), true);
});

test('shouldUseOpenJarvis returns false for unknown task types', () => {
  assert.strictEqual(openjarvis.shouldUseOpenJarvis('unknown'), false);
  assert.strictEqual(openjarvis.shouldUseOpenJarvis('chat'), false);
  assert.strictEqual(openjarvis.shouldUseOpenJarvis('ask'), false);
});

test('OPENJARVIS_HOME uses environment variable or default', () => {
  const originalEnv = process.env.OPENJARVIS_HOME;
  process.env.OPENJARVIS_HOME = '/custom/path';
  // Need to re-require to pick up new env
  delete require.cache[require.resolve('../lib/openjarvis')];
  const oj = require('../lib/openjarvis');
  assert.ok(oj.OPENJARVIS_HOME.includes('/custom/path'));
  process.env.OPENJARVIS_HOME = originalEnv;
  delete require.cache[require.resolve('../lib/openjarvis')];
});

test('runJarvisCommand returns structured result', () => {
  // This will fail if jarvis is not installed, but we can test the structure
  const result = openjarvis.runJarvisCommand(['--version']);
  assert.ok(typeof result === 'object');
  assert.ok('success' in result);
  assert.ok('stdout' in result);
  assert.ok('stderr' in result);
  if (!result.success) {
    assert.ok('code' in result);
  }
});