/**
 * Live progress for `danavam ask`, in the style of Claude Code:
 *
 *   ⏺ I'll open the page and read the heading.
 *
 *   ⏺ browser.navigate(https://example.com)
 *     ⎿  Example Domain · 200 · https://example.com/ (1.2s)
 *
 * The proxy sends `danavam_progress` SSE events while tools run (request body
 * `stream: true, danavam_progress: true`), followed by the normal Anthropic
 * message events.
 */

/**
 * Incremental SSE parser. Feed it text chunks; it calls onEvent(name, data)
 * for every complete event whose data is JSON.
 */
function createSSEParser(onEvent) {
  let buffer = '';
  const flush = (block) => {
    let name = 'message';
    const data = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) name = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (!data.length) return;
    const text = data.join('\n');
    if (text === '[DONE]') return onEvent('done', null);
    let parsed;
    try { parsed = JSON.parse(text); } catch { return; }
    onEvent(parsed && typeof parsed.type === 'string' ? parsed.type : name, parsed);
  };
  return {
    push(chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index).replace(/^\r?\n\r?\n/, '');
        flush(block);
      }
    },
    end() {
      if (buffer.trim()) flush(buffer);
      buffer = '';
    }
  };
}

const PRIMARY_KEYS = ['url', 'command', 'path', 'selector', 'action', 'script', 'searchText', 'for', 'id'];

/** "browser.navigate(https://example.com)" */
function formatToolCall(tool, input = {}, max = 90) {
  const entries = Object.entries(input || {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  let inner = '';
  const primary = PRIMARY_KEYS.find(key => typeof input?.[key] === 'string' && input[key]);
  if (primary) {
    inner = input[primary];
    const extra = entries.filter(([k]) => k !== primary).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
    if (extra.length) inner += ', ' + extra.join(', ');
  } else {
    inner = entries.map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(', ');
  }
  inner = inner.replace(/\s+/g, ' ');
  if (inner.length > max) inner = inner.slice(0, max - 1) + '…';
  return `${tool}(${inner})`;
}

function formatDuration(ms) {
  if (!Number.isFinite(ms)) return '';
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Renders progress events and the streamed answer to a terminal.
 * @param {{ chalk: object, write?: (s: string) => void, spinner?: object|null }} options
 */
function createRenderer({ chalk, write = s => process.stdout.write(s), spinner = null }) {
  const state = { answer: '', tools: [], error: null, model: null, turn: 0, printedText: new Set() };
  const say = (line = '') => {
    if (spinner?.isSpinning) spinner.stop();
    write(line + '\n');
  };
  const spin = (text) => {
    if (spinner) { spinner.text = text; if (!spinner.isSpinning) spinner.start(); }
  };

  return {
    state,
    onEvent(name, data) {
      if (name === 'danavam_progress' && data?.event) {
        const e = data.event;
        switch (e.type) {
          case 'turn':
            state.turn = e.turn;
            spin(e.turn === 1 ? 'Thinking…' : `Thinking… (step ${e.turn}/${e.maxTurns})`);
            break;
          case 'pausing':
            say(chalk.yellow('⏸ Pause requested — stopping at the next safe step…'));
            break;
          case 'paused':
            if (spinner?.isSpinning) spinner.stop();
            state.paused = true;
            say(chalk.yellow('⏸ Paused. Press Ctrl+P to resume. No step will be repeated.'));
            say();
            break;
          case 'resumed':
            state.paused = false;
            say(chalk.green('▶ Resumed from the same step.'));
            say();
            break;
          case 'text':
            if (!state.printedText.has(e.text)) {
              state.printedText.add(e.text);
              say(chalk.white('⏺ ') + e.text);
              say();
            }
            break;
          case 'tool_start':
            say(chalk.green('⏺ ') + chalk.bold(formatToolCall(e.tool, e.input)));
            spin(`Running ${e.tool}…`);
            break;
          case 'tool_end': {
            state.tools.push({ tool: e.tool, ok: e.ok, ms: e.ms });
            const time = chalk.gray(` (${formatDuration(e.ms)})`);
            if (e.ok) say(chalk.gray('  ⎿  ') + (e.summary || 'done') + time);
            else say(chalk.gray('  ⎿  ') + chalk.red((e.blocked ? 'Blocked: ' : 'Error: ') + (e.summary || 'failed')) + time);
            say();
            break;
          }
          case 'fallback':
            say(chalk.yellow('↪ Switched to ') + chalk.bold(e.to) + chalk.gray(' (' + (e.reason || 'limit reached') + ')'));
            say();
            break;
          case 'usage_warning':
            say(chalk.yellow('⚠ ') + e.message);
            say();
            break;
          case 'context':
            state.context = e;
            break;
          case 'done':
            if (spinner?.isSpinning) spinner.stop();
            break;
          default:
            break;
        }
        return;
      }

      if (name === 'message_start') {
        state.model = data?.message?.model || state.model;
      } else if (name === 'content_block_delta' && data?.delta?.type === 'text_delta') {
        state.answer += data.delta.text || '';
      } else if (name === 'error') {
        state.error = data?.error?.message || 'The AI request failed';
      } else if (name === 'message_stop' || name === 'done') {
        if (spinner?.isSpinning) spinner.stop();
      }
    }
  };
}

module.exports = { createSSEParser, createRenderer, formatToolCall, formatDuration };
