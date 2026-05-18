/**
 * Move & Bloom — API proxy server
 * Run: ANTHROPIC_API_KEY=sk-... node server.js
 *
 * Endpoints
 *   POST /api/coaching   { exerciseId, exerciseName, category, steps: [{title, instruction}] }
 *                        → { scripts: ["spoken script 0", "spoken script 1", ...] }
 *
 *   POST /api/closing    { exerciseName, category }
 *                        → { script: "warm closing message" }
 */

const http  = require('http');
const https = require('https');

const PORT   = process.env.PORT || 3001;
const APIKEY = process.env.ANTHROPIC_API_KEY || '';

if (!APIKEY) {
  console.error('ERROR: set ANTHROPIC_API_KEY environment variable');
  process.exit(1);
}

// ── tiny helpers ─────────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 32_000) reject(new Error('body too large')); });
    req.on('end',  () => resolve(raw));
    req.on('error', reject);
  });
}

function claudeRequest(messages, maxTokens = 1500) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: maxTokens,
      messages
    });
    const opts = {
      hostname: 'api.anthropic.com',
      path:     '/v1/messages',
      method:   'POST',
      headers: {
        'Content-Type':      'application/json',
        'Content-Length':    Buffer.byteLength(body),
        'x-api-key':         APIKEY,
        'anthropic-version': '2023-06-01'
      }
    };
    const req = https.request(opts, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end',  () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type':                'application/json',
    'Access-Control-Allow-Origin': '*'   // tighten in production
  });
  res.end(body);
}

// ── route handlers ────────────────────────────────────────────────────────────
async function handleCoaching(req, res) {
  let payload;
  try { payload = JSON.parse(await readBody(req)); }
  catch { return json(res, 400, { error: 'invalid JSON' }); }

  const { exerciseName, category, steps } = payload;
  if (!exerciseName || !category || !Array.isArray(steps) || steps.length === 0)
    return json(res, 400, { error: 'missing fields' });

  // Build a single prompt that returns ALL step scripts as a JSON array.
  // One API call per exercise session instead of one per step.
  const stepsText = steps.map((s, i) =>
    `Step ${i + 1} — "${s.title}": ${s.instruction}`
  ).join('\n');

  const prompt = `You are a warm, kind, patient fitness coach guiding a 70-year-old woman through a ${category} exercise called "${exerciseName}".

For EACH of the ${steps.length} steps below, write a short SPOKEN coaching script (2–4 sentences).

Rules for every script:
- Sound like a caring friend, not a robot or fitness instructor
- Use natural spoken rhythm — commas and ellipses create gentle pauses
- Short, simple words only
- Affirming language: "lovely", "that's it", "beautifully", "well done"
- Second person ("you", "your")
- No anatomy jargon
- Step 1 should open with a warm welcome
- The last step should make her feel proud and accomplished

Steps:
${stepsText}

Return ONLY a valid JSON array of ${steps.length} strings (one per step), nothing else.
Example format: ["script for step 1", "script for step 2"]`;

  try {
    const data = await claudeRequest([{ role: 'user', content: prompt }], 1500);
    const raw = data?.content?.[0]?.text?.trim() ?? '[]';
    // Strip any accidental markdown fences
    const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
    const scripts = JSON.parse(cleaned);
    if (!Array.isArray(scripts)) throw new Error('not an array');
    return json(res, 200, { scripts });
  } catch (err) {
    console.error('coaching error:', err.message);
    // Graceful fallback — return original instructions unchanged
    return json(res, 200, { scripts: steps.map(s => s.instruction) });
  }
}

async function handleClosing(req, res) {
  let payload;
  try { payload = JSON.parse(await readBody(req)); }
  catch { return json(res, 400, { error: 'invalid JSON' }); }

  const { exerciseName, category } = payload;
  if (!exerciseName || !category)
    return json(res, 400, { error: 'missing fields' });

  const prompt = `Write a warm, personal, spoken congratulations for a 70-year-old woman who just finished a ${category} exercise called "${exerciseName}". 2–3 sentences. Sound like a proud, loving friend. Use natural spoken rhythm with gentle pauses. End with encouragement to come back tomorrow. No jargon. Return only the spoken words.`;

  try {
    const data = await claudeRequest([{ role: 'user', content: prompt }], 300);
    const script = data?.content?.[0]?.text?.trim();
    return json(res, 200, { script: script || '' });
  } catch (err) {
    console.error('closing error:', err.message);
    return json(res, 200, { script: '' }); // frontend has a fallback
  }
}

// ── server ────────────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' });
    return res.end();
  }

  if (req.method === 'POST' && req.url === '/api/coaching') return handleCoaching(req, res);
  if (req.method === 'POST' && req.url === '/api/closing')  return handleClosing(req, res);

  res.writeHead(404); res.end('Not found');
});

server.listen(PORT, () => console.log(`Move & Bloom API server running on http://localhost:${PORT}`));
