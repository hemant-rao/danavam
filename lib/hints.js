/**
 * Short help hints shown above the chat input.
 *
 * The bar fades a tip in and out so the input never feels noisy. It is
 * context aware: typing "/" shows what the command does. It works with every
 * model and provider because it is drawn by Danavam, not by the AI.
 *
 * Other tools with their own full-screen UI (Claude Code, opencode, Aider)
 * cannot show this animated bar inside their input box. Danavam prints the
 * same tips when they start, and `danavam tips` prints the full list.
 */

const CHAT_COMMANDS = [
  { command: '/help', meaning: 'Show every chat command with a short explanation.' },
  { command: '/model', meaning: 'Change the AI model without leaving the chat. Example: /model openai/gpt-oss-120b' },
  { command: '/provider', meaning: 'Switch provider without restarting. Example: /provider groq' },
  { command: '/effort', meaning: 'Set how hard the AI works: low, medium or high.' },
  { command: '/usage', meaning: 'Show today\'s free limits and how much is left.' },
  { command: '/free', meaning: 'Same as /usage: free models, limits and the waterfall.' },
  { command: '/close', meaning: 'Close the browser and background commands. The chat continues.' },
  { command: '/clear', meaning: 'Start a new conversation and close everything the AI opened.' },
  { command: '/exit', meaning: 'Quit the chat and close everything it opened.' }
];

const CLI_COMMANDS = [
  { command: 'danavam free', meaning: 'List free models, daily limits and what is left today.' },
  { command: 'danavam tips', meaning: 'Show these tips again at any time.' },
  { command: 'danavam setup', meaning: 'Set up a key, the browser and the proxy in one guided run.' },
  { command: 'danavam ask "..."', meaning: 'Run one task with live steps, then close what it opened.' },
  { command: 'danavam task run "..."', meaning: 'Hand a whole coding job to the agent team.' },
  { command: 'danavam doctor', meaning: 'Find problems and print the exact fix for each one.' },
  { command: 'danavam selftest --live', meaning: 'Test the browser, shell, proxy and your key end to end.' }
];

const GENERAL_TIPS = [
  'Type a task in normal words. The AI can browse the web and run commands in this folder.',
  'Press Ctrl+C once to stop the running task. Press it again to quit.',
  'Press Ctrl+P while a task runs to pause or resume it. The same step continues, with no repeated work.',
  'Use /model to try another model. Use /provider to switch to another free provider.',
  'Use /usage to see how much of today\'s free limit is left.',
  'A browser stays open between messages, so follow-ups like "now click Pricing" work.',
  'Danavam keeps large conversations inside the model\'s context window automatically.',
  'Run `danavam free` in another terminal to see every free model and its limit.',
  'Run `danavam tips` to print all help hints again.'
];

function normalizeInput(input) {
  return String(input || '').trim();
}

/** The best hint for what the user is typing. */
function hintForInput(input, { chatCommands = CHAT_COMMANDS, generalTips = GENERAL_TIPS } = {}) {
  const line = normalizeInput(input);
  if (line.startsWith('/')) {
    const command = '/' + line.slice(1).split(/\s+/)[0].toLowerCase();
    const match = chatCommands.find(item => item.command === command);
    if (match) return { kind: 'command', text: `${match.command} — ${match.meaning}`, command: match.command };
    if (line === '/') return { kind: 'command', text: 'Type a command: /help, /model, /provider, /effort, /usage, /close, /clear, /exit', command: '/' };
    if (line.length > 1) return { kind: 'unknown', text: `Unknown command ${command}. Type /help to see every command.`, command };
  }
  if (line) {
    return { kind: 'tip', text: 'Press Enter to send. The AI will show each step as it works.' };
  }
  return { kind: 'tip', text: generalTips[0] };
}

/** A plain list for `danavam tips` and `/tips`. */
function formatHintList({ chatCommands = CHAT_COMMANDS, cliCommands = CLI_COMMANDS, generalTips = GENERAL_TIPS } = {}) {
  const lines = [];
  lines.push('Chat commands');
  for (const item of chatCommands) lines.push(`  ${item.command.padEnd(12)} ${item.meaning}`);
  lines.push('');
  lines.push('Useful terminal commands');
  for (const item of cliCommands) lines.push(`  ${item.command.padEnd(28)} ${item.meaning}`);
  lines.push('');
  lines.push('Tips');
  for (const tip of generalTips) lines.push(`  • ${tip}`);
  return lines.join('\n');
}

const FADE_STEPS = 7;
const FADE_HOLD_TICKS = 24;
const FADE_TICK_MS = 90;

/**
 * The animated hint bar. `tick()` advances one frame and returns true when
 * the screen should be repainted. `render()` returns the text for the line
 * above the input. With `enabled: false`, `render()` returns a plain tip.
 */
function createHintBar({ enabled = true, color = true, chatCommands = CHAT_COMMANDS, generalTips = GENERAL_TIPS } = {}) {
  let tipIndex = 0;
  let current = { kind: 'tip', text: generalTips[0] };
  let phase = 0; // 0 .. FADE_STEPS*2-2
  let hold = 0;
  let direction = 1;
  let visible = enabled;
  let frozen = false;

  function nextTip() {
    tipIndex = (tipIndex + 1) % generalTips.length;
    current = { kind: 'tip', text: generalTips[tipIndex] };
    phase = 0;
    hold = 0;
    direction = 1;
  }

  return {
    enabled,
    get text() { return current.text; },
    get kind() { return current.kind; },
    setInput(input) {
      if (!enabled) return false;
      const next = hintForInput(input, { chatCommands, generalTips });
      // While the user types a normal task, keep the current tip; only a
      // command changes the bar. This avoids distracting movement.
      if (next.kind === 'tip' && current.kind === 'tip') return false;
      if (next.text === current.text) return false;
      current = next;
      phase = FADE_STEPS - 1;
      hold = FADE_HOLD_TICKS;
      direction = 1;
      return true;
    },
    setFrozen(value) {
      frozen = Boolean(value);
      return frozen;
    },
    render({ plain = false } = {}) {
      if (!enabled || !color) return `  ${current.kind === 'command' ? 'Command' : 'Tip'}: ${current.text}`;
      const label = current.kind === 'command' ? 'Command' : 'Tip';
      const prefix = `  ${label}: `;
      if (plain) return prefix + current.text;
      const max = FADE_STEPS - 1;
      const level = direction > 0 ? phase : max - phase;
      const shade = 90 + Math.round((level / Math.max(1, max)) * 150);
      // ANSI 24-bit grey. Terminals without colour ignore it; chalk is not
      // needed here, which keeps this module dependency free.
      const colour = `\x1b[38;2;${shade};${shade};${shade}m`;
      return `${colour}${prefix}${current.text}\x1b[0m`;
    },
    tick() {
      if (!enabled || frozen) return false;
      // Pause at full brightness so the tip is easy to read, then fade out.
      if (hold > 0) {
        hold -= 1;
        return false;
      }
      const max = FADE_STEPS - 1;
      phase += direction;
      if (phase >= max) {
        phase = max;
        direction = -1;
        hold = FADE_HOLD_TICKS;
      } else if (phase <= 0) {
        phase = 0;
        nextTip();
      }
      return true;
    },
    next() {
      nextTip();
      return true;
    },
    get intervalMs() { return FADE_TICK_MS; }
  };
}

module.exports = {
  CHAT_COMMANDS,
  CLI_COMMANDS,
  GENERAL_TIPS,
  hintForInput,
  formatHintList,
  createHintBar
};
