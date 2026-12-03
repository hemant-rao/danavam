/**
 * Unified line diffs for the task report (what Danavam changed, file by file).
 * LCS on the part that differs after trimming the common head and tail;
 * very large changes fall back to a whole-block replacement so the cost
 * stays bounded.
 */

const MAX_CELLS = 4_000_000;

function splitLines(text) {
  if (text === null || text === undefined) return [];
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Edit script: [{ op: ' ' | '-' | '+', line }] */
function diffLines(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const ops = a.slice(0, start).map(line => ({ op: ' ', line }));

  if (midA.length * midB.length > MAX_CELLS) {
    for (const line of midA) ops.push({ op: '-', line });
    for (const line of midB) ops.push({ op: '+', line });
  } else {
    const n = midA.length;
    const m = midB.length;
    const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) { ops.push({ op: ' ', line: midA[i] }); i++; j++; }
      else if (table[i + 1][j] >= table[i][j + 1]) { ops.push({ op: '-', line: midA[i] }); i++; }
      else { ops.push({ op: '+', line: midB[j] }); j++; }
    }
    while (i < n) ops.push({ op: '-', line: midA[i++] });
    while (j < m) ops.push({ op: '+', line: midB[j++] });
  }
  for (const line of a.slice(endA)) ops.push({ op: ' ', line });
  return ops;
}

/** Unified diff text with `context` lines around each change. */
function unifiedDiff(oldText, newText, { oldName = 'a', newName = 'b', context = 3, maxLines = 2000 } = {}) {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const ops = diffLines(a, b);
  if (!ops.some(o => o.op !== ' ')) return { text: '', added: 0, removed: 0 };
  let added = 0;
  let removed = 0;
  const out = [`--- ${oldText === null ? '/dev/null' : oldName}`, `+++ ${newText === null ? '/dev/null' : newName}`];
  // Group changes into hunks.
  const changeIdx = ops.map((o, i) => (o.op !== ' ' ? i : -1)).filter(i => i >= 0);
  let k = 0;
  while (k < changeIdx.length) {
    let hunkStart = Math.max(0, changeIdx[k] - context);
    let hunkEnd = Math.min(ops.length, changeIdx[k] + context + 1);
    while (k + 1 < changeIdx.length && changeIdx[k + 1] - context <= hunkEnd) {
      k++;
      hunkEnd = Math.min(ops.length, changeIdx[k] + context + 1);
    }
    let oldLine = 1;
    let newLine = 1;
    for (let i = 0; i < hunkStart; i++) {
      if (ops[i].op !== '+') oldLine++;
      if (ops[i].op !== '-') newLine++;
    }
    const body = ops.slice(hunkStart, hunkEnd);
    const oldCount = body.filter(o => o.op !== '+').length;
    const newCount = body.filter(o => o.op !== '-').length;
    out.push(`@@ -${oldCount ? oldLine : oldLine - 1},${oldCount} +${newCount ? newLine : newLine - 1},${newCount} @@`);
    for (const o of body) {
      out.push(o.op + o.line);
      if (o.op === '+') added++;
      if (o.op === '-') removed++;
    }
    k++;
  }
  const truncated = out.length > maxLines;
  return { text: (truncated ? out.slice(0, maxLines).concat(`… diff truncated (${out.length - maxLines} more lines)`) : out).join('\n'), added, removed, truncated };
}

module.exports = { unifiedDiff, diffLines, splitLines };
