/* Chat message alerts on Gams pages. Add <script src=".../m/chat-alerts.js">
   to a page and new chat messages pop up on it, following the choice made
   under Settings > Notifications in the chat. */
(function () {
  'use strict';
  if (window.__gamsChatAlerts) return;
  window.__gamsChatAlerts = true;

  var chatUrl = new URL('../g/g/Chat.html', document.currentScript.src).href;
  var config = {
    apiKey: 'AIzaSyDjLCH6ZZc0Cll3kBTqCbBzdGf9G34hYeo',
    authDomain: 'complex-chat-3fcb0.firebaseapp.com',
    databaseURL: 'https://complex-chat-3fcb0-default-rtdb.firebaseio.com',
    projectId: 'complex-chat-3fcb0',
    appId: '1:675459619782:web:664845fb9088770bfdb0c7'
  };
  var started = false, watched = [], me = null, blocked = {}, offset = 0, box = null, timer = null;

  /* Only the outermost page with this script shows alerts, so a game inside
     the menu does not show each message twice. Messages are used because
     file:// pages cannot read each other directly. */
  var framed = window.top !== window.self;
  var covered = false;
  window.addEventListener('message', function (e) {
    var d = e.data && e.data.gamsChatAlerts;
    if (d === 'ask' && !covered && e.source) e.source.postMessage({ gamsChatAlerts: 'here' }, '*');
    if (d === 'here' && e.source === window.top) covered = true;
  });
  if (framed) {
    window.top.postMessage({ gamsChatAlerts: 'ask' }, '*');
    setTimeout(function () { if (!covered) load(); }, 1500);
  } else {
    load();
  }

  function load() {
    var files = ['app', 'auth', 'database'];
    (function next() {
      var name = files.shift();
      if (!name) return start();
      var s = document.createElement('script');
      s.src = 'https://www.gstatic.com/firebasejs/10.12.2/firebase-' + name + '-compat.js';
      /* Taken out again so the page's own HTML stays as it was. */
      s.onload = function () { s.remove(); next(); };
      s.onerror = function () { s.remove(); }; /* offline: no alerts */
      document.head.appendChild(s);
    })();
  }

  function start() {
    if (started) return;
    started = true;
    firebase.initializeApp(config);
    var db = firebase.database();
    db.ref('.info/serverTimeOffset').on('value', function (s) { offset = s.val() || 0; });
    /* Uses the login saved by the chat page. */
    firebase.auth().onAuthStateChanged(function (user) {
      stop();
      if (!user) return;
      me = user.uid;
      listen(db.ref('banned/' + me), 'value', function (s) {
        if (s.val()) stop();
      });
      listen(db.ref('blocks/' + me), 'value', function (s) { blocked = s.val() || {}; });
      var inbox = db.ref('inbox/' + me), chats = {};
      listen(inbox, 'child_added', function (s) { chats[s.key] = watch(db, s.key); });
      listen(inbox, 'child_removed', function (s) {
        if (chats[s.key]) chats[s.key].off();
      });
    });
  }

  function listen(ref, type, fn) {
    ref.on(type, fn, function () {});
    watched.push(ref);
  }

  function stop() {
    watched.forEach(function (r) { r.off(); });
    watched = [];
    me = null;
    blocked = {};
    if (box) box.remove();
  }

  function watch(db, id) {
    var ref = db.ref('messages/' + id).limitToLast(1);
    var since = Date.now() + offset;
    var seen = {};
    listen(ref, 'child_added', function (s) {
      var m = s.val();
      if (!me || m.uid === me || m.system || blocked[m.uid] || m.at < since || seen[s.key]) return;
      seen[s.key] = true;
      if (!wanted(id)) return;
      db.ref('chats/' + id + '/title').get().then(function (t) {
        show((t.val() ? m.name + ' in ' + t.val() : m.name) + ': ' + m.text);
      }).catch(function () { show(m.name + ': ' + m.text); });
    });
    return ref;
  }

  function wanted(id) {
    try {
      var p = JSON.parse(localStorage.getItem('notify-' + me));
      return p.mode === 'all' || (p.mode === 'some' && p.ids.indexOf(id) !== -1);
    } catch (e) { return false; }
  }

  function show(text) {
    if (box) box.remove();
    box = document.createElement('div');
    box.style.cssText = 'position:fixed;right:16px;top:16px;z-index:2147483647;display:flex;' +
      'max-width:min(340px,90vw);background:#12161e;color:#e8ecf3;border:1px solid #4ea1ff;' +
      'border-radius:10px;font:14px "Segoe UI",system-ui,sans-serif;box-shadow:0 8px 24px #0008';
    var open = button(text.slice(0, 140), 'text-align:left;overflow-wrap:anywhere;padding:10px 12px');
    open.onclick = function () { box.remove(); window.open(chatUrl, 'gamschat'); };
    var close = button('\u2715', 'padding:10px 12px;color:#7d8796');
    close.onclick = function () { box.remove(); };
    close.setAttribute('aria-label', 'Dismiss');
    box.appendChild(open);
    box.appendChild(close);
    var full = document.fullscreenElement;
    (full && full.tagName !== 'IFRAME' && full.tagName !== 'CANVAS' ? full : document.body).appendChild(box);
    fade();
  }

  function button(label, css) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = 'all:unset;cursor:pointer;' + css;
    return b;
  }

  /* Stays until the page has been on screen for 8 seconds. */
  function fade() {
    clearTimeout(timer);
    if (box && !document.hidden) timer = setTimeout(function () { box.remove(); }, 8000);
  }
  document.addEventListener('visibilitychange', fade);
})();
