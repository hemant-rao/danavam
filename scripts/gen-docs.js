/**
 * Generate docs from the tool registry
 * Replaces hardcoded tool counts with actual registry count
 */

const fs = require('fs');
const path = require('path');
const SmartExecutor = require('../proxy/smart-executor');

const toolCount = SmartExecutor.TOOL_DEFINITIONS.length;

// README.md replacements
const readmePath = path.resolve(__dirname, '..', 'README.md');
let readme = fs.readFileSync(readmePath, 'utf8');

// Replace "26 built-in tools" with generated count
readme = readme.replace(
  /(?:\*\*26 built-in tools\*\*|26 built-in tools)/g,
  `**${toolCount} built-in tools**`
);

// Replace "List the 26 built-in tools"
readme = readme.replace(
  /List the 26 built-in tools/g,
  `List the ${toolCount} built-in tools`
);

// Replace "26 tools, routing" in CHANGELOG references
const smartExecutorPath = path.resolve(__dirname, '..', 'proxy', 'smart-executor.js');
let smartExecutor = fs.readFileSync(smartExecutorPath, 'utf8');
smartExecutor = smartExecutor.replace(
  /26 tools, routing/g,
  `${toolCount} tools, routing`
);
fs.writeFileSync(smartExecutorPath, smartExecutor);

// Write updated README
fs.writeFileSync(readmePath, readme);

// Update CHANGELOG.md references to 26 tools
const changelogPath = path.resolve(__dirname, '..', 'CHANGELOG.md');
let changelog = fs.readFileSync(changelogPath, 'utf8');

// Replace standalone "26 in total" with generated count
changelog = changelog.replace(
  /(\*\*26 in total\*\*|26 in total)/g,
  `**${toolCount} in total**`
);

// Replace "26 checks" with generated count
changelog = changelog.replace(
  /(\*\*26 checks\*\*|26 checks)/g,
  `**${toolCount} checks**`
);

// Write updated CHANGELOG
fs.writeFileSync(changelogPath, changelog);

// Update SECURITY.md references
const securityPath = path.resolve(__dirname, '..', 'SECURITY.md');
let security = fs.readFileSync(securityPath, 'utf8');
security = security.replace(
  /(\*\*26 built-in tools\*\*|26 built-in tools)/g,
  `**${toolCount} built-in tools**`
);
fs.writeFileSync(securityPath, security);

// Update CONTRIBUTING.md
const contributingPath = path.resolve(__dirname, '..', 'CONTRIBUTING.md');
let contributing = fs.readFileSync(contributingPath, 'utf8');
contributing = contributing.replace(
  /(\*\*26 tools\*\*|26 tools)/g,
  `**${toolCount} tools**`
);
fs.writeFileSync(contributingPath, contributing);

console.log(`✓ Updated tool count to ${toolCount} in all documentation files`);
