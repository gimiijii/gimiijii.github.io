/* 카테고리 내용 보기와 고치기.
   - 공개 카테고리: 누구나 읽고, 비밀번호를 넣은 사람만 고칩니다.
   - 잠긴 카테고리: 글과 파일을 이 브라우저에서 비밀번호로 암호화한 뒤 저장합니다.
   비밀번호는 이 페이지 밖으로 나가지 않습니다. */
(function () {
  "use strict";

  var root = document.getElementById("space");
  if (!root) return;
  var URL_ = (window.SITE_CONFIG && window.SITE_CONFIG.scriptUrl) || "";
  var SPACE = root.dataset.space;
  var LOCKED = root.dataset.mode === "locked";
  var FIRST_FOLDER = root.dataset.firstFolder || "";
  var ITER = 400000;
  var MIN_LEN = 12;
  var MAX_FILE = 10 * 1024 * 1024;
  var SESSION_KEY = "ezsci-auth";

  var A = { key: null, token: null };
  var S = { data: null, draft: null, busy: false, note: "", noteKind: "", newFiles: [], gate: false };
  var uid = 0;
  function nid(p) { uid += 1; return p + "-" + uid; }

  /* ---------- helpers ---------- */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function btn(label, cls, fn) {
    var b = el("button", cls || "btn", label);
    b.type = "button";
    if (fn) b.addEventListener("click", fn);
    return b;
  }
  function field(labelText, input, hint) {
    var f = el("div", "field");
    var l = el("label", null, labelText);
    l.htmlFor = input.id;
    f.appendChild(l); f.appendChild(input);
    if (hint) f.appendChild(el("span", "hint", hint));
    return f;
  }
  function input(type, id, value, placeholder, label) {
    var i = document.createElement(type === "textarea" ? "textarea" : "input");
    if (type !== "textarea") i.type = type;
    i.id = id; i.value = value || "";
    if (placeholder) i.placeholder = placeholder;
    if (label) i.setAttribute("aria-label", label);
    i.autocomplete = "off";
    return i;
  }
  function toB64(bytes) {
    var s = "", chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return btoa(s);
  }
  function fromB64(str) {
    var bin = atob(str), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function hex(bytes) {
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
    return s;
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function safeUrl(u) { return /^https?:\/\//i.test(u || "") ? u : ""; }
  function sizeText(n) {
    if (!(n > 0)) return "";
    return n >= 1048576 ? (n / 1048576).toFixed(1) + "MB" : Math.max(1, Math.round(n / 1024)) + "KB";
  }

  async function api(body) {
    var res = await fetch(URL_, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body)
    });
    return res.json();
  }

  /* ---------- password, key, session ---------- */
  async function derive(password, salt, iter) {
    var base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
    var bits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: salt, iterations: iter }, base, 512));
    return { raw: bits.slice(0, 32), token: hex(bits.slice(32)) };
  }
  async function setAuth(raw, token) {
    A.key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    A.token = token;
    // 같은 탭에서 카테고리를 옮겨 다닐 때 다시 묻지 않도록, 탭을 닫으면 사라지는 곳에만 둡니다.
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ k: toB64(raw), t: token })); } catch (e) {}
  }
  function clearAuth() {
    A.key = null; A.token = null;
    try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
  }
  async function loadSession() {
    try {
      var s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
      if (s && s.k && s.t) {
        A.key = await crypto.subtle.importKey("raw", fromB64(s.k), "AES-GCM", false, ["encrypt", "decrypt"]);
        A.token = s.t;
      }
    } catch (e) { A.key = null; A.token = null; }
  }
  async function encryptBytes(bytes) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, A.key, bytes);
    return { iv: toB64(iv), bytes: new Uint8Array(ct) };
  }
  async function decryptBytes(iv, bytes) {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, A.key, bytes));
  }

  /* ---------- data ---------- */
  function blank() { return { folders: [{ name: FIRST_FOLDER, items: [] }] }; }
  function normalize(d) {
    var folders = Array.isArray(d && d.folders) ? d.folders : [];
    return {
      folders: folders.map(function (f) {
        return {
          name: String((f && f.name) || ""),
          items: (Array.isArray(f && f.items) ? f.items : []).map(function (it) {
            var file = null;
            if (it && it.file && it.file.id) {
              file = { id: String(it.file.id), name: String(it.file.name || "파일"), size: Number(it.file.size) || 0, type: String(it.file.type || "") };
              if (it.file.iv) file.iv = String(it.file.iv);
              if (it.file.url) file.url = String(it.file.url);
            }
            return { title: String((it && it.title) || ""), url: String((it && it.url) || ""),
                     body: String((it && (it.body || it.note)) || ""), file: file };
          })
        };
      })
    };
  }
  function fileIds(d) {
    var ids = [];
    d.folders.forEach(function (f) { f.items.forEach(function (it) { if (it.file) ids.push(it.file.id); }); });
    return ids;
  }
  function countItems(d) { return d.folders.reduce(function (n, f) { return n + f.items.length; }, 0); }

  // 내용을 불러옵니다. 잠긴 카테고리에서 열쇠가 맞지 않으면 "auth" 를 던집니다.
  async function loadData() {
    var body = { action: "spaceGet", space: SPACE };
    if (LOCKED) body.token = A.token;
    var res = await api(body);
    if (!res || !res.ok) throw new Error(res && res.error === "auth" ? "auth" : "load");
    if (!res.exists) return blank();
    if (!LOCKED) return normalize(res.data);
    var pt = await decryptBytes(res.iv, fromB64(res.ct));
    return normalize(JSON.parse(new TextDecoder().decode(pt)));
  }
  async function storeData(data) {
    var body = { action: "spaceSet", space: SPACE, token: A.token };
    if (LOCKED) {
      var sealed = await encryptBytes(new TextEncoder().encode(JSON.stringify(data)));
      body.iv = sealed.iv; body.ct = toB64(sealed.bytes);
    } else {
      body.data = data;
    }
    return api(body);
  }
  function dropFiles(ids) {
    ids.forEach(function (id) { api({ action: "fileDel", id: id, token: A.token }).catch(function () {}); });
  }

  /* ---------- screens ---------- */
  function clear() { root.textContent = ""; }
  function message(title, text) {
    clear();
    var box = el("div", "empty");
    box.appendChild(el("strong", null, title));
    box.appendChild(document.createTextNode(text));
    root.appendChild(box);
  }
  function lockIcon() {
    var s = el("span", "lock-mark");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>';
    return s;
  }
  function status(form) {
    var out = el("p", "notice"); out.hidden = true; out.setAttribute("role", "status");
    form.appendChild(out);
    return function (text, kind) { out.hidden = false; out.className = "notice" + (kind ? " " + kind : ""); out.textContent = text; };
  }

  // 비밀번호 입력 또는 처음 정하기. 끝나면 done() 을 부릅니다.
  function gateForm(meta, done, onCancel) {
    var form = el("form", "card lock-card");
    form.noValidate = true;
    form.appendChild(lockIcon());
    var first = !meta.exists;
    form.appendChild(el("h2", null, first ? "비밀번호 정하기" : (LOCKED ? "잠긴 공간입니다" : "관리자 확인")));
    form.appendChild(el("p", "sub", first
      ? "이 사이트를 처음 관리하는 것입니다. 앞으로 쓸 비밀번호를 정해 주세요. 잠긴 공간과 글 올리기에 같은 비밀번호를 씁니다."
      : (LOCKED ? "비밀번호를 입력하면 열립니다." : "비밀번호를 입력하면 이 카테고리를 고칠 수 있습니다.")));
    var a = input("password", nid("pw"));
    var b = input("password", nid("pw"));
    form.appendChild(field(first ? "새 비밀번호" : "비밀번호", a, first ? MIN_LEN + "자 이상. 잊어버리면 잠긴 공간의 내용을 되찾을 수 없습니다." : ""));
    if (first) form.appendChild(field("한 번 더 입력", b));
    var row = el("div", "vault-actions");
    var go = el("button", "btn", first ? "이 비밀번호로 정하기" : "열기"); go.type = "submit";
    row.appendChild(go);
    if (onCancel) row.appendChild(btn("닫기", "btn ghost", onCancel));
    form.appendChild(row);
    var say = status(form);

    form.addEventListener("submit", async function (ev) {
      ev.preventDefault();
      if (first) {
        if (a.value.length < MIN_LEN) { say("비밀번호를 " + MIN_LEN + "자 이상으로 정해 주세요.", "error"); return; }
        if (a.value !== b.value) { say("두 비밀번호가 서로 다릅니다.", "error"); return; }
      } else if (!a.value) { say("비밀번호를 입력해 주세요.", "error"); return; }
      go.disabled = true;
      say(first ? "정하는 중입니다." : "확인하는 중입니다.");
      try {
        var salt = first ? crypto.getRandomValues(new Uint8Array(16)) : fromB64(meta.salt);
        var iter = first ? ITER : meta.iter;
        var d = await derive(a.value, salt, iter);
        var res = first
          ? await api({ action: "authCreate", salt: toB64(salt), iter: iter, token: d.token })
          : await api({ action: "authCheck", token: d.token });
        if (res && res.ok) { await setAuth(d.raw, d.token); done(); return; }
        if (res && res.error === "auth") say("비밀번호가 맞지 않습니다.", "error");
        else if (res && res.error === "exists") say("이미 비밀번호가 정해져 있습니다. 새로고침한 뒤 입력해 주세요.", "error");
        else say("확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.", "error");
      } catch (e) {
        say("확인하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.", "error");
      }
      go.disabled = false;
    });
    return form;
  }

  async function openGate(done, onCancel) {
    message("확인하는 중입니다", "잠시만 기다려 주세요.");
    try {
      var meta = await api({ action: "authMeta" });
      if (!meta || !meta.ok) throw new Error("meta");
      clear();
      root.appendChild(gateForm(meta, done, onCancel));
    } catch (e) {
      message("저장소에 연결하지 못했어요", "인터넷 연결을 확인하고 새로고침해 주세요.");
    }
  }

  function toolbar(label, buttons) {
    var bar = el("div", "vault-bar");
    bar.appendChild(el("span", "chip", label));
    var right = el("div", "vault-actions");
    buttons.forEach(function (b) { right.appendChild(b); });
    bar.appendChild(right);
    return bar;
  }
  function noteLine() {
    var p = el("p", "notice" + (S.noteKind ? " " + S.noteKind : ""), S.note);
    p.setAttribute("role", "status");
    p.hidden = !S.note;
    return p;
  }
  function lockNow() {
    clearAuth(); S.note = ""; S.data = LOCKED ? null : S.data;
    if (LOCKED) start(); else showView();
  }

  function fileChip(file) {
    var label = file.name + (file.size ? " · " + sizeText(file.size) : "");
    if (!LOCKED) {
      var url = safeUrl(file.url);
      var a = el(url ? "a" : "span", "file-chip", label);
      if (url) { a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer"; }
      return a;
    }
    var b = btn(label, "file-chip", async function () {
      b.disabled = true; var old = b.textContent; b.textContent = "파일을 여는 중입니다";
      try {
        var res = await api({ action: "fileGet", id: file.id, token: A.token });
        if (!res || !res.ok) throw new Error("get");
        var bytes = await decryptBytes(file.iv, fromB64(res.data));
        var link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([bytes], { type: file.type || "application/octet-stream" }));
        link.download = file.name;
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(function () { URL.revokeObjectURL(link.href); }, 60000);
        b.textContent = old;
      } catch (e) { b.textContent = "파일을 열지 못했습니다. 다시 눌러 주세요."; }
      b.disabled = false;
    });
    return b;
  }

  function showView() {
    S.draft = null;
    clear();
    var authed = !!A.token;
    if (authed) {
      var pick = document.createElement("input");
      pick.type = "file"; pick.id = nid("upload"); pick.hidden = true;
      pick.addEventListener("change", function () { if (pick.files && pick.files[0]) quickUpload(pick.files[0]); });
      var upBtn = btn("파일 올리기", "btn", function () { pick.click(); });
      var editBtn = btn("글 쓰기·고치기", "btn ghost", function () { S.note = ""; S.draft = clone(S.data); S.newFiles = []; showEdit(); });
      var lockBtn = btn("잠그기", "btn ghost", lockNow);
      upBtn.disabled = editBtn.disabled = lockBtn.disabled = S.busy;
      root.appendChild(toolbar(LOCKED ? "열림" : "관리 중", [upBtn, editBtn, lockBtn]));
      root.appendChild(pick);
    }
    root.appendChild(noteLine());

    if (!countItems(S.data)) {
      var e = el("div", "empty");
      e.appendChild(el("strong", null, "아직 올라온 자료가 없어요"));
      e.appendChild(document.createTextNode(authed ? "파일 올리기나 글 쓰기·고치기를 눌러 채워 보세요." : "준비되는 대로 여기에 올라옵니다."));
      root.appendChild(e);
    } else {
      S.data.folders.forEach(function (f) {
        if (!f.items.length && !authed) return;
        var sec = el("section", "folder");
        if (f.name) {
          var h = el("h2", null, f.name);
          h.appendChild(el("span", "count", String(f.items.length)));
          sec.appendChild(h);
        }
        if (!f.items.length) { sec.appendChild(el("p", "folder-empty", "아직 항목이 없어요.")); root.appendChild(sec); return; }
        var ul = el("ul", "items");
        f.items.forEach(function (it) {
          var li = el("li", "item-row");
          var url = safeUrl(it.url);
          var head = el(url ? "a" : "div", "item-title");
          if (url) { head.href = url; head.target = "_blank"; head.rel = "noopener noreferrer"; }
          head.appendChild(el("strong", null, it.title || url || (it.file && it.file.name) || "제목 없음"));
          li.appendChild(head);
          if (it.body) li.appendChild(el("p", "item-body", it.body));
          if (it.file) li.appendChild(fileChip(it.file));
          ul.appendChild(li);
        });
        sec.appendChild(ul);
        root.appendChild(sec);
      });
    }

    if (!authed && !LOCKED) {
      var foot = el("div", "admin-entry");
      foot.appendChild(btn("관리", "btn ghost small", function () {
        openGate(function () { S.note = ""; showView(); }, showView);
      }));
      root.appendChild(foot);
    }
  }

  function showEdit() {
    clear();
    var saveBtn = btn("저장", "btn", save);
    var cancelBtn = btn("취소", "btn ghost", function () {
      dropFiles(S.newFiles.filter(function (id) { return fileIds(S.data).indexOf(id) < 0; }));
      S.newFiles = []; S.note = ""; showView();
    });
    saveBtn.disabled = S.busy; cancelBtn.disabled = S.busy;
    root.appendChild(toolbar("고치는 중", [saveBtn, cancelBtn]));
    root.appendChild(noteLine());

    S.draft.folders.forEach(function (f, fi) {
      var box = el("div", "card edit-folder");
      var head = el("div", "edit-head");
      var name = input("text", nid("folder"), f.name, "폴더 이름 (비워 두면 제목 없이 보입니다)", "폴더 이름");
      name.className = "plain";
      name.addEventListener("input", function () { f.name = name.value; });
      head.appendChild(name);
      head.appendChild(btn("폴더 지우기", "btn ghost danger", function () { S.draft.folders.splice(fi, 1); showEdit(); }));
      box.appendChild(head);

      f.items.forEach(function (it, ii) {
        var row = el("div", "edit-item");
        var t = input("text", nid("title"), it.title, "제목", "제목");
        var u = input("text", nid("url"), it.url, "링크 (https://...) 없으면 비워 두기", "링크");
        var n = input("textarea", nid("body"), it.body, "글 내용 (없으면 비워 두기)", "글 내용");
        [t, u, n].forEach(function (i) { i.className = "plain"; });
        t.addEventListener("input", function () { it.title = t.value; });
        u.addEventListener("input", function () { it.url = u.value.trim(); });
        n.addEventListener("input", function () { it.body = n.value; });
        row.appendChild(t); row.appendChild(u); row.appendChild(n);

        var tools = el("div", "edit-tools");
        if (it.file) {
          tools.appendChild(el("span", "file-chip static", it.file.name + (it.file.size ? " · " + sizeText(it.file.size) : "")));
          tools.appendChild(btn("파일 떼기", "btn ghost", function () { it.file = null; showEdit(); }));
        } else {
          var pick = document.createElement("input");
          pick.type = "file"; pick.id = nid("file"); pick.hidden = true;
          var pickBtn = btn("파일 첨부", "btn ghost", function () { pick.click(); });
          pickBtn.disabled = S.busy;
          pick.addEventListener("change", function () { if (pick.files && pick.files[0]) attach(it, pick.files[0]); });
          tools.appendChild(pick); tools.appendChild(pickBtn);
        }
        tools.appendChild(btn("항목 지우기", "btn ghost danger", function () { f.items.splice(ii, 1); showEdit(); }));
        row.appendChild(tools);
        box.appendChild(row);
      });
      box.appendChild(btn("글·파일 추가", "btn ghost add", function () {
        f.items.push({ title: "", url: "", body: "", file: null }); showEdit();
      }));
      root.appendChild(box);
    });
    root.appendChild(btn("폴더 추가", "btn ghost add wide", function () {
      S.draft.folders.push({ name: "", items: [] }); showEdit();
    }));
  }

  var UPLOAD_ERRORS = {
    big: "파일이 10MB보다 큽니다. 용량을 줄이거나 드라이브 링크로 올려 주세요.",
    share: "파일을 공개 링크로 만들지 못했습니다. 구글 계정이 링크 공유를 막고 있을 수 있어요.",
    auth: "비밀번호 확인이 풀렸습니다. 잠그기를 누른 뒤 다시 열어 주세요.",
    fail: "파일을 올리지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요."
  };
  // 파일을 저장소에 올리고 항목에 붙일 정보를 돌려줍니다. 실패하면 UPLOAD_ERRORS 의 키를 던집니다.
  async function uploadFile(file) {
    if (file.size > MAX_FILE) throw new Error("big");
    var bytes = new Uint8Array(await file.arrayBuffer());
    var meta = { name: file.name, size: file.size, type: file.type };
    var payload;
    if (LOCKED) { var sealed = await encryptBytes(bytes); meta.iv = sealed.iv; payload = toB64(sealed.bytes); }
    else payload = toB64(bytes);
    var res = await api({ action: "fileUp", space: SPACE, token: A.token, name: file.name, mimeType: file.type, data: payload });
    if (!res || !res.ok) throw new Error(res && (res.error === "share" || res.error === "auth") ? res.error : "fail");
    meta.id = res.id; if (res.url) meta.url = res.url;
    return meta;
  }
  function uploadError(e) { return UPLOAD_ERRORS[e && e.message] || UPLOAD_ERRORS.fail; }

  // 고치기 화면에서 항목에 파일 붙이기. 저장을 눌러야 반영됩니다.
  async function attach(it, file) {
    S.busy = true; S.note = "파일을 올리는 중입니다. 창을 닫지 마세요."; S.noteKind = ""; showEdit();
    try {
      var meta = await uploadFile(file);
      it.file = meta; if (!it.title) it.title = file.name;
      S.newFiles.push(meta.id);
      S.note = "파일을 올렸습니다. 저장을 눌러야 반영됩니다."; S.noteKind = "ok";
    } catch (e) { S.note = uploadError(e); S.noteKind = "error"; }
    S.busy = false; showEdit();
  }

  // 보기 화면의 '파일 올리기': 파일을 고르면 첫 폴더에 바로 올리고 저장까지 합니다.
  async function quickUpload(file) {
    if (S.busy) return;
    S.busy = true; S.note = "파일을 올리는 중입니다. 창을 닫지 마세요."; S.noteKind = ""; showView();
    var meta = null;
    try {
      meta = await uploadFile(file);
      var data = clone(S.data);
      if (!data.folders.length) data.folders.push({ name: FIRST_FOLDER, items: [] });
      data.folders[0].items.unshift({ title: file.name, url: "", body: "", file: meta });
      var res = await storeData(data);
      if (!res || !res.ok) throw new Error(res && res.error === "auth" ? "auth" : "fail");
      S.data = data; S.note = "파일을 올렸습니다. 제목이나 폴더는 고치기에서 바꿀 수 있습니다."; S.noteKind = "ok";
    } catch (e) {
      if (meta) dropFiles([meta.id]);
      S.note = uploadError(e); S.noteKind = "error";
    }
    S.busy = false; showView();
  }

  async function save() {
    if (S.busy) return;
    S.busy = true; S.note = "저장하는 중입니다."; S.noteKind = ""; showEdit();
    try {
      var data = normalize(S.draft);
      var res = await storeData(data);
      S.busy = false;
      if (res && res.ok) {
        var keep = fileIds(data);
        dropFiles(fileIds(S.data).concat(S.newFiles).filter(function (id) { return keep.indexOf(id) < 0; }));
        S.newFiles = []; S.data = data; S.note = "저장했습니다."; S.noteKind = "ok"; showView(); return;
      }
      S.note = res && res.error === "auth"
        ? "비밀번호 확인이 풀렸습니다. 내용을 복사해 둔 뒤 잠그기를 누르고 다시 열어 주세요."
        : "저장하지 못했습니다. 잠시 뒤 다시 저장을 눌러 주세요.";
      S.noteKind = "error";
    } catch (e) {
      S.busy = false;
      S.note = "저장하지 못했습니다. 인터넷 연결을 확인하고 다시 저장을 눌러 주세요."; S.noteKind = "error";
    }
    showEdit();
  }

  async function enter() {
    message("불러오는 중입니다", "잠시만 기다려 주세요.");
    try {
      S.data = await loadData();
      showView();
    } catch (e) {
      if (e && e.message === "auth") { clearAuth(); start(); return; }
      message("내용을 불러오지 못했어요", "인터넷 연결을 확인하고 새로고침해 주세요.");
    }
  }

  async function start() {
    if (!URL_) {
      if (LOCKED) message("아직 준비 중입니다", "저장소 연결이 끝나면 여기에서 비밀번호를 정하고 사용할 수 있습니다.");
      else message("아직 올라온 자료가 없어요", "준비되는 대로 여기에 올라옵니다.");
      return;
    }
    if (!(window.crypto && crypto.subtle)) { message("이 브라우저에서는 열 수 없어요", "최신 크롬, 엣지, 사파리에서 다시 열어 주세요."); return; }
    await loadSession();
    if (LOCKED && !A.token) { openGate(enter, null); return; }
    enter();
  }

  start();
})();
