/**
 * Research Agent: gathers requirements from the web and writes a SPEC.md.
 *
 * Uses web search and fetch to find:
 *   - Similar projects, libraries, APIs
 *   - Best practices, patterns, standards
 *   - Technical specifications, RFCs, docs
 *   - Competitor analysis, pricing, limits
 *
 * Output: REQUIREMENTS.md with structured, actionable requirements.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { ModelRouter, parseModelRef } = require('./llm');
const { runAgent, ControlInterrupt } = require('./agent-loop');
const { ROLES, systemPrompt } = require('./agents');
const { redactText } = require('./redact');

const MAX_SEARCH_RESULTS = 8;
const MAX_FETCH_CHARS = 12000;
const RESEARCH_MODEL = { provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' };

/**
 * Search the web using a simple HTTP request to a search API.
 * Falls back to a mock in tests.
 */
async function webSearch(query, { maxResults = MAX_SEARCH_RESULTS } = {}) {
  const apiKey = process.env.DANAVAM_SEARCH_API_KEY || process.env.SERPAPI_KEY || process.env.BRAVE_API_KEY;
  if (!apiKey) {
    // No search API configured - return mock for tests, empty in prod
    if (process.env.NODE_TEST_CONTEXT) {
      return [{ title: 'Mock result for: ' + query, url: 'https://example.com', snippet: 'Mock snippet for testing.' }];
    }
    return [];
  }

  // Use Brave Search API (free tier: 2000 queries/month)
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
  try {
    const res = await fetch(url, { headers: { 'Accept': 'application/json', 'X-Subscription-Token': apiKey } });
    if (!res.ok) throw new Error(`Search API ${res.status}`);
    const data = await res.json();
    return (data.web?.results || []).map(r => ({
      title: r.title,
      url: r.url,
      snippet: r.description || r.snippet || ''
    })).slice(0, maxResults);
  } catch (error) {
    if (process.env.NODE_TEST_CONTEXT) {
      return [{ title: 'Mock result for: ' + query, url: 'https://example.com', snippet: 'Mock snippet for testing.' }];
    }
    return [];
  }
}

/**
 * Fetch a URL and return clean text content.
 */
async function webFetch(url, { maxChars = MAX_FETCH_CHARS } = {}) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DanavamResearch/1.0)' }, redirect: 'follow' });
    if (!res.ok) throw new Error(`Fetch ${res.status}`);
    const html = await res.text();
    // Simple HTML-to-text extraction (good enough for docs/specs)
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();
    return text.slice(0, maxChars);
  } catch {
    return null;
  }
}

/**
 * Build a research prompt for the analyst agent.
 */
function buildResearchPrompt(objective, sources) {
  const sourceText = sources.length
    ? sources.map((s, i) => `--- SOURCE ${i + 1} ---\nTitle: ${s.title}\nURL: ${s.url}\nContent:\n${s.content}`).join('\n\n')
    : 'No web sources found.';

  return [
    `RESEARCH OBJECTIVE:\n${objective}`,
    '',
    `GATHERED SOURCES:\n${sourceText}`,
    '',
    'YOUR TASK:',
    'Write a comprehensive REQUIREMENTS.md that a senior engineer could hand to a team.',
    'Structure it as:',
    '1. PROJECT OVERVIEW (one paragraph)',
    '2. FUNCTIONAL REQUIREMENTS (numbered, testable, with acceptance criteria)',
    '3. NON-FUNCTIONAL REQUIREMENTS (performance, security, accessibility, etc.)',
    '4. TECHNICAL CONSTRAINTS (stack, APIs, limits, dependencies)',
    '5. EDGE CASES & ERROR HANDLING',
    '6. ACCEPTANCE TESTS (one per functional requirement, executable)',
    '7. OUT OF SCOPE (explicitly excluded)',
    '',
    'Rules:',
    '- Every requirement must be specific, measurable, and verifiable.',
    '- Reference sources with [Source N] inline citations.',
    '- Flag uncertainties with ⚠️ NEEDS CLARIFICATION.',
    '- Do NOT propose implementation details (no code, no file names).',
    '- If sources conflict, note the conflict and pick the most authoritative.',
    '',
    'Output ONLY the Markdown content. No preamble, no explanation.'
  ].join('\n');
}

/**
 * Research a topic and write REQUIREMENTS.md to the working directory.
 * Returns the path to the written file.
 */
async function researchAndWriteSpec({ objective, workingDir, router, signal, log = () => {} }) {
  const searchQueries = [
    objective,
    `${objective} best practices`,
    `${objective} architecture patterns`,
    `${objective} API specification`,
    `${objective} common pitfalls`,
    `${objective} vs alternatives`
  ];

  const allSources = [];
  log({ type: 'research', phase: 'search', message: `Searching for: ${objective}` });

  // Search in parallel (limited concurrency)
  for (const query of searchQueries) {
    if (signal?.aborted) throw new ControlInterrupt('cancel', 'research');
    const results = await webSearch(query);
    for (const r of results) {
      const content = await webFetch(r.url);
      if (content) allSources.push({ ...r, content });
    }
    // Small delay to be polite to search APIs
    await new Promise(r => setTimeout(r, 200));
  }

  // Deduplicate by URL
  const uniqueSources = Object.values(allSources.reduce((map, s) => {
    if (!map[s.url] || s.content.length > map[s.url].content.length) map[s.url] = s;
    return map;
  }, {})).slice(0, 15);

  log({ type: 'research', phase: 'synthesize', message: `Synthesizing ${uniqueSources.length} sources` });

  // Run the analyst agent to write the spec
  const prompt = buildResearchPrompt(objective, uniqueSources);
  const result = await runAgent({
    router,
    candidates: [RESEARCH_MODEL],
    role: ROLES.analyst,
    gateway: null, // No tools needed for research
    task: { read: () => ({ workingDir }), writeArtifact: () => {}, update: () => {}, event: () => {} },
    key: 'research-spec',
    systemText: systemPrompt(ROLES.analyst, { workingDir }),
    userText: prompt,
    maxTurns: 1,
    signal,
    checkControl: () => signal?.aborted,
    useTools: false
  });

  const specContent = result.text.trim();
  const specPath = path.join(workingDir, 'REQUIREMENTS.md');
  fs.writeFileSync(specPath, specContent, 'utf8');

  log({ type: 'research', phase: 'done', message: `Wrote REQUIREMENTS.md (${specContent.length} chars)` });
  return { path: specPath, content: specContent, sources: uniqueSources };
}

module.exports = {
  webSearch,
  webFetch,
  researchAndWriteSpec,
  buildResearchPrompt
};