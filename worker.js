// Cloudflare Worker - keeps the OpenRouter API key off the website.
// Secret: wrangler secret put OPENROUTER_API_KEY
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const GITHUB_PAGES_ORIGIN = 'https://okdarshann.github.io';
const ALLOWED_ORIGINS = new Set([
  GITHUB_PAGES_ORIGIN,
  'https://localhost',
  'capacitor://localhost'
]);
const MAX_MESSAGES = 21;
const MAX_MESSAGE_LENGTH = 12000;
const MAX_TOTAL_LENGTH = 30000;
const ALLOWED_MODELS = new Set(['openrouter/free']);

function jsonResponse(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' }
  });
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin');
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.has(origin) ? origin : GITHUB_PAGES_ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: cors });

    if (!env.OPENROUTER_API_KEY) {
      return jsonResponse({ error: { message: 'OpenRouter API key is not configured on the Worker.' } }, 500, cors);
    }

    let payload;
    try {
      payload = await req.json();
    } catch (error) {
      return jsonResponse({ error: { message: 'Request body must be valid JSON.' } }, 400, cors);
    }

    const messages = payload && payload.messages;
    if (!payload || !ALLOWED_MODELS.has(payload.model)) {
      return jsonResponse({ error: { message: 'Unsupported AI model.' } }, 400, cors);
    }
    if (!Array.isArray(messages) || messages.length < 2 || messages.length > MAX_MESSAGES ||
        !messages[0] || messages[0].role !== 'system' ||
        !messages[messages.length - 1] || messages[messages.length - 1].role !== 'user') {
      return jsonResponse({ error: { message: 'Invalid chat messages.' } }, 400, cors);
    }

    let totalLength = 0;
    for (let i = 0; i < messages.length; i++) {
      const message = messages[i];
      const validRole = i === 0
        ? message.role === 'system'
        : message.role === 'user' || message.role === 'assistant';
      if (!validRole || typeof message.content !== 'string' ||
          !message.content.trim() || message.content.length > MAX_MESSAGE_LENGTH) {
        return jsonResponse({ error: { message: 'Invalid chat message.' } }, 400, cors);
      }
      totalLength += message.content.length;
      if (totalLength > MAX_TOTAL_LENGTH) {
        return jsonResponse({ error: { message: 'Chat history is too long.' } }, 413, cors);
      }
    }

    let response;
    try {
      response = await fetch(OPENROUTER_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + env.OPENROUTER_API_KEY,
          'HTTP-Referer': 'https://okdarshann.github.io/infinite/',
          'X-Title': 'Infinite AI'
        },
        body: JSON.stringify({
          model: payload.model,
          max_tokens: 900,
          messages
        })
      });
    } catch (error) {
      return jsonResponse({ error: { message: 'OpenRouter request failed: ' + error.message } }, 502, cors);
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      return jsonResponse({ error: { message: 'OpenRouter returned an invalid response.' } }, 502, cors);
    }

    return jsonResponse(data, response.status, cors);
  }
};
