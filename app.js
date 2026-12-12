/* AI 비서실 — 비서실 지시 + 에이전트 채팅방.
   비밀값은 이 파일에 없습니다. 세션 토큰은 sessionStorage에만 둡니다. */
(function () {
  "use strict";

  var cfg = window.APP_CONFIG || {};
  var RELAY_URL = String(cfg.RELAY_URL || "").replace(/\/+$/, "");
  var GOOGLE_CLIENT_ID = String(cfg.GOOGLE_CLIENT_ID || "");

  var SESSION_KEY = "ai-office-session-v1";
  var PREFS_KEY = "ai-office-prefs-v1";
  var OFFICE_KEY = "ai-office-questions-v1";
  var CLEAR_KEY = "ai-office-cleared-v1";

  var OFFICE_POLL_MS = 25000;
  var FEED_POLL_MS = 28000;

  var SPEAKERS = {
    pickle: { name: "피클 AI", short: "피클AI", emoji: "🥒", cls: "pickle" },
    "agent-room": { name: "메타 뮤즈", short: "메타 뮤즈", emoji: "🔮", cls: "muse" },
    web: { name: "메타 뮤즈", short: "메타 뮤즈", emoji: "🔮", cls: "muse" }
  };

  var state = {
    session: null,
    tab: "office",
    target: "pickle",
    mode: "single",
    turns: 4,
    feed: [],
    officeIds: [],
    acked: {},
    cleared: false,
    officeTimer: null,
    feedTimer: null,
    inflight: false,
    googleReady: false
  };

  // ───────────────────────────── 저장소 ─────────────────────────────

  function readStore(key, fallback) {
    try {
      var raw = window.sessionStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch (err) {
      return fallback;
    }
  }

  function writeStore(key, value) {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      /* private mode: keep it in memory only */
    }
  }

  function removeStore(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch (err) {}
  }

  function savePrefs() {
    writeStore(PREFS_KEY, { tab: state.tab, target: state.target, mode: state.mode, turns: state.turns });
  }

  function loadPrefs() {
    var prefs = readStore(PREFS_KEY, null) || {};
    if (prefs.tab === "chat" || prefs.tab === "office") state.tab = prefs.tab;
    if (prefs.target === "pickle" || prefs.target === "muse") state.target = prefs.target;
    if (prefs.mode === "single" || prefs.mode === "meeting") state.mode = prefs.mode;
    if ([4, 6, 8].indexOf(Number(prefs.turns)) !== -1) state.turns = Number(prefs.turns);
  }

  // ───────────────────────────── DOM 도우미 ─────────────────────────────

  function $(selector) {
    return document.querySelector(selector);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function fmtTime(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    try {
      return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
    } catch (err) {
      return "";
    }
  }

  function parseMeeting(message) {
    var match = /^\[자동 회의 (\d+)\/(\d+)\]\s*주제:\s*([\s\S]*)$/.exec(String(message || "").trim());
    if (!match) return null;
    return { turn: Number(match[1]), max: Number(match[2]), topic: match[3].trim() };
  }

  var toastTimer = null;
  function toast(message) {
    var node = $("#toast");
    if (!node) return;
    node.textContent = message;
    node.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      node.hidden = true;
    }, 2600);
  }

  // ───────────────────────────── API ─────────────────────────────

  function ApiError(status, detail, retryAfter) {
    this.status = status;
    this.detail = detail;
    this.retryAfter = retryAfter;
    this.message = "API " + status + ": " + detail;
  }

  function api(path, options) {
    options = options || {};
    var init = { method: options.method || "GET", headers: {} };
    if (options.body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    if (options.auth !== false && state.session && state.session.token) {
      init.headers["Authorization"] = "Bearer " + state.session.token;
    }
    return fetch(RELAY_URL + path, init).then(
      function (response) {
        if (response.status === 401 && options.auth !== false) {
          handleUnauthorized();
          throw new ApiError(401, "unauthorized", null);
        }
        return response.text().then(function (text) {
          var data = null;
          if (text) {
            try {
              data = JSON.parse(text);
            } catch (err) {
              data = null;
            }
          }
          if (response.ok) return data;
          var retryAfter = response.headers.get("Retry-After") || (data && data.retry_after) || null;
          throw new ApiError(response.status, (data && (data.detail || data.message)) || response.statusText, retryAfter);
        });
      },
      function () {
        throw new ApiError(0, "network", null);
      }
    );
  }

  function describeError(err) {
    if (!err) return "알 수 없는 오류가 났어요.";
    if (err.status === 429) {
      var seconds = Number(err.retryAfter) || 60;
      return "요청이 너무 잦아요. " + seconds + "초 뒤에 다시 해 주세요.";
    }
    if (err.status === 403) return "허용된 계정이 아니에요. ALLOWED_EMAILS를 확인해 주세요.";
    if (err.status === 401) return "로그인을 확인하지 못했어요. 다시 시도해 주세요.";
    if (err.status === 422) return "보낼 수 없는 값이에요. 턴 수는 1~10 사이여야 해요.";
    if (err.status === 0) return "릴레이 서버에 연결하지 못했어요. Render 상태를 확인해 주세요.";
    if (err.status === 404) return "해당 항목을 찾지 못했어요.";
    return "처리하지 못했어요 (" + (err.status || "?") + ").";
  }

  // ───────────────────────────── 로그인 ─────────────────────────────

  function configReady() {
    return (
      /^https?:\/\//.test(RELAY_URL) &&
      RELAY_URL.indexOf("YOUR-RELAY") === -1 &&
      GOOGLE_CLIENT_ID.indexOf(".apps.googleusercontent.com") !== -1 &&
      GOOGLE_CLIENT_ID.indexOf("YOUR_GOOGLE") === -1
    );
  }

  function showLogin(message, isError) {
    stopPolling();
    var app = $("#app-screen");
    var login = $("#login-screen");
    if (app) app.hidden = true;
    if (login) login.hidden = false;
    var status = $("#login-status");
    if (status) {
      status.textContent = message || "Google 계정으로 들어가면 바로 시작해요.";
      status.classList.toggle("is-error", !!isError);
    }
    var warning = $("#config-warning");
    if (warning) warning.hidden = configReady();
    if (configReady()) renderGoogleButton();
  }

  function showApp() {
    var app = $("#app-screen");
    var login = $("#login-screen");
    if (login) login.hidden = true;
    if (app) app.hidden = false;
    var email = (state.session && state.session.email) || "";
    var who = $("#signed-in");
    if (who) who.textContent = email ? email + " · 세션 24시간" : "로그인됨";
    switchTab(state.tab, true);
    loadOfficeQuestions();
    startPolling();
  }

  function handleUnauthorized() {
    state.session = null;
    removeStore(SESSION_KEY);
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (err) {}
    }
    showLogin("세션이 만료됐어요. 다시 로그인해 주세요.", true);
  }

  function renderGoogleButton() {
    var slot = $("#gsi-button");
    if (!slot) return;
    if (!window.google || !window.google.accounts || !window.google.accounts.id) return;
    if (state.googleReady) return;
    try {
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: onCredential,
        auto_select: false,
        cancel_on_tap_outside: true
      });
      slot.textContent = "";
      window.google.accounts.id.renderButton(slot, {
        theme: "filled_black",
        size: "large",
        shape: "pill",
        text: "signin_with",
        logo_alignment: "left",
        locale: "ko"
      });
      state.googleReady = true;
    } catch (err) {
      setLoginStatus("Google 로그인을 준비하지 못했어요. client ID를 확인해 주세요.", true);
    }
  }

  function setLoginStatus(message, isError) {
    var status = $("#login-status");
    if (!status) return;
    status.textContent = message;
    status.classList.toggle("is-error", !!isError);
  }

  function onCredential(response) {
    if (!response || !response.credential) return;
    setLoginStatus("확인 중…", false);
    api("/api/auth/google", { method: "POST", body: { credential: response.credential }, auth: false }).then(
      function (data) {
        state.session = { token: data.session_token, email: data.email, expiresAt: data.expires_at };
        writeStore(SESSION_KEY, state.session);
        setLoginStatus("들어왔어요.", false);
        showApp();
      },
      function (err) {
        setLoginStatus(describeError(err), true);
      }
    );
  }

  function logout() {
    state.session = null;
    state.feed = [];
    state.officeIds = [];
    state.acked = {};
    removeStore(SESSION_KEY);
    removeStore(OFFICE_KEY);
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (err) {}
    }
    renderChat();
    renderOffice();
    showLogin("나갔어요. 다시 들어오려면 Google로 로그인해 주세요.", false);
  }

  // ───────────────────────────── 탭 ─────────────────────────────

  function switchTab(tab, silent) {
    state.tab = tab === "chat" ? "chat" : "office";
    savePrefs();
    var tabs = document.querySelectorAll(".tab");
    Array.prototype.forEach.call(tabs, function (node) {
      var active = node.getAttribute("data-tab") === state.tab;
      node.classList.toggle("is-active", active);
      node.setAttribute("aria-selected", active ? "true" : "false");
    });
    var office = $("#panel-office");
    var chat = $("#panel-chat");
    if (office) office.hidden = state.tab !== "office";
    if (chat) chat.hidden = state.tab !== "chat";
    if (!silent) startPolling();
  }

  // ───────────────────────────── 폴링 ─────────────────────────────

  function stopPolling() {
    if (state.officeTimer) window.clearInterval(state.officeTimer);
    if (state.feedTimer) window.clearInterval(state.feedTimer);
    state.officeTimer = null;
    state.feedTimer = null;
  }

  function startPolling() {
    stopPolling();
    if (!state.session) return;
    if (state.tab === "office") {
      refreshOffice();
      state.officeTimer = window.setInterval(refreshOffice, OFFICE_POLL_MS);
    } else {
      syncFeed();
      state.feedTimer = window.setInterval(syncFeed, FEED_POLL_MS);
    }
  }

  // ───────────────────────────── 비서실 지시 ─────────────────────────────

  function loadOfficeQuestions() {
    var saved = readStore(OFFICE_KEY, []);
    state.officeIds = Array.isArray(saved) ? saved.slice(-30) : [];
    renderOffice();
  }

  function saveOfficeQuestions() {
    writeStore(OFFICE_KEY, state.officeIds.slice(-30));
  }

  function questionById(id) {
    for (var i = 0; i < state.officeIds.length; i += 1) {
      if (state.officeIds[i].id === id) return state.officeIds[i];
    }
    return null;
  }

  function askOnce() {
    var input = $("#office-input");
    if (!input || state.inflight) return;
    var text = input.value.trim();
    if (!text) {
      toast("물어볼 내용을 먼저 적어 주세요.");
      input.focus();
      return;
    }
    state.inflight = true;
    setSending(true, "#office-send");
    api("/api/muse-chat/send", { method: "POST", body: { message: text, target: state.target } }).then(
      function (data) {
        var item = data.item;
        state.officeIds.push({
          id: item.id,
          message: item.message,
          target: item.source === "pickle" ? "pickle" : "muse",
          createdAt: item.created_at,
          status: item.status,
          reply: item.reply
        });
        saveOfficeQuestions();
        input.value = "";
        renderOffice();
        updateOfficeHint();
        toast(item.source === "pickle" ? "피클 AI에게 전달했어요." : "메타 뮤즈에게 전달했어요.");
        refreshOffice();
      },
      function (err) {
        toast(describeError(err));
      }
    ).then(function () {
      state.inflight = false;
      setSending(false, "#office-send");
    });
  }

  function setSending(busy, selector) {
    var button = $(selector);
    if (button) button.disabled = busy;
  }

  function refreshOffice() {
    if (!state.session) return;
    api("/api/muse-chat/replies?limit=100").then(
      function (data) {
        var items = (data && data.items) || [];
        var touched = [];
        var byId = {};
        items.forEach(function (item) {
          byId[item.id] = item;
        });
        state.officeIds.forEach(function (entry) {
          var fresh = byId[entry.id];
          if (fresh) {
            entry.message = fresh.message;
            entry.reply = fresh.reply;
            entry.status = fresh.status;
            entry.repliedAt = fresh.replied_at;
            touched.push(fresh.id);
          }
        });
        if (touched.length) {
          saveOfficeQuestions();
          renderOffice();
          ackItems(touched);
        }
        var stamp = fmtTime(new Date().toISOString());
        var note = $("#office-poll-note");
        if (note) note.textContent = "25초마다 확인 · 마지막 " + stamp;
      },
      function (err) {
        var note = $("#office-poll-note");
        if (note) note.textContent = describeError(err);
      }
    );
  }

  function renderOffice() {
    var box = $("#office-answers");
    if (!box) return;
    box.textContent = "";
    if (!state.officeIds.length) {
      box.appendChild(el("p", "empty", "아직 받은 답변이 없어요. 위에서 한 번 물어보세요."));
      return;
    }
    state.officeIds
      .slice()
      .reverse()
      .forEach(function (entry) {
        box.appendChild(renderAnswerCard(entry));
      });
  }

  function renderAnswerCard(entry) {
    var card = el("div", "answer-card");
    var parsed = parseMeeting(entry.message || "");
    var question = parsed ? parsed.topic : entry.message || "";
    var q = el("p", "answer-q", "");
    q.appendChild(el("span", "", "Q. "));
    q.appendChild(document.createTextNode(question));
    card.appendChild(q);

    var speaker = entry.target === "pickle" ? SPEAKERS.pickle : SPEAKERS.muse;
    if (entry.reply) {
      card.appendChild(el("div", "answer-body", entry.reply));
      var meta = el("div", "answer-meta");
      meta.appendChild(el("span", "speaker-dot " + speaker.cls));
      meta.appendChild(document.createTextNode(speaker.name + " · " + fmtTime(entry.repliedAt || entry.createdAt)));
      card.appendChild(meta);
    } else {
      var waiting = el("div", "answer-body waiting", "답변을 기다리고 있어요…");
      card.appendChild(waiting);
      var meta2 = el("div", "answer-meta");
      meta2.appendChild(el("span", "speaker-dot " + speaker.cls));
      meta2.appendChild(document.createTextNode(speaker.name + " · 전달 " + fmtTime(entry.createdAt)));
      card.appendChild(meta2);
    }
    return card;
  }

  function updateOfficeHint() {
    var hint = $("#office-hint");
    if (!hint) return;
    var name = state.target === "pickle" ? "피클 AI" : "메타 뮤즈";
    hint.textContent = name + "에게 한 번 묻습니다.";
    var cards = document.querySelectorAll(".target-card");
    Array.prototype.forEach.call(cards, function (card) {
      var selected = card.getAttribute("data-target") === state.target;
      card.classList.toggle("is-selected", selected);
      card.setAttribute("aria-checked", selected ? "true" : "false");
    });
    var chatTarget = $("#chat-target");
    if (chatTarget) chatTarget.textContent = "🎯 " + name;
  }

  function selectTarget(target) {
    state.target = target === "muse" ? "muse" : "pickle";
    savePrefs();
    updateOfficeHint();
    updateComposer();
  }

  // ───────────────────────────── 채팅방 ─────────────────────────────

  function syncFeed() {
    if (!state.session) return;
    api("/api/agent-chat/feed?limit=200").then(
      function (data) {
        var items = (data && data.items) || [];
        state.feed = items;
        var touched = items.filter(function (item) {
          return item.status === "done" && item.reply;
        }).map(function (item) {
          return item.id;
        });
        renderChat();
        ackItems(touched);
        var stamp = fmtTime(new Date().toISOString());
        var label = "28초마다 동기화 · 마지막 " + stamp;
        var pendingMeeting = items.filter(function (item) {
          return item.status === "pending" && item.meeting_id;
        })[0];
        if (pendingMeeting) {
          label = "🤝 회의 " + pendingMeeting.turn_index + "/" + pendingMeeting.max_turns + " · 다음 답변을 기다려요";
        }
        var sync = $("#chat-sync");
        if (sync) sync.textContent = label;
      },
      function (err) {
        var sync = $("#chat-sync");
        if (sync) sync.textContent = describeError(err);
      }
    );
  }

  function ackItems(ids) {
    var fresh = (ids || []).filter(function (id) {
      return id && !state.acked[id];
    });
    if (!fresh.length) return;
    fresh.forEach(function (id) {
      state.acked[id] = true;
    });
    api("/api/muse-chat/ack", { method: "POST", body: { ids: fresh } }).catch(function () {});
  }

  function isNearBottom(node) {
    return node.scrollHeight - node.scrollTop - node.clientHeight < 80;
  }

  function renderChat() {
    var box = $("#chat-messages");
    if (!box) return;
    var nearBottom = isNearBottom(box);
    var wasEmpty = !box.querySelector(".row");

    box.textContent = "";
    if (!state.feed.length) {
      var empty = el("div", "empty-chat");
      empty.appendChild(el("p", "empty-title", "대화방이 비어 있어요"));
      empty.appendChild(el("p", "empty-sub", "아래에서 질문을 보내거나 자동 회의를 켜 보세요."));
      box.appendChild(empty);
      return;
    }

    var items = state.feed;
    var hidden = 0;
    if (state.cleared) {
      var pendingItems = state.feed.filter(function (item) {
        return item.status === "pending";
      });
      var doneItems = state.feed.filter(function (item) {
        return item.status === "done";
      });
      var tail = doneItems.slice(-2);
      items = pendingItems.concat(tail).sort(function (a, b) {
        return String(a.created_at).localeCompare(String(b.created_at));
      });
      hidden = state.feed.length - items.length;
    }
    if (hidden > 0) {
      var summary = el("div", "summary-row", "지난 대화 " + hidden + "개를 접었어요");
      box.appendChild(summary);
    }

    items.forEach(function (item) {
      renderItem(item, box);
    });

    var clearBtn = $("#clear-btn");
    var restoreBtn = $("#restore-btn");
    if (clearBtn) clearBtn.hidden = state.cleared;
    if (restoreBtn) restoreBtn.hidden = !state.cleared;

    if (nearBottom || wasEmpty) {
      box.scrollTop = box.scrollHeight;
    }
  }

  function renderItem(item, box) {
    var speaker = SPEAKERS[item.source] || SPEAKERS.muse;
    var parsed = parseMeeting(item.message || "");
    var isRelayed = !!(item.meeting_id && item.turn_index && item.turn_index >= 2);

    if (isRelayed) {
      box.appendChild(renderRelayBlock(item));
    } else {
      box.appendChild(renderMyBubble(item, parsed, speaker));
    }

    if (item.reply) {
      box.appendChild(renderTheirsBubble(item, speaker));
    } else if (item.status === "pending") {
      box.appendChild(renderWaitingBubble(item, speaker));
    }
  }

  function renderMyBubble(item, parsed, speaker) {
    var row = el("div", "row mine");
    var stack = el("div", "stack");
    var meta = el("div", "msg-meta");
    if (item.meeting_id && item.turn_index) {
      meta.appendChild(el("span", "turn-tag meeting", "회의 " + item.turn_index + "/" + item.max_turns));
    }
    meta.appendChild(document.createTextNode(fmtTime(item.created_at)));
    stack.appendChild(meta);
    var text = parsed ? parsed.topic : item.message;
    stack.appendChild(el("div", "bubble mine", text));
    row.appendChild(stack);
    return row;
  }

  function renderRelayBlock(item) {
    var speaker = SPEAKERS[item.source] || SPEAKERS.muse;
    var wrap = el("div", "relay-block");
    var button = el("button", "relay-badge");
    button.type = "button";
    button.setAttribute("aria-expanded", "false");
    var label = "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + speaker.short + "에게 " +
      (item.status === "pending" ? "전달 중" : "전달 완료");
    button.appendChild(document.createTextNode(label));
    button.appendChild(el("span", "chev", "▾"));

    var detail = el("div", "relay-detail", item.message || "");
    detail.hidden = true;
    button.addEventListener("click", function () {
      var open = detail.hidden;
      detail.hidden = !open;
      button.setAttribute("aria-expanded", open ? "true" : "false");
      var chev = button.querySelector(".chev");
      if (chev) chev.textContent = open ? "▴" : "▾";
    });

    wrap.appendChild(button);
    wrap.appendChild(detail);
    return wrap;
  }

  function renderTheirsBubble(item, speaker) {
    var row = el("div", "row theirs");
    row.appendChild(el("span", "avatar " + speaker.cls, speaker.emoji));
    var stack = el("div", "stack");
    var who = el("div", "who");
    who.appendChild(el("span", "name", speaker.name));
    if (item.meeting_id && item.turn_index) {
      who.appendChild(el("span", "turn-tag meeting", "회의 " + item.turn_index + "/" + item.max_turns));
    }
    stack.appendChild(who);
    stack.appendChild(el("div", "bubble " + speaker.cls, item.reply));
    stack.appendChild(el("div", "msg-meta", fmtTime(item.replied_at)));
    row.appendChild(stack);
    return row;
  }

  function renderWaitingBubble(item, speaker) {
    var row = el("div", "row theirs");
    row.appendChild(el("span", "avatar " + speaker.cls, speaker.emoji));
    var stack = el("div", "stack");
    var who = el("div", "who");
    who.appendChild(el("span", "name", speaker.name));
    if (item.meeting_id && item.turn_index) {
      who.appendChild(el("span", "turn-tag meeting", "회의 " + item.turn_index + "/" + item.max_turns));
    }
    stack.appendChild(who);
    var bubble = el("div", "bubble typing " + speaker.cls);
    bubble.appendChild(document.createTextNode("다음 답변을 기다려요"));
    bubble.appendChild(el("span", "dot"));
    bubble.appendChild(el("span", "dot"));
    bubble.appendChild(el("span", "dot"));
    stack.appendChild(bubble);
    row.appendChild(stack);
    return row;
  }

  function sendChat() {
    var input = $("#chat-input");
    if (!input || state.inflight) return;
    var text = input.value.trim();
    if (!text) {
      toast("보낼 내용을 적어 주세요.");
      input.focus();
      return;
    }
    var meeting = state.mode === "meeting";
    var body = { message: text };
    if (meeting) {
      body.meeting_turns = state.turns;
    } else {
      body.target = state.target;
    }
    state.inflight = true;
    setSending(true, "#chat-send");
    api("/api/muse-chat/send", { method: "POST", body: body }).then(
      function () {
        input.value = "";
        resizeInput();
        updateComposer();
        syncFeed();
        toast(meeting ? "🤝 " + state.turns + "턴 자동 회의를 시작했어요." : "질문을 보냈어요.");
      },
      function (err) {
        toast(describeError(err));
      }
    ).then(function () {
      state.inflight = false;
      setSending(false, "#chat-send");
    });
  }

  function resizeInput() {
    var input = $("#chat-input");
    if (!input) return;
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
  }

  function updateComposer() {
    var modeButtons = document.querySelectorAll(".mode-btn");
    Array.prototype.forEach.call(modeButtons, function (button) {
      button.classList.toggle("is-active", button.getAttribute("data-mode") === state.mode);
    });
    var pills = $("#turn-pills");
    if (pills) pills.hidden = state.mode !== "meeting";
    var pillButtons = document.querySelectorAll(".pill[data-turns]");
    Array.prototype.forEach.call(pillButtons, function (button) {
      button.classList.toggle("is-active", Number(button.getAttribute("data-turns")) === state.turns);
    });

    var helper = $("#composer-helper");
    var input = $("#chat-input");
    var targetName = state.target === "pickle" ? "피클 AI" : "메타 뮤즈";
    if (state.mode === "meeting") {
      var texts = {
        4: "🤝 4턴: 뮤즈 → 피클 → 뮤즈 → 피클. 네 번 주고받고 회의가 끝나요.",
        6: "🤝 6턴: 세 번씩 주고받아요. 조금 더 깊게 논의해요.",
        8: "🤝 8턴: 네 번씩 주고받아요. 가장 깊지만 답이 늦어요."
      };
      if (helper) helper.textContent = texts[state.turns] || texts[4];
      if (input) input.placeholder = "회의 주제를 적어 주세요 — 예) 이번 주말 가족 일정 정리";
    } else {
      if (helper) helper.textContent = targetName + "에게 한 번 묻습니다. 회의를 원하면 위에서 🤝 자동 회의를 켜세요.";
      if (input) input.placeholder = "한 번만 물어볼 내용을 적어 주세요";
    }
    var chatTarget = $("#chat-target");
    if (chatTarget) {
      chatTarget.hidden = state.mode === "meeting";
      chatTarget.textContent = "🎯 " + targetName;
    }
    var send = $("#chat-send");
    if (send) send.disabled = state.inflight;
  }

  function setCleared(cleared) {
    state.cleared = cleared;
    writeStore(CLEAR_KEY, cleared);
    renderChat();
    toast(cleared ? "완료된 대화를 접었어요." : "접었던 대화를 되돌렸어요.");
  }

  // ───────────────────────────── 시작 ─────────────────────────────

  function bind() {
    var tabs = document.querySelectorAll(".tab");
    Array.prototype.forEach.call(tabs, function (node) {
      node.addEventListener("click", function () {
        switchTab(node.getAttribute("data-tab"), false);
      });
    });

    var cards = document.querySelectorAll(".target-card");
    Array.prototype.forEach.call(cards, function (card) {
      card.addEventListener("click", function () {
        selectTarget(card.getAttribute("data-target"));
      });
    });

    var officeSend = $("#office-send");
    if (officeSend) officeSend.addEventListener("click", askOnce);
    var officeInput = $("#office-input");
    if (officeInput) {
      officeInput.addEventListener("keydown", function (event) {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") askOnce();
      });
    }

    var modeButtons = document.querySelectorAll(".mode-btn");
    Array.prototype.forEach.call(modeButtons, function (button) {
      button.addEventListener("click", function () {
        state.mode = button.getAttribute("data-mode") === "meeting" ? "meeting" : "single";
        savePrefs();
        updateComposer();
      });
    });

    var pillButtons = document.querySelectorAll(".pill[data-turns]");
    Array.prototype.forEach.call(pillButtons, function (button) {
      button.addEventListener("click", function () {
        state.turns = Number(button.getAttribute("data-turns")) || 4;
        savePrefs();
        updateComposer();
      });
    });

    var chatTarget = $("#chat-target");
    if (chatTarget) {
      chatTarget.addEventListener("click", function () {
        selectTarget(state.target === "pickle" ? "muse" : "pickle");
      });
    }

    var chatSend = $("#chat-send");
    if (chatSend) chatSend.addEventListener("click", sendChat);
    var chatInput = $("#chat-input");
    if (chatInput) {
      chatInput.addEventListener("input", function () {
        resizeInput();
      });
      chatInput.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          sendChat();
        }
      });
    }

    var clearBtn = $("#clear-btn");
    if (clearBtn) clearBtn.addEventListener("click", function () { setCleared(true); });
    var restoreBtn = $("#restore-btn");
    if (restoreBtn) restoreBtn.addEventListener("click", function () { setCleared(false); });

    var logoutBtn = $("#logout-btn");
    if (logoutBtn) logoutBtn.addEventListener("click", logout);

    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        stopPolling();
      } else if (state.session) {
        startPolling();
      }
    });
  }

  function boot() {
    loadPrefs();
    state.cleared = readStore(CLEAR_KEY, false) === true;
    bind();
    updateOfficeHint();
    updateComposer();

    if (!configReady()) {
      showLogin("설정을 채우면 로그인 버튼이 나타나요.", false);
      return;
    }

    var saved = readStore(SESSION_KEY, null);
    if (saved && saved.token && saved.expiresAt && saved.expiresAt * 1000 > Date.now()) {
      state.session = saved;
      showApp();
      return;
    }
    showLogin("", false);

    var tries = 0;
    var timer = window.setInterval(function () {
      tries += 1;
      if (window.google && window.google.accounts && window.google.accounts.id) {
        window.clearInterval(timer);
        renderGoogleButton();
      } else if (tries > 20) {
        window.clearInterval(timer);
        setLoginStatus("Google 로그인 스크립트를 불러오지 못했어요. 새로고침하거나 광고 차단을 잠시 꺼 주세요.", true);
      }
    }, 300);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
