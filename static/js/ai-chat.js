/* Infinite AI chat - Claude-style chat page.
 *
 * The browser never holds an API key. It POSTs the conversation to your OpenRouter
 * proxy at AI_ENDPOINT; worker.js keeps the OpenRouter key server-side.
 * Chats are kept in this browser only (localStorage key: infinite_ai_chats).
 */
(function () {
  'use strict';

  /* ===== CONFIG ===== */
  var AI_ENDPOINT = '';                       // Set to your deployed Cloudflare Worker URL.
  var AI_MODEL = 'openrouter/free';
  var MAX_HISTORY = 20;
  var STORE_KEY = 'infinite_ai_chats';
  var NAME_KEY = 'life_user_name';            // same key auth.js uses
  var SYSTEM_PROMPT = [
    'You are Infinite AI, a warm, sharp and practical life coach inside the Infinite goal-tracking app.',
    'Your job: help people get clear on their goals and turn them into a concrete plan they can actually follow.',
    '',
    'How you coach:',
    '- If a goal is vague, ask ONE short clarifying question (why it matters, deadline, current level, time per day) before giving a plan.',
    '- Make goals SMART: specific, measurable, realistic, with a clear deadline and a single clear target.',
    '- Break big goals into yearly -> monthly -> weekly -> daily actions. Infinite has exactly these goal types, so phrase actions that way so the person can copy them into the app.',
    '- Give small, doable next steps, and always end with ONE clear action to do today.',
    '- Help with habits, focus, procrastination, motivation, study and career planning, time management and accountability.',
    '- Be honest and kind. Encourage, but do not flatter or make unrealistic promises.',
    '',
    'Style: short, clear answers (usually under 200 words), simple words, bullet points or numbered steps when listing. No long lectures.',
    'Reply in the same language the person writes in (English, Hindi, Gujarati, Hinglish, etc.).',
    'You are a coach, not a doctor, lawyer or financial advisor. For serious health, mental-health crisis, legal or money decisions, give general guidance and suggest a qualified professional.',
    'If asked who you are, say you are Infinite AI, the life coach in the Infinite app.'
  ].join('\n');

  var $ = function (id) { return document.getElementById(id); };
  var app = $('ai-app'), main = $('ai-main'), msgsEl = $('ai-messages');
  var input = $('ai-input'), sendBtn = $('ai-send'), listEl = $('ai-chat-list');

  var chats = [];            // [{id, title, messages:[{role, content}], updated}]
  var current = null;        // active chat object (null = fresh, unsaved)
  var busy = false, abortCtl = null, typeTimer = null;

  /* ===== theme + user ===== */
  try {
    var theme = localStorage.getItem('theme');
    if (theme) document.documentElement.setAttribute('data-theme', theme);
  } catch (e) {}

  var userName = '';
  try { userName = (localStorage.getItem(NAME_KEY) || '').trim(); } catch (e) {}
  userName = userName.toLowerCase().replace(/(^|\s)\S/g, function (c) { return c.toUpperCase(); });

  function greeting() {
    var h = new Date().getHours();
    var part = h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
    return userName ? part + ', ' + userName : part;
  }
  $('ai-greet-text').textContent = greeting();

  /* ===== storage ===== */
  function load() {
    try { chats = JSON.parse(localStorage.getItem(STORE_KEY) || '[]') || []; } catch (e) { chats = []; }
  }
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(chats.slice(0, 100))); } catch (e) {}
  }

  /* ===== tiny safe markdown ===== */
  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function inline(s) {
    return s
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }
  function md(src) {
    var text = esc(src), blocks = [];
    text = text.replace(/```(\w*)\n?([\s\S]*?)(```|$)/g, function (_, lang, code) {
      blocks.push('<pre><code>' + code.replace(/\n$/, '') + '</code></pre>');
      return '\u0000' + (blocks.length - 1) + '\u0000';
    });
    var out = [], lines = text.split('\n'), list = null;
    function close() { if (list) { out.push('</' + list + '>'); list = null; } }
    lines.forEach(function (line) {
      var m;
      if ((m = line.match(/^\u0000(\d+)\u0000$/))) { close(); out.push(blocks[+m[1]]); }
      else if ((m = line.match(/^(#{1,3})\s+(.*)$/))) { close(); out.push('<h' + m[1].length + '>' + inline(m[2]) + '</h' + m[1].length + '>'); }
      else if ((m = line.match(/^\s*[-*]\s+(.*)$/))) { if (list !== 'ul') { close(); out.push('<ul>'); list = 'ul'; } out.push('<li>' + inline(m[1]) + '</li>'); }
      else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { if (list !== 'ol') { close(); out.push('<ol>'); list = 'ol'; } out.push('<li>' + inline(m[1]) + '</li>'); }
      else if (!line.trim()) { close(); }
      else { close(); out.push('<p>' + inline(line) + '</p>'); }
    });
    close();
    return out.join('');
  }

  /* ===== rendering ===== */
  function scrollDown() { msgsEl.scrollTop = msgsEl.scrollHeight; }

  function addUser(text) {
    var d = document.createElement('div');
    d.className = 'ai-msg user';
    var b = document.createElement('div');
    b.className = 'bubble';
    b.textContent = text;
    d.appendChild(b);
    wrap().appendChild(d);
  }
  function addBot(text, withActions) {
    var d = document.createElement('div');
    d.className = 'ai-msg bot';
    d.innerHTML = '<div class="body"></div>';
    d.firstChild.innerHTML = text ? md(text) : '<div class="ai-typing"><span></span><span></span><span></span></div>';
    if (withActions) attachActions(d, text);
    wrap().appendChild(d);
    return d;
  }
  function attachActions(node, text) {
    var a = document.createElement('div');
    a.className = 'actions';
    a.innerHTML = '<button type="button" data-a="copy" title="Copy"><i class="fa-regular fa-copy"></i></button>' +
                  '<button type="button" data-a="retry" title="Retry"><i class="fa-solid fa-rotate-right"></i></button>';
    a.addEventListener('click', function (e) {
      var btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.a === 'copy') {
        if (navigator.clipboard) navigator.clipboard.writeText(text);
        btn.innerHTML = '<i class="fa-solid fa-check"></i>';
        setTimeout(function () { btn.innerHTML = '<i class="fa-regular fa-copy"></i>'; }, 1200);
      } else if (!busy) { retry(); }
    });
    node.appendChild(a);
  }
  function wrap() {
    var w = msgsEl.firstChild;
    if (!w) { w = document.createElement('div'); w.className = 'ai-msg-wrap'; msgsEl.appendChild(w); }
    return w;
  }

  function renderChat() {
    msgsEl.innerHTML = '';
    var has = current && current.messages.length;
    main.classList.toggle('has-chat', !!has);
    $('ai-top-title').textContent = has ? current.title : '';
    if (!has) return;
    current.messages.forEach(function (m, i) {
      if (m.role === 'user') addUser(m.content);
      else addBot(m.content, i === current.messages.length - 1);
    });
    scrollDown();
  }

  function renderList(filter) {
    listEl.innerHTML = '';
    var q = (filter || '').toLowerCase();
    var items = chats.filter(function (c) { return !q || c.title.toLowerCase().indexOf(q) !== -1; });
    if (!items.length) {
      listEl.innerHTML = '<div class="ai-empty-list">' + (q ? 'No matches' : 'No chats yet') + '</div>';
      return;
    }
    items.forEach(function (c) {
      var row = document.createElement('div');
      row.className = 'ai-chat-item' + (current && current.id === c.id ? ' active' : '');
      var t = document.createElement('span');
      t.className = 't'; t.textContent = c.title;
      var del = document.createElement('button');
      del.type = 'button'; del.className = 'del'; del.title = 'Delete chat';
      del.innerHTML = '<i class="fa-regular fa-trash-can"></i>';
      del.addEventListener('click', function (e) {
        e.stopPropagation();
        chats = chats.filter(function (x) { return x.id !== c.id; });
        save();
        if (current && current.id === c.id) newChat();
        renderList($('ai-search-input').value);
      });
      row.appendChild(t); row.appendChild(del);
      row.addEventListener('click', function () { openChat(c.id); });
      listEl.appendChild(row);
    });
  }

  /* ===== chat actions ===== */
  function stop() {
    if (abortCtl) abortCtl.abort();
    clearInterval(typeTimer);
    setBusy(false);
  }
  function newChat() {
    stop();
    current = null;
    $('ai-greet-text').textContent = greeting();
    renderChat(); renderList($('ai-search-input').value);
    input.value = ''; autosize(); input.focus();
    app.classList.remove('side-open');
  }
  function openChat(id) {
    stop();
    current = chats.filter(function (c) { return c.id === id; })[0] || null;
    renderChat(); renderList($('ai-search-input').value);
    app.classList.remove('side-open');
  }
  function setBusy(v) {
    busy = v;
    sendBtn.classList.toggle('stop', v);
    sendBtn.disabled = !v && !input.value.trim();
    sendBtn.setAttribute('aria-label', v ? 'Stop' : 'Send message');
  }

  function send() {
    if (busy) { stop(); return; }
    var text = input.value.trim();
    if (!text) return;
    if (!current) {
      current = { id: 'c' + Date.now(), title: text.split('\n')[0].slice(0, 48), messages: [], updated: Date.now() };
      chats.unshift(current);
    }
    current.messages.push({ role: 'user', content: text });
    current.updated = Date.now();
    save();
    input.value = ''; autosize();
    renderChat(); renderList($('ai-search-input').value);
    ask();
  }
  function retry() {
    if (!current) return;
    while (current.messages.length && current.messages[current.messages.length - 1].role === 'assistant') current.messages.pop();
    renderChat(); ask();
  }

  function ask() {
    setBusy(true);
    var node = addBot('', false);
    scrollDown();

    if (!AI_ENDPOINT) {
      finish(node, 'AI replies are not configured yet. Deploy `worker.js`, add your OpenRouter key as the `OPENROUTER_API_KEY` Worker secret, and set `AI_ENDPOINT` in `static/js/ai-chat.js` to the Worker URL.');
      return;
    }
    var history = current.messages.slice(-MAX_HISTORY).map(function (m) {
      return { role: m.role, content: m.content };
    });
    var sys = SYSTEM_PROMPT + (userName ? '\nThe person\'s name is ' + userName + '.' : '');
    abortCtl = new AbortController();
    fetch(AI_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: AI_MODEL,
        max_tokens: 900,
        messages: [{ role: 'system', content: sys }].concat(history)
      }),
      signal: abortCtl.signal
    })
      .then(function (r) {
        return r.json().then(function (d) {
          if (!r.ok) {
            var message = d && d.error && d.error.message || 'HTTP ' + r.status;
            throw new Error((r.status === 429 ? 'HTTP 429: ' : '') + message);
          }
          return d;
        });
      })
      .then(function (d) {
        var msg = d.choices && d.choices[0] && d.choices[0].message;
        var text = msg && typeof msg.content === 'string' ? msg.content.trim() : '';
        finish(node, text || 'I could not come up with a reply. Please try again.');
      })
      .catch(function (err) {
        if (err.name === 'AbortError') return;
        var message = /429|rate/i.test(err.message)
          ? 'The free AI is busy right now. Please wait a few seconds and press retry.'
          : 'Sorry, something went wrong (' + err.message + '). Please try again.';
        finish(node, message);
      });
  }

  /* typewriter reveal, then persist */
  function finish(node, full) {
    var body = node.firstChild, i = 0, step = Math.max(2, Math.ceil(full.length / 220));
    clearInterval(typeTimer);
    typeTimer = setInterval(function () {
      i = Math.min(full.length, i + step);
      body.innerHTML = md(full.slice(0, i));
      scrollDown();
      if (i >= full.length) {
        clearInterval(typeTimer);
        current.messages.push({ role: 'assistant', content: full });
        current.updated = Date.now();
        save();
        attachActions(node, full);
        setBusy(false);
      }
    }, 16);
  }

  /* ===== composer ===== */
  function autosize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 220) + 'px';
    if (!busy) sendBtn.disabled = !input.value.trim();
  }
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  sendBtn.addEventListener('click', send);

  /* ===== sidebar ===== */
  $('ai-new-chat').addEventListener('click', newChat);
  $('ai-side-toggle').addEventListener('click', function () {
    if (window.innerWidth <= 800) app.classList.remove('side-open');
    else app.classList.toggle('side-collapsed');
  });
  $('ai-menu-btn').addEventListener('click', function () {
    if (window.innerWidth <= 800) app.classList.add('side-open');
    else app.classList.remove('side-collapsed');
  });
  $('ai-scrim').addEventListener('click', function () { app.classList.remove('side-open'); });
  $('ai-clear-chats').addEventListener('click', function () {
    if (!chats.length) return;
    if (!window.confirm('Delete all chats? This cannot be undone.')) return;
    chats = [];
    save();
    $('ai-search-input').value = '';
    newChat();
  });
  $('ai-search-input').addEventListener('input', function (e) { renderList(e.target.value); });

  /* ===== boot ===== */
  load();
  renderChat();
  renderList();
  input.focus();
})();
