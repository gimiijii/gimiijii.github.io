/* 카테고리 내용 보기와 고치기.
   - 공개 카테고리: 누구나 읽고, 로그인한 주인만 글을 쓰고 고치고 지웁니다.
   - 잠긴 카테고리: 로그인해야 보이며, 글과 파일을 이 브라우저에서 비밀번호로 암호화한 뒤 저장합니다.
   저장 장소는 모두 이 깃허브 저장소의 data 브랜치입니다.
   비밀번호는 이 페이지 밖으로 나가지 않습니다. */
(function () {
  "use strict";

  var root = document.getElementById("space");
  var HAS = !!root;   // 카테고리 페이지가 아니면(첫 화면, 과제제출) 맨 위 자물쇠 버튼만 씁니다.
  var CFG = window.SITE_CONFIG || {};
  var GH = CFG.github || null;
  var GH_API = (GH && GH.api) || "https://api.github.com";
  var GH_RAW = (GH && GH.raw) || "https://raw.githubusercontent.com";
  var SPACE = HAS ? root.dataset.space : "";
  var LOCKED = HAS && root.dataset.mode === "locked";
  var FIRST_FOLDER = (HAS && root.dataset.firstFolder) || "";
  var ITER = 400000;
  var MIN_LEN = 12;
  var MAX_FILE = 10 * 1024 * 1024;
  var MAX_FILES = 5;   // 글 하나에 붙일 수 있는 파일 수

  var A = { key: null, token: null, gh: null };   // key: 암호화 열쇠, token: Apps Script 확인값, gh: 깃허브 토큰
  var S = { data: null, draft: null, busy: false, note: "", noteKind: "", newFiles: [], sha: null };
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
  function field(labelText, inputEl, hint) {
    var f = el("div", "field");
    var l = el("label", null, labelText);
    l.htmlFor = inputEl.id;
    f.appendChild(l); f.appendChild(inputEl);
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
    var bin = atob(String(str).replace(/\s/g, "")), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function hex(bytes) {
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? "0" : "") + bytes[i].toString(16);
    return s;
  }
  function utf8(text) { return new TextEncoder().encode(text); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function safeUrl(u) { return /^https?:\/\//i.test(u || "") ? u : ""; }
  function sizeText(n) {
    if (!(n > 0)) return "";
    return n >= 1048576 ? (n / 1048576).toFixed(1) + "MB" : Math.max(1, Math.round(n / 1024)) + "KB";
  }
  function store(kind) { try { return kind === "local" ? localStorage : sessionStorage; } catch (e) { return null; } }
  function readStore(kind, key) { try { return JSON.parse(store(kind).getItem(key) || "null"); } catch (e) { return null; } }
  function writeStore(kind, key, value) { try { store(kind).setItem(key, JSON.stringify(value)); } catch (e) {} }
  function dropStore(kind, key) { try { store(kind).removeItem(key); } catch (e) {} }

  /* ---------- crypto ---------- */
  async function derive(password, salt, iter) {
    var base = await crypto.subtle.importKey("raw", utf8(password), "PBKDF2", false, ["deriveBits"]);
    var bits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: salt, iterations: iter }, base, 512));
    return { raw: bits.slice(0, 32), token: hex(bits.slice(32)) };
  }
  function importKey(raw) { return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]); }
  async function encryptBytes(bytes, key) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key || A.key, bytes);
    return { iv: toB64(iv), bytes: new Uint8Array(ct) };
  }
  async function decryptBytes(iv, bytes, key) {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, key || A.key, bytes));
  }
  async function sealJson(obj, key) {
    var s = await encryptBytes(utf8(JSON.stringify(obj)), key);
    return { iv: s.iv, ct: toB64(s.bytes) };
  }
  async function openJson(box, key) {
    return JSON.parse(new TextDecoder().decode(await decryptBytes(box.iv, fromB64(box.ct), key)));
  }

  /* ---------- data shape ---------- */
  function blank() { return { folders: [{ name: FIRST_FOLDER, items: [] }] }; }
  function normalize(d) {
    var folders = Array.isArray(d && d.folders) ? d.folders : [];
    return {
      folders: folders.map(function (f) {
        return {
          name: String((f && f.name) || ""),
          items: (Array.isArray(f && f.items) ? f.items : []).map(function (it) {
            // 예전에 저장한 글은 파일이 하나(file)였습니다. 지금은 여러 개(files)입니다.
            var src = Array.isArray(it && it.files) ? it.files : (it && it.file ? [it.file] : []);
            var files = src.filter(function (x) { return x && x.id; }).slice(0, MAX_FILES).map(function (x) {
              var file = { id: String(x.id), name: String(x.name || "파일"), size: Number(x.size) || 0, type: String(x.type || "") };
              if (x.iv) file.iv = String(x.iv);
              if (x.url) file.url = String(x.url);
              return file;
            });
            return { title: String((it && it.title) || ""), url: String((it && it.url) || ""),
                     body: String((it && (it.body || it.note)) || ""), files: files };
          })
        };
      })
    };
  }
  function isEmptyItem(it) { return !it.title.trim() && !it.url && !it.body.trim() && !it.files.length; }
  // 아무것도 적지 않고 파일도 없는 빈 글은 저장하지 않습니다.
  function withoutEmpty(d) {
    d.folders.forEach(function (f) { f.items = f.items.filter(function (it) { return !isEmptyItem(it); }); });
    return d;
  }
  function fileIds(d) {
    var ids = [];
    d.folders.forEach(function (f) { f.items.forEach(function (it) { (it.files || []).forEach(function (x) { ids.push(x.id); }); }); });
    return ids;
  }
  function countItems(d) { return d.folders.reduce(function (n, f) { return n + f.items.length; }, 0); }

  /* =====================================================================
     저장소: 깃허브 저장소의 data 브랜치
     - data/auth.json           : 비밀번호 확인용 값 (비밀번호 자체는 아닙니다)
     - data/space-이름.json      : 잠긴 카테고리의 암호화된 내용
     - data/files/아이디.bin     : 잠긴 카테고리의 암호화된 파일
     - data/public-이름.json     : 공개 카테고리의 내용 (누구나 읽음)
     - data/pub/아이디/파일이름   : 공개 카테고리의 파일 (누구나 받음)
     쓰기는 깃허브 토큰이 있는 사람(로그인한 주인)만 할 수 있습니다.
     ===================================================================== */
  function encPath(path) { return path.split("/").map(encodeURIComponent).join("/"); }
  function ghUrl(path) { return GH_API + "/repos/" + GH.owner + "/" + GH.repo + (path ? "/contents/" + encPath(path) : ""); }
  function rawUrl(path) { return GH_RAW + "/" + GH.owner + "/" + GH.repo + "/" + encodeURIComponent(GH.branch) + "/" + encPath(path); }
  async function ghFetch(url, opts, token) {
    var o = opts || {};
    var headers = { "Accept": o.raw ? "application/vnd.github.raw+json" : "application/vnd.github+json" };
    var t = token === undefined ? A.gh : token;
    if (t) headers["Authorization"] = "Bearer " + t;
    var init = { method: o.method || "GET", headers: headers, cache: "no-store" };
    if (o.body) { headers["Content-Type"] = "application/json"; init.body = JSON.stringify(o.body); }
    var res = await fetch(url, init);
    if (res.status === 401 || (res.status === 403 && o.method)) throw new Error("token");
    if (res.status === 409 || res.status === 422) throw new Error("conflict");
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("fail");
    return res;
  }
  // 파일 하나의 글자 내용과 버전값(sha)을 가져옵니다. 없으면 null.
  async function ghReadText(path) {
    var res = await ghFetch(ghUrl(path) + "?ref=" + encodeURIComponent(GH.branch));
    if (!res) return null;
    var j = await res.json();
    if (j.content) return { sha: j.sha, text: new TextDecoder().decode(fromB64(j.content)) };
    var raw = await ghFetch(ghUrl(path) + "?ref=" + encodeURIComponent(GH.branch), { raw: true });
    return { sha: j.sha, text: raw ? await raw.text() : "" };
  }
  async function ghWrite(path, b64, sha, token) {
    var body = { message: "Update site data", content: b64, branch: GH.branch };
    if (sha) body.sha = sha;
    var res = await ghFetch(ghUrl(path), { method: "PUT", body: body }, token);
    if (!res) throw new Error("token");   // 쓰기에서 404는 권한이 없다는 뜻입니다.
    var j = await res.json();
    return j.content && j.content.sha;
  }
  async function ghDelete(path) {
    var res = await ghFetch(ghUrl(path) + "?ref=" + encodeURIComponent(GH.branch));
    if (!res) return;
    var j = await res.json();
    await ghFetch(ghUrl(path), { method: "DELETE", body: { message: "Remove site file", sha: j.sha, branch: GH.branch } });
  }
  async function ghCheckToken(token) {
    var res = await ghFetch(ghUrl(""), {}, token);
    if (!res) throw new Error("token");
  }
  async function rememberGh(raw, token, key) {
    writeStore("session", "ezsci-gh", { k: toB64(raw), g: token || "" });
    if (token) writeStore("local", "ezsci-gh-token", await sealJson({ g: token }, key));
  }
  // 비밀번호가 맞으면 실제 열쇠를 돌려주고, 틀리면 null.
  async function unwrapMaster(auth, password) {
    try {
      var d = await derive(password, fromB64(auth.salt), auth.iter);
      var kek = await importKey(d.raw);
      if (auth.wrap) return fromB64((await openJson(auth.wrap, kek)).k);
      // 처음 방식으로 정한 비밀번호: 비밀번호에서 나온 값이 곧 열쇠입니다.
      // 비밀번호를 한 번 바꾸면 새 방식(wrap)으로 옮겨집니다.
      await openJson(auth.check, kek);
      return d.raw;
    } catch (e) { return null; }
  }
  // 깃허브 토큰을 열쇠로 암호화해 auth.json 에 함께 둡니다.
  // 그러면 어느 기기에서든 비밀번호만으로 로그인해서 글을 쓸 수 있습니다.
  async function shareToken(token) {
    var found = await ghReadText("data/auth.json");
    if (!found) return;
    var auth = JSON.parse(found.text);
    auth.token = await sealJson({ g: token });
    await ghWrite("data/auth.json", toB64(utf8(JSON.stringify(auth))), found.sha, token);
    writeStore("session", "ezsci-shared", 1);
  }
  // 이미 로그인된 기기에서, 아직 토큰이 함께 저장되지 않았다면 한 번 저장해 둡니다.
  async function ensureShared() {
    if (!A.key || !A.gh || readStore("session", "ezsci-shared")) return;
    try {
      var found = await ghReadText("data/auth.json");
      if (found && !JSON.parse(found.text).token) await shareToken(A.gh);
      else writeStore("session", "ezsci-shared", 1);
    } catch (e) {}
  }
  function tokenHelp() {
    return "깃허브에서 만든 토큰(github_pat_...)을 붙여 넣습니다. 비밀번호로 암호화해서 보관하므로, 다른 기기에서는 비밀번호만 넣으면 됩니다.";
  }

  var GHS = {
    ready: function () { return !!(GH && GH.owner && GH.repo && GH.branch); },
    canEdit: function () { return !!A.gh; },
    opened: function () { return !!A.key; },
    restore: async function () {
      var s = readStore("session", "ezsci-gh");
      if (s && s.k) { try { A.key = await importKey(fromB64(s.k)); A.gh = s.g || null; } catch (e) { A.key = null; A.gh = null; } }
    },
    lock: function () { A.key = null; A.gh = null; dropStore("session", "ezsci-gh"); },
    forgetToken: function () {
      A.gh = null; dropStore("local", "ezsci-gh-token"); dropStore("session", "ezsci-shared");
      var s = readStore("session", "ezsci-gh"); if (s) { s.g = ""; writeStore("session", "ezsci-gh", s); }
    },
    load: async function () {
      var f = await ghReadText("data/space-" + SPACE + ".json");
      S.sha = f ? f.sha : null;
      if (!f) return blank();
      try { return normalize(await openJson(JSON.parse(f.text))); } catch (e) { throw new Error("auth"); }
    },
    save: async function (data) {
      var box = await sealJson(data);
      S.sha = await ghWrite("data/space-" + SPACE + ".json", toB64(utf8(JSON.stringify(box))), S.sha);
    },
    upload: async function (file, bytes) {
      var sealed = await encryptBytes(bytes);
      var id = hex(crypto.getRandomValues(new Uint8Array(16)));
      await ghWrite("data/files/" + id + ".bin", toB64(sealed.bytes), null);
      return { id: id, iv: sealed.iv, name: file.name, size: file.size, type: file.type };
    },
    download: async function (file) {
      var res = await ghFetch(ghUrl("data/files/" + file.id + ".bin") + "?ref=" + encodeURIComponent(GH.branch), { raw: true });
      if (!res) throw new Error("fail");
      return decryptBytes(file.iv, new Uint8Array(await res.arrayBuffer()));
    },
    drop: function (ids) { ids.forEach(function (id) { ghDelete("data/files/" + id + ".bin").catch(function () {}); }); },

    gate: async function (done, onCancel, box) {
      var found = await ghReadText("data/auth.json");
      var auth = found ? JSON.parse(found.text) : null;
      var first = !auth;
      var hasLocal = !!readStore("local", "ezsci-gh-token");
      var f = gateShell(first ? "비밀번호 정하기" : (box ? "로그인" : "잠긴 공간입니다"),
        first ? "처음 로그인하는 것입니다. 깃허브 토큰을 넣고, 앞으로 쓸 비밀번호를 정해 주세요. 이 비밀번호 하나로 잠긴 카테고리를 열고 모든 카테고리에 글을 씁니다."
              : (box ? "비밀번호를 입력하면 잠긴 카테고리가 열리고, 모든 카테고리에 글을 쓸 수 있습니다." : "비밀번호를 입력하면 열립니다."), box);
      var tok = input("password", nid("tok"), "", "github_pat_...");
      var a = input("password", nid("pw")), b = input("password", nid("pw"));
      if (first) f.body.appendChild(field("깃허브 토큰", tok, tokenHelp()));
      f.body.appendChild(field(first ? "새 비밀번호" : "비밀번호", a, first ? MIN_LEN + "자 이상. 잊어버리면 내용을 되찾을 수 없습니다." : ""));
      if (first) f.body.appendChild(field("한 번 더 입력", b));
      var needToken = !first && !auth.token && !hasLocal;
      if (needToken) f.body.appendChild(field("깃허브 토큰 (선택)", tok, "글을 쓰거나 고치려면 넣어 주세요. 한 번 넣으면 다른 기기에서는 비밀번호만으로 됩니다."));

      f.finish(first ? "이 비밀번호로 정하기" : (box ? "로그인" : "열기"), onCancel || null, async function (say) {
        var token = tok.value.trim();
        if (first) {
          if (!token) return say("깃허브 토큰을 넣어 주세요.", "error");
          if (a.value.length < MIN_LEN) return say("비밀번호를 " + MIN_LEN + "자 이상으로 정해 주세요.", "error");
          if (a.value !== b.value) return say("두 비밀번호가 서로 다릅니다.", "error");
          say("정하는 중입니다.");
          var salt = crypto.getRandomValues(new Uint8Array(16));
          var d = await derive(a.value, salt, ITER);
          // 내용을 잠그는 실제 열쇠는 따로 만들고, 비밀번호로는 그 열쇠만 감쌉니다.
          // 그래서 비밀번호를 바꿔도 저장된 글과 파일은 다시 암호화할 필요가 없습니다.
          var master = crypto.getRandomValues(new Uint8Array(32));
          var key = await importKey(master);
          var record = { salt: toB64(salt), iter: ITER, wrap: await sealJson({ k: toB64(master) }, await importKey(d.raw)),
                         token: await sealJson({ g: token }, key) };
          try { await ghWrite("data/auth.json", toB64(utf8(JSON.stringify(record))), null, token); }
          catch (e) {
            return say(e.message === "token" ? "토큰이 맞지 않거나 이 저장소에 쓸 권한이 없습니다. 토큰을 다시 확인해 주세요."
              : e.message === "conflict" ? "이미 비밀번호가 정해져 있습니다. 새로고침해 주세요." : "저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.", "error");
          }
          A.key = key; A.gh = token; await rememberGh(master, token, key);
          S.note = "비밀번호를 정했습니다."; S.noteKind = "ok";
          done(); return true;
        }
        if (!a.value) return say("비밀번호를 입력해 주세요.", "error");
        say("여는 중입니다.");
        var opened = await unwrapMaster(auth, a.value);
        if (!opened) return say("비밀번호가 맞지 않습니다.", "error");
        var k = await importKey(opened);
        var useToken = "";
        if (auth.token) { try { useToken = (await openJson(auth.token, k)).g || ""; } catch (e) { useToken = ""; } }
        if (!useToken && hasLocal) { try { useToken = (await openJson(readStore("local", "ezsci-gh-token"), k)).g || ""; } catch (e) { useToken = ""; } }
        if (!useToken && needToken && token) {
          try { await ghCheckToken(token); useToken = token; }
          catch (e) { return say("토큰이 맞지 않습니다. 다시 확인하거나 비워 두고 열어 주세요.", "error"); }
        }
        await rememberGh(opened, useToken, k);
        A.key = k; A.gh = useToken || null;
        if (useToken && !auth.token) shareToken(useToken).catch(function () {});
        done(); return true;
      });
    },

    // 비밀번호 바꾸기: 실제 열쇠를 새 비밀번호로 다시 감싸기만 합니다.
    passwordForm: function (done, onCancel) {
      var f = gateShell("비밀번호 바꾸기", "지금 비밀번호를 확인한 뒤 새 비밀번호로 바꿉니다. 저장된 글과 파일은 그대로 남습니다.");
      var cur = input("password", nid("pw")), a = input("password", nid("pw")), b = input("password", nid("pw"));
      f.body.appendChild(field("지금 비밀번호", cur));
      f.body.appendChild(field("새 비밀번호", a, MIN_LEN + "자 이상. 잊어버리면 내용을 되찾을 수 없습니다."));
      f.body.appendChild(field("새 비밀번호 한 번 더", b));
      f.finish("바꾸기", onCancel, async function (say) {
        if (!cur.value) return say("지금 비밀번호를 입력해 주세요.", "error");
        if (a.value.length < MIN_LEN) return say("새 비밀번호를 " + MIN_LEN + "자 이상으로 정해 주세요.", "error");
        if (a.value !== b.value) return say("새 비밀번호 두 개가 서로 다릅니다.", "error");
        say("바꾸는 중입니다.");
        var found = await ghReadText("data/auth.json");
        if (!found) return say("비밀번호 정보를 찾지 못했습니다. 새로고침해 주세요.", "error");
        var oldAuth = JSON.parse(found.text);
        var master = await unwrapMaster(oldAuth, cur.value);
        if (!master) return say("지금 비밀번호가 맞지 않습니다.", "error");
        var salt = crypto.getRandomValues(new Uint8Array(16));
        var d = await derive(a.value, salt, ITER);
        var record = { salt: toB64(salt), iter: ITER, wrap: await sealJson({ k: toB64(master) }, await importKey(d.raw)) };
        if (oldAuth.token) record.token = oldAuth.token;
        else if (A.gh) record.token = await sealJson({ g: A.gh });
        try { await ghWrite("data/auth.json", toB64(utf8(JSON.stringify(record))), found.sha); }
        catch (e) { return say(explain(e), "error"); }
        done(); return true;
      });
    },

    // 열려 있는 상태에서 이 기기에 토큰을 등록합니다.
    tokenForm: function (done, onCancel) {
      var f = gateShell("깃허브 토큰 넣기", "글을 쓰거나 파일을 올리려면 깃허브 토큰이 필요합니다. 토큰이 만료되었다면 새로 만든 토큰을 넣어 주세요.");
      var tok = input("password", nid("tok"), "", "github_pat_...");
      f.body.appendChild(field("깃허브 토큰", tok, tokenHelp()));
      f.finish("등록", onCancel, async function (say) {
        var token = tok.value.trim();
        if (!token) return say("깃허브 토큰을 넣어 주세요.", "error");
        say("확인하는 중입니다.");
        try { await ghCheckToken(token); } catch (e) { return say("토큰이 맞지 않습니다. 다시 확인해 주세요.", "error"); }
        A.gh = token;
        writeStore("local", "ezsci-gh-token", await sealJson({ g: token }));
        var s = readStore("session", "ezsci-gh"); if (s) { s.g = token; writeStore("session", "ezsci-gh", s); }
        shareToken(token).catch(function () {});
        done(); return true;
      });
    }
  };

  /* 공개 카테고리: 내용은 암호화하지 않고 저장합니다. 읽는 사람은 깃허브의 파일 배포망에서 받고,
     로그인한 주인은 방금 저장한 내용이 바로 보이도록 API로 읽습니다. */
  var PUB = {
    ready: GHS.ready,
    canEdit: function () { return !!A.gh; },
    opened: function () { return true; },
    restore: GHS.restore,
    lock: GHS.lock,
    load: async function () {
      var path = "data/public-" + SPACE + ".json";
      if (A.gh) {
        var f = await ghReadText(path);
        S.sha = f ? f.sha : null;
        return f ? normalize(JSON.parse(f.text)) : blank();
      }
      // 분 단위로 주소를 바꿔 오래된 사본이 남지 않게 합니다.
      try {
        var res = await fetch(rawUrl(path) + "?t=" + Math.floor(Date.now() / 60000), { cache: "no-store" });
        if (res.status === 404) return blank();
        if (!res.ok) throw new Error("fail");
        return normalize(await res.json());
      } catch (e) {
        // 그 주소가 막힌 곳(일부 기관 네트워크)에서는 깃허브 API로 읽습니다.
        var viaApi = await ghReadText(path);
        return viaApi ? normalize(JSON.parse(viaApi.text)) : blank();
      }
    },
    save: async function (data) {
      S.sha = await ghWrite("data/public-" + SPACE + ".json", toB64(utf8(JSON.stringify(data))), S.sha);
    },
    upload: async function (file, bytes) {
      var name = String(file.name || "file").replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, "_").slice(0, 100) || "file";
      var id = hex(crypto.getRandomValues(new Uint8Array(8))) + "/" + name;
      await ghWrite("data/pub/" + id, toB64(bytes), null);
      return { id: id, url: rawUrl("data/pub/" + id), name: file.name, size: file.size, type: file.type };
    },
    drop: function (ids) { ids.forEach(function (id) { ghDelete("data/pub/" + id).catch(function () {}); }); },
    gate: function (done, onCancel, box) { return GHS.gate(done, onCancel, box); }
  };

  var B = LOCKED ? GHS : PUB;

  /* 잠긴 카테고리에 붙는 다른 기능(예: 학급 안내의 출결 체크)이 같은 비밀번호 열쇠로
     자기 파일을 암호화해 읽고 쓸 수 있게 하는 작은 창구입니다. */
  window.EZSPACE = {
    opened: function () { return GHS.opened(); },
    canEdit: function () { return !!A.gh; },
    readSealed: async function (path) {
      var f = await ghReadText(path);
      if (!f) return null;
      return { sha: f.sha, data: await openJson(JSON.parse(f.text)) };
    },
    writeSealed: async function (path, obj, sha) {
      var box = await sealJson(obj);
      return ghWrite(path, toB64(utf8(JSON.stringify(box))), sha || null);
    },
    removeSealed: function (path) { return ghDelete(path); },
    // 잠그지 않고 그대로 두는 작은 파일 (알림 설정)
    readPlain: async function (path) {
      var f = await ghReadText(path);
      return f ? { sha: f.sha, data: JSON.parse(f.text) } : null;
    },
    writePlain: async function (path, obj) {
      for (var n = 0; ; n++) {
        var f = await ghReadText(path);
        try { return await ghWrite(path, toB64(utf8(JSON.stringify(obj))), f && f.sha); }
        catch (e) { if (e.message !== "conflict" || n > 2) throw e; }
      }
    },
    remove: function (path) { return ghDelete(path); },
    // 폴더 안의 파일 이름들
    list: async function (dir) {
      var res = await ghFetch(ghUrl(dir) + "?ref=" + encodeURIComponent(GH.branch));
      return res ? (await res.json()).map(function (f) { return f.name; }) : [];
    },
    // 읽기만 할 수 있고 밖으로 꺼낼 수 없는 열쇠
    readerKey: function () {
      var s = readStore("session", "ezsci-gh");
      return crypto.subtle.importKey("raw", fromB64(s.k), "AES-GCM", false, ["decrypt"]);
    }
  };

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
  // 비밀번호·토큰 입력 카드의 공통 틀. finish() 에 넘긴 함수가 true 를 돌려주면 끝난 것입니다.
  function gateShell(title, sub, box) {
    var host = box || root;
    host.textContent = "";
    var form = el("form", "card lock-card");
    form.noValidate = true;
    form.appendChild(lockIcon());
    form.appendChild(el("h2", null, title));
    form.appendChild(el("p", "sub", sub));
    var body = el("div", "lock-fields");
    form.appendChild(body);
    host.appendChild(form);
    return {
      body: body,
      finish: function (label, onCancel, run) {
        var row = el("div", "vault-actions");
        var go = el("button", "btn", label); go.type = "submit";
        row.appendChild(go);
        if (onCancel) row.appendChild(btn("닫기", "btn ghost", onCancel));
        form.appendChild(row);
        var out = el("p", "notice"); out.hidden = true; out.setAttribute("role", "status");
        form.appendChild(out);
        function say(text, kind) { out.hidden = false; out.className = "notice" + (kind ? " " + kind : ""); out.textContent = text; }
        form.addEventListener("submit", async function (ev) {
          ev.preventDefault();
          go.disabled = true;
          var ok = false;
          try { ok = await run(say); }
          catch (e) { say("확인하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.", "error"); }
          if (ok !== true) go.disabled = false;
        });
      }
    };
  }
  async function openGate(done, onCancel) {
    message("확인하는 중입니다", "잠시만 기다려 주세요.");
    try { await B.gate(done, onCancel); }
    catch (e) { message("저장소에 연결하지 못했어요", "인터넷 연결을 확인하고 새로고침해 주세요."); }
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
  var ERRORS = {
    big: "파일이 10MB보다 큽니다. 용량을 줄이거나 드라이브 링크로 올려 주세요.",
    share: "파일을 공개 링크로 만들지 못했습니다. 구글 계정이 링크 공유를 막고 있을 수 있어요.",
    auth: "비밀번호 확인이 풀렸습니다. 잠그기를 누른 뒤 다시 열어 주세요.",
    token: "깃허브 토큰이 만료되었거나 맞지 않습니다. '토큰 넣기'로 새 토큰을 등록해 주세요.",
    conflict: "다른 기기에서 먼저 내용이 바뀌었습니다. 쓰던 글을 복사해 두고 새로고침한 뒤 다시 저장해 주세요.",
    fail: "저장하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요."
  };
  function explain(e) {
    var code = e && e.message;
    if (code === "token" && LOCKED) GHS.forgetToken();
    return ERRORS[code] || ERRORS.fail;
  }

  // 파일 내용을 가져옵니다. 잠긴 카테고리는 암호를 풀고, 공개 카테고리는 저장소에서 받아 옵니다.
  async function fileBytes(file) {
    if (LOCKED) return GHS.download(file);
    // 먼저 파일 배포망에서 받고, 그 주소가 막혀 있거나 실패하면 깃허브 API로 한 번 더 받아 봅니다.
    var url = safeUrl(file.url);
    try {
      if (!url) throw new Error("fail");
      var res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error("fail");
      return new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      var alt = await ghFetch(ghUrl("data/pub/" + file.id) + "?ref=" + encodeURIComponent(GH.branch), { raw: true });
      if (!alt) throw new Error("fail");
      return new Uint8Array(await alt.arrayBuffer());
    }
  }
  // 받아 온 내용을 이 기기에 파일로 저장합니다.
  function saveBlob(bytes, name, type) {
    var link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([bytes], { type: type || "application/octet-stream" }));
    link.download = name;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(function () { URL.revokeObjectURL(link.href); }, 60000);
  }
  // 파일 이름이 적힌 단추. 어느 카테고리에서든 누르면 바로 내려받습니다.
  // text 를 주면 그 글자로, 없으면 "이름 · 크기"로 보입니다.
  function fileChip(file, text) {
    return downloadButton(file, text || (file.name + (file.size ? " · " + sizeText(file.size) : "")), "file-chip");
  }
  // 파일 하나를 내려받는 단추.
  function downloadButton(file, text, cls) {
    var label = text || "다운로드";
    var b = btn(label, cls || "file-chip dl", async function () {
      b.disabled = true; b.textContent = "받는 중…";
      try { saveBlob(await fileBytes(file), file.name, file.type); b.textContent = label; }
      catch (e) { b.textContent = "받지 못했습니다. 다시 누르기"; }
      b.disabled = false;
    });
    b.setAttribute("aria-label", file.name + " " + label);
    return b;
  }

  /* 여러 파일을 ZIP 하나로 묶기 (압축 없이 담기만 합니다). 한글 파일 이름도 그대로 들어갑니다. */
  var CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; }
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function zipFiles(entries) {   // entries: [{ name, bytes }]
    var now = new Date();
    var time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    var date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    var parts = [], central = [], offset = 0;
    entries.forEach(function (e) {
      var name = utf8(e.name), crc = crc32(e.bytes), size = e.bytes.length;
      var head = new DataView(new ArrayBuffer(30));
      head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(6, 0x0800, true);   // 0x0800: 이름이 UTF-8
      head.setUint16(8, 0, true); head.setUint16(10, time, true); head.setUint16(12, date, true);
      head.setUint32(14, crc, true); head.setUint32(18, size, true); head.setUint32(22, size, true);
      head.setUint16(26, name.length, true); head.setUint16(28, 0, true);
      parts.push(new Uint8Array(head.buffer), name, e.bytes);
      var cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true); cen.setUint16(12, time, true); cen.setUint16(14, date, true);
      cen.setUint32(16, crc, true); cen.setUint32(20, size, true); cen.setUint32(24, size, true);
      cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
      central.push(new Uint8Array(cen.buffer), name);
      offset += 30 + name.length + size;
    });
    var centralSize = central.reduce(function (n, p) { return n + p.length; }, 0);
    var end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, centralSize, true); end.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [new Uint8Array(end.buffer)]), { type: "application/zip" });
  }
  // 파일 여러 개를 한 번에 내려받는 단추: 하나씩 받아 와서 ZIP 하나로 묶어 저장합니다.
  function downloadAllButton(files, zipName, text) {
    var label = text + " (" + files.length + "개)";
    var b = btn(label, "btn ghost small dl-all", async function () {
      b.disabled = true;
      try {
        var entries = [], used = {};
        for (var i = 0; i < files.length; i++) {
          b.textContent = "받는 중 " + (i + 1) + "/" + files.length;
          var name = files[i].name || "파일";
          // 같은 이름이 또 있으면 (2), (3)을 붙여 구분합니다.
          if (used[name]) {
            var dot = name.lastIndexOf("."), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : "";
            name = stem + " (" + (used[files[i].name] + 1) + ")" + ext;
          }
          used[files[i].name || "파일"] = (used[files[i].name || "파일"] || 0) + 1;
          entries.push({ name: name, bytes: await fileBytes(files[i]) });
        }
        var safe = String(zipName || "첨부파일").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 80) || "첨부파일";
        saveBlob(zipFiles(entries), safe + ".zip", "application/zip");
        b.textContent = label;
      } catch (e) { b.textContent = "받지 못했습니다. 다시 누르기"; }
      b.disabled = false;
    });
    return b;
  }
  function gripButton(label) {
    var grip = btn("", "grip", null);
    grip.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="5" cy="3.5" r="1.4"/><circle cx="11" cy="3.5" r="1.4"/><circle cx="5" cy="8" r="1.4"/><circle cx="11" cy="8" r="1.4"/><circle cx="5" cy="12.5" r="1.4"/><circle cx="11" cy="12.5" r="1.4"/></svg>';
    grip.setAttribute("aria-label", label + " (방향키로도 옮길 수 있습니다)");
    grip.title = "끌어서 순서 바꾸기";
    grip.disabled = S.busy;
    return grip;
  }
  // 주소 끝이 #folder-번호 이면 그 폴더를 자세히 보는 화면입니다.
  function detailIndex() {
    var m = /^#folder-(\d+)$/.exec(location.hash || "");
    if (!m || !S.data) return null;
    var i = Number(m[1]);
    return i < S.data.folders.length ? i : null;
  }
  function fileKind(file) {
    var m = /\.([A-Za-z0-9]{1,6})$/.exec(file.name || "");
    return m ? m[1].toUpperCase() : "파일";
  }

  function viewToolbar(canEdit, folderIndex) {
    if (canEdit) {
      var pick = document.createElement("input");
      pick.type = "file"; pick.id = nid("upload"); pick.hidden = true;
      pick.multiple = true;
      pick.addEventListener("change", function () { if (pick.files && pick.files.length) quickUpload(Array.prototype.slice.call(pick.files), folderIndex || 0); });
      var writeBtn = btn("글쓰기", "btn", function () { startNew(folderIndex || 0); });
      var upBtn = btn("파일 올리기", "btn ghost", function () { pick.click(); });
      var bar;
      if (folderIndex === null) bar = [btn("폴더 추가", "btn", function () { startFolder(0, true); })];
      else {
        bar = [writeBtn, upBtn];
        bar.push(btn("폴더 수정", "btn ghost", function () { startFolder(folderIndex, false); }));
        var delBtn = btn("폴더 삭제", "btn ghost danger", function () {
          var ask = el("div", "confirm-bar");
          askDelete(folderIndex, ask, function () { ask.remove(); });
          root.insertBefore(ask, delBtn.closest(".vault-bar").nextSibling);
          delBtn.disabled = true;
        });
        bar.push(delBtn);
      }
      bar.forEach(function (b) { b.disabled = S.busy; });
      root.appendChild(toolbar(LOCKED ? "열림" : "로그인됨", bar));
      root.appendChild(pick);
    } else if (GHS.opened()) {
      root.appendChild(toolbar("읽기 전용", [
        btn("토큰 넣기", "btn", function () { GHS.tokenForm(function () { S.note = "이제 글을 쓰고 고칠 수 있습니다."; S.noteKind = "ok"; enter(); }, showView); })
      ]));
    }
    root.appendChild(noteLine());
  }

  // 카드 안의 글 미리보기: 세 줄을 넘으면 '⋯ 더 보기'가 생기고, 누르면 그 글이 전부 보입니다. 글을 눌러도 됩니다.
  function addPreview(li, sec, text) {
    var p = el("p", "item-body clamp", text);
    var more = btn("⋯ 더 보기", "more-dots", function () { li.setFull(!li.classList.contains("full")); });
    more.hidden = true;
    more.setAttribute("aria-expanded", "false");
    li.setFull = function (full) {
      li.classList.toggle("full", full);
      more.textContent = full ? "접기" : "⋯ 더 보기";
      more.setAttribute("aria-expanded", String(full));
      sec.classList.toggle("some-full", !!sec.querySelector(".item-row.full"));
    };
    li.checkMore = function () {
      if (li.classList.contains("full") || !p.clientHeight) return;
      var cut = p.scrollHeight > p.clientHeight + 2;
      more.hidden = !cut;
      p.classList.toggle("cut", cut);
    };
    p.addEventListener("click", function () {
      if (!more.hidden && more.offsetParent && !li.classList.contains("full")) li.setFull(true);
    });
    // 화면 폭이나 글꼴이 바뀌어 줄 수가 달라지면 다시 확인합니다.
    if (window.ResizeObserver) new ResizeObserver(function () { li.checkMore(); }).observe(p);
    li.appendChild(p);
    li.appendChild(more);
  }

  function showView() {
    S.draft = null;
    var canEdit = B.canEdit();
    var opened = LOCKED ? B.opened() : canEdit;
    var detail = detailIndex();
    if (detail !== null) { showDetail(detail, canEdit); return; }
    clear();
    viewToolbar(canEdit, null);
    if (canEdit && S.inbox && S.inbox.length) inboxBar();

    if (!countItems(S.data)) {
      var e = el("div", "empty");
      e.appendChild(el("strong", null, "아직 올라온 자료가 없어요"));
      e.appendChild(document.createTextNode(canEdit ? "폴더 추가를 눌러 채워 보세요." : "준비되는 대로 여기에 올라옵니다."));
      root.appendChild(e);
    } else {
      var grid = el("div", "folders");
      root.appendChild(grid);
      S.data.folders.forEach(function (f, fi) {
        if (!f.items.length && !opened) return;
        var sec = el("section", "folder");
        sec.dataset.index = String(fi);
        var fhead = el("div", "folder-head");
        var h = el("h2");
        // 폴더 이름을 누르면 그 폴더만 크게, 첨부파일까지 자세히 보는 화면으로 갑니다.
        var nameLink = el("a", "folder-name", f.name || (canEdit ? "이름 없는 폴더" : "자료"));
        nameLink.href = "#folder-" + fi;
        h.appendChild(nameLink);
        h.appendChild(el("span", "count", String(f.items.length)));
        fhead.appendChild(h);
        if (canEdit) {
          var acts = el("div", "folder-acts");
          // 폴더 순서 바꾸기: 손잡이를 잡고 원하는 자리로 끌어다 놓습니다. (키보드는 방향키)
          if (S.data.folders.length > 1) {
            var grip = gripButton("끌어서 폴더 순서 바꾸기");
            makeDraggable(grip, sec, grid, fi, { selector: ".folder", onDrop: saveOrder, onKey: moveFolder });
            fhead.insertBefore(grip, fhead.firstChild);   // 손잡이는 카드 왼쪽 맨 위
          }
          var fedit = btn("수정", "btn ghost small", function () { startFolder(fi, false); });
          fedit.disabled = S.busy;
          acts.appendChild(fedit);
          // 폴더 삭제: 한 번 더 물어본 뒤에 지웁니다.
          var fdel = btn("삭제", "btn ghost small danger", function () { confirmDelete(fi, sec, fhead); });
          fdel.disabled = S.busy;
          acts.appendChild(fdel);
          fhead.appendChild(acts);
        }
        sec.appendChild(fhead);

        var body = el("div", "folder-body");
        sec.appendChild(body);
        if (!f.items.length) { body.appendChild(el("p", "folder-empty", "아직 항목이 없어요.")); grid.appendChild(sec); return; }
        var ul = el("ul", "items");
        f.items.forEach(function (it, ii) {
          var li = el("li", "item-row");
          li.dataset.index = String(ii);
          var url = safeUrl(it.url);
          // 글 순서 바꾸기: 글 왼쪽의 손잡이를 잡고 위아래로 끌어다 놓습니다. 놓으면 바로 저장됩니다.
          if (canEdit && f.items.length > 1) {
            li.classList.add("sortable");
            var rgrip = gripButton("끌어서 글 순서 바꾸기");
            rgrip.classList.add("mini");
            makeDraggable(rgrip, li, ul, ii, {
              selector: ".item-row",
              onDrop: function (order) { savePostOrder(fi, order); },
              onKey: function (index, step) { movePost(fi, index, step); }
            });
            li.appendChild(rgrip);
          }
          // 접힌 카드에서 글 하나만 펼치는 단추 (제목 앞의 작은 화살표). 제목을 눌러도 펼쳐집니다.
          var tog = btn("", "row-toggle only-compact", function () {
            var open = li.classList.toggle("open");
            tog.setAttribute("aria-expanded", String(open));
            tog.setAttribute("aria-label", open ? "이 글 접기" : "이 글 펼치기");
            sec.classList.toggle("some-open", !!sec.querySelector(".item-row.open"));
          });
          tog.innerHTML = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2l4 4-4 4"/></svg>';
          tog.setAttribute("aria-expanded", "false"); tog.setAttribute("aria-label", "이 글 펼치기");
          if (!it.body && !it.files.length) tog.classList.add("nothing");   // 펼칠 내용이 없는 글
          li.appendChild(tog);
          // 제목도 링크도 없으면 제목 줄을 만들지 않습니다. 파일만 올린 글은 파일만 보입니다.
          if (it.title || url) {
            var head = el(url ? "a" : "div", "item-title");
            if (url) { head.href = url; head.target = "_blank"; head.rel = "noopener noreferrer"; }
            else head.addEventListener("click", function () { if (sec.classList.contains("compact") && !sec.classList.contains("expanded")) tog.click(); });
            head.appendChild(el("strong", null, it.title || url));
            li.appendChild(head);
          }
          else {
            // 제목 없는 글: 접힌 카드에서 제목 자리에 보여 줄 이름 (첫 파일 이름이나 글 첫 줄)
            var alt = el("div", "item-title only-compact");
            alt.addEventListener("click", function () { tog.click(); });
            alt.appendChild(el("strong", null, (it.files[0] && it.files[0].name) || it.body.split("\n")[0] || "글"));
            li.appendChild(alt);
          }
          if (it.files.length) li.appendChild(el("span", "item-attach only-compact", "첨부 " + it.files.length));
          if (it.body) addPreview(li, sec, it.body);
          if (it.files.length) {
            var chips = el("div", "file-list");
            it.files.forEach(function (x) { chips.appendChild(fileChip(x)); });
            li.appendChild(chips);
          }
          ul.appendChild(li);
        });
        body.appendChild(ul);
        grid.appendChild(sec);
        Array.prototype.forEach.call(sec.querySelectorAll(".item-row"), function (r) { if (r.checkMore) r.checkMore(); });

        // 모든 폴더 카드는 같은 크기입니다. 내용이 넘치면 글 제목만 한 줄씩 추려서 보여 주고,
        // '펼치기'를 누르면 글 내용과 첨부파일까지 다 보입니다.
        if (body.scrollHeight > body.clientHeight + 4) {
          sec.classList.add("has-more", "compact");
          var expand = btn("펼치기", "expand", function () {
            var open = sec.classList.toggle("expanded");
            // 전체를 펼치거나 접으면, 글 하나씩 펼쳐 둔 것은 처음 상태로 돌립니다.
            sec.classList.remove("some-open", "some-full");
            Array.prototype.forEach.call(sec.querySelectorAll(".item-row.full"), function (r) { r.setFull(false); });
            Array.prototype.forEach.call(sec.querySelectorAll(".item-row.open"), function (r) { r.classList.remove("open"); });
            Array.prototype.forEach.call(sec.querySelectorAll(".row-toggle"), function (t) { t.setAttribute("aria-expanded", "false"); });
            expand.textContent = open ? "접기" : "펼치기";
            expand.setAttribute("aria-expanded", String(open));
          });
          expand.setAttribute("aria-expanded", "false");
          sec.appendChild(expand);
        }
      });
    }

    if (LOCKED && canEdit) {
      var pwFoot = el("div", "admin-entry");
      pwFoot.appendChild(btn("비밀번호 바꾸기", "btn ghost small", function () {
        GHS.passwordForm(function () { S.note = "비밀번호를 바꿨습니다. 다음부터 새 비밀번호로 여세요."; S.noteKind = "ok"; showView(); },
                         function () { S.note = ""; showView(); });
      }));
      root.appendChild(pwFoot);
    }
  }

  // 폴더 하나를 자세히 보는 화면: 글 전체와 첨부파일을 한 줄씩, 이름·종류·크기와 함께 보여 줍니다.
  function showDetail(fi, canEdit) {
    var f = S.data.folders[fi];
    clear();
    var back = el("a", "back-link", "← 전체 폴더");
    back.href = "#";
    root.appendChild(back);
    var title = el("div", "detail-head");
    var h = el("h2", null, f.name || (canEdit ? "이름 없는 폴더" : "자료"));
    var fileCount = f.items.reduce(function (n, it) { return n + it.files.length; }, 0);
    title.appendChild(h);
    title.appendChild(el("span", "count", "글 " + f.items.length + " · 첨부파일 " + fileCount));
    // 이 폴더의 첨부파일을 모두 한 번에 받기
    if (fileCount > 1) {
      var everything = [];
      f.items.forEach(function (it) { it.files.forEach(function (x) { everything.push(x); }); });
      title.appendChild(downloadAllButton(everything, f.name || "자료", "폴더 전체 다운로드"));
    }
    root.appendChild(title);
    viewToolbar(canEdit, fi);

    if (!f.items.length) {
      var e = el("div", "empty");
      e.appendChild(el("strong", null, "아직 항목이 없어요"));
      e.appendChild(document.createTextNode(canEdit ? "글쓰기나 파일 올리기를 누르면 이 폴더에 들어갑니다." : "준비되는 대로 여기에 올라옵니다."));
      root.appendChild(e);
      return;
    }
    var list = el("div", "detail-list");
    root.appendChild(list);
    f.items.forEach(function (it, ii) {
      var art = el("article", "detail-item");
      art.dataset.index = String(ii);
      var url = safeUrl(it.url);
      var top = el("div", "detail-top");
      if (it.title || url) {
        var head = el(url ? "a" : "div", "item-title");
        if (url) { head.href = url; head.target = "_blank"; head.rel = "noopener noreferrer"; }
        head.appendChild(el("strong", null, it.title || url));
        top.appendChild(head);
      }
      // 글 순서 바꾸기: 글 오른쪽 위 손잡이를 잡고 위아래로 끌어다 놓습니다.
      if (canEdit && f.items.length > 1) {
        var pgrip = gripButton("끌어서 글 순서 바꾸기");
        pgrip.classList.add("post-grip");
        makeDraggable(pgrip, art, list, ii, {
          selector: ".detail-item",
          onDrop: function (order) { savePostOrder(fi, order); },
          onKey: function (index, step) { movePost(fi, index, step); }
        });
        top.insertBefore(pgrip, top.firstChild);   // 손잡이는 글 왼쪽 맨 위
      }
      if (top.childNodes.length) art.appendChild(top);
      if (it.body) art.appendChild(el("p", "item-body", it.body));
      if (it.files.length > 1) {
        var allBar = el("div", "files-bar");
        allBar.appendChild(el("span", "files-count", "첨부파일 " + it.files.length + "개"));
        allBar.appendChild(downloadAllButton(it.files, it.title || f.name || "첨부파일", "전체 다운로드"));
        art.appendChild(allBar);
      }
      if (it.files.length) {
        var rows = el("div", "file-rows");
        it.files.forEach(function (x, xi) {
          var row = el("div", "file-row");
          row.dataset.index = String(xi);
          // 첨부파일 순서 바꾸기: 손잡이를 잡고 위아래로 끌어다 놓습니다.
          if (canEdit && it.files.length > 1) {
            var grip = gripButton("끌어서 첨부파일 순서 바꾸기");
            makeDraggable(grip, row, rows, xi, {
              selector: ".file-row",
              onDrop: function (order) { saveFileOrder(fi, ii, order); },
              onKey: function (index, step) {
                var to = index + step; if (to < 0 || to >= it.files.length) return;
                var order = it.files.map(function (_, n) { return n; });
                order.splice(to, 0, order.splice(index, 1)[0]);
                saveFileOrder(fi, ii, order);
              }
            });
            row.appendChild(grip);
          }
          row.appendChild(el("span", "file-kind", fileKind(x)));
          var meta = el("div", "file-meta");
          meta.appendChild(el("strong", null, x.name));
          meta.appendChild(el("span", null, sizeText(x.size) || "크기 정보 없음"));
          row.appendChild(meta);
          // 파일마다 다운로드 단추
          row.appendChild(downloadButton(x, "다운로드"));
          rows.appendChild(row);
        });
        art.appendChild(rows);
      }
      list.appendChild(art);
    });
  }

  // 폴더 카드를 끌어서 옮기기. 마우스와 손가락 모두 같은 방식으로 동작합니다.
  // 잡은 카드는 손을 따라 움직이고, 다른 카드들은 미끄러지듯 자리를 비켜 줍니다. 놓는 순간 한 번만 저장합니다.
  var CALM = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var SLIDE_MS = CALM ? 0 : 200;
  var EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
  // opts.selector: 같은 종류의 카드, opts.onDrop(순서): 놓았을 때, opts.onKey(번호, ±1): 방향키
  function makeDraggable(grip, card, grid, index, opts) {
    var dragging = false, grabX = 0, grabY = 0, lastX = 0, lastY = 0, slot = null;

    // 변형(transform)을 빼고 본, 카드가 놓여 있는 실제 자리 (화면 기준)
    function home() {
      var g = grid.getBoundingClientRect();
      return { left: g.left + card.offsetLeft, top: g.top + card.offsetTop, width: card.offsetWidth, height: card.offsetHeight };
    }
    // 카드를 손 위치로 옮기고, 놓일 자리 표시도 맞춥니다.
    function follow() {
      var h = home();
      card.style.transform = "translate(" + (lastX - grabX - h.left) + "px," + (lastY - grabY - h.top) + "px) scale(1.02)";
      slot.style.left = h.left + "px"; slot.style.top = h.top + "px";
      slot.style.width = h.width + "px"; slot.style.height = h.height + "px";
    }
    // 다른 카드들의 자리를 바꾸되, 바뀌기 전 위치에서 새 위치로 미끄러지게 합니다.
    function reorder(change) {
      var others = Array.prototype.filter.call(grid.children, function (c) { return c !== card; });
      var before = others.map(function (c) { return c.getBoundingClientRect(); });
      change();
      others.forEach(function (c, i) {
        var now = c.getBoundingClientRect();
        var dx = before[i].left - now.left, dy = before[i].top - now.top;
        if ((!dx && !dy) || !SLIDE_MS || !c.animate) return;
        c.dataset.sliding = "1";
        var anim = c.animate([{ transform: "translate(" + dx + "px," + dy + "px)" }, { transform: "none" }], { duration: SLIDE_MS, easing: EASE });
        anim.onfinish = anim.oncancel = function () { delete c.dataset.sliding; };
      });
    }
    // 손 밑에 있는 다른 카드를 찾아 자리를 바꿉니다.
    function hit() {
      var under = document.elementFromPoint(lastX, lastY);
      var over = under && under.closest ? under.closest(opts.selector) : null;
      // 미끄러지는 중인 카드는 건너뜁니다. 지나가다 다시 바뀌어 덜컹거리는 것을 막습니다.
      if (over && over !== card && over.parentNode === grid && !over.dataset.sliding) {
        // 끌고 있는 카드는 그대로 두고 그 사이의 다른 카드들을 반대편으로 넘깁니다.
        // (끄는 카드를 직접 옮기면 브라우저가 잡고 있던 손가락·마우스를 놓쳐 버립니다.)
        reorder(function () {
          var cardFirst = card.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_FOLLOWING;
          var moving = [], n;
          if (cardFirst) {
            for (n = card.nextSibling; n; n = n.nextSibling) { moving.push(n); if (n === over) break; }
            moving.forEach(function (m) { grid.insertBefore(m, card); });
          } else {
            for (n = over; n && n !== card; n = n.nextSibling) moving.push(n);
            var ref = card.nextSibling;
            moving.forEach(function (m) { grid.insertBefore(m, ref); });
          }
        });
      }
      follow();
    }
    function onMove(ev) {
      if (!dragging) return;
      ev.preventDefault();
      lastX = ev.clientX; lastY = ev.clientY;
      hit();
    }
    // 화면 위아래 끝 가까이에 손을 대고 있으면, 손을 움직이지 않아도 계속 스크롤됩니다.
    function edgeScroll() {
      if (!dragging) return;
      var step = lastY < 80 ? -12 : (lastY > window.innerHeight - 80 ? 12 : 0);
      if (step) {
        var at = window.scrollY;
        window.scrollBy(0, step);
        if (window.scrollY !== at) hit();
      }
      requestAnimationFrame(edgeScroll);
    }
    function onScroll() { if (dragging) follow(); }
    function onUp() {
      if (!dragging) return;
      dragging = false;
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
      window.removeEventListener("scroll", onScroll);
      function settle() {
        card.classList.remove("dragging"); grid.classList.remove("sorting");
        card.style.transform = ""; card.style.transition = "";
        if (slot) { slot.remove(); slot = null; }
        var order = Array.prototype.map.call(grid.children, function (c) { return Number(c.dataset.index); });
        opts.onDrop(order);
      }
      // 놓으면 카드가 제자리로 미끄러져 들어간 뒤에 저장합니다.
      if (!SLIDE_MS) { settle(); return; }
      card.style.transition = "transform " + SLIDE_MS + "ms " + EASE;
      card.style.transform = "none";
      setTimeout(settle, SLIDE_MS + 20);
    }
    grip.addEventListener("pointerdown", function (ev) {
      if (S.busy || dragging || grid.classList.contains("sorting") || (ev.button !== undefined && ev.button !== 0)) return;
      ev.preventDefault();
      dragging = true;
      var h = home();
      lastX = ev.clientX; lastY = ev.clientY;
      grabX = lastX - h.left; grabY = lastY - h.top;
      slot = el("div", "drop-slot");
      document.body.appendChild(slot);
      card.classList.add("dragging"); grid.classList.add("sorting");
      follow();
      try { grip.setPointerCapture(ev.pointerId); } catch (e) {}
      document.addEventListener("pointermove", onMove, { passive: false });
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onUp);
      window.addEventListener("scroll", onScroll, { passive: true });
      requestAnimationFrame(edgeScroll);
    });
    grip.addEventListener("keydown", function (ev) {
      if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") { ev.preventDefault(); opts.onKey(index, -1); }
      else if (ev.key === "ArrowRight" || ev.key === "ArrowDown") { ev.preventDefault(); opts.onKey(index, 1); }
    });
  }
  // order: 화면에 놓인 순서대로 적은 원래 폴더 번호들.
  async function saveOrder(order) {
    var same = order.every(function (n, i) { return n === i; });
    if (same || order.length !== S.data.folders.length || S.busy) { if (!same) showView(); return; }
    var data = clone(S.data);
    data.folders = order.map(function (n) { return data.folders[n]; });
    S.busy = true; S.note = "순서를 저장하는 중입니다."; S.noteKind = "";
    var prev = S.data; S.data = data; showView();   // 놓은 자리 그대로 보여 주고 저장합니다.
    try { await B.save(data); S.note = "폴더 순서를 바꿨습니다."; S.noteKind = "ok"; }
    catch (e) { S.data = prev; S.note = explain(e); S.noteKind = "error"; }
    S.busy = false; showView();
  }

  /* ---------- 폴더 삭제 ---------- */
  // 지우기 전에 무엇이 함께 지워지는지 알려 주고 한 번 더 묻습니다. box 안에 물음과 단추를 그립니다.
  function askDelete(fi, box, onCancel) {
    var f = S.data.folders[fi];
    var files = f.items.reduce(function (n, it) { return n + it.files.length; }, 0);
    var what = "'" + (f.name || "이름 없는 폴더") + "' 폴더를 지울까요?";
    if (f.items.length) what += " 글 " + f.items.length + "개" + (files ? "와 첨부파일 " + files + "개" : "") + "도 함께 지워지고, 되돌릴 수 없습니다.";
    box.textContent = "";
    box.appendChild(el("span", "confirm-text", what));
    var row = el("div", "confirm-actions");
    row.appendChild(btn("지우기", "btn danger-fill small", function () { deleteFolder(fi); }));
    row.appendChild(btn("취소", "btn ghost small", onCancel));
    box.appendChild(row);
  }
  // 폴더 카드에서: 카드 윗부분을 물음으로 바꿉니다.
  function confirmDelete(fi, sec, fhead) {
    if (S.busy || sec.querySelector(".confirm-bar")) return;
    var ask = el("div", "confirm-bar");
    askDelete(fi, ask, function () { ask.remove(); sec.classList.remove("asking"); });
    sec.classList.add("asking");
    sec.insertBefore(ask, fhead.nextSibling);
  }
  async function deleteFolder(fi) {
    if (S.busy || fi < 0 || fi >= S.data.folders.length) return;
    var data = clone(S.data);
    var gone = data.folders.splice(fi, 1)[0];
    var ids = [];
    gone.items.forEach(function (it) { it.files.forEach(function (x) { ids.push(x.id); }); });
    S.busy = true; S.note = "폴더를 지우는 중입니다."; S.noteKind = ""; showView();
    try {
      await B.save(data);
      B.drop(ids);   // 그 폴더에 붙어 있던 파일도 저장소에서 지웁니다.
      S.data = data; S.note = "폴더를 지웠습니다."; S.noteKind = "ok";
      // 지운 폴더를 자세히 보던 중이었다면 전체 폴더 화면으로 돌아갑니다.
      if (/^#folder-/.test(location.hash || "")) { S.busy = false; history.replaceState(null, "", location.pathname + location.search); }
    } catch (e) { S.note = explain(e); S.noteKind = "error"; }
    S.busy = false; showView();
  }

  // 방향키로 글을 한 칸 위(-1)나 아래(+1)로 옮깁니다.
  function movePost(fi, index, step) {
    var count = S.data.folders[fi].items.length, to = index + step;
    if (to < 0 || to >= count) return;
    var order = [];
    for (var n = 0; n < count; n++) order.push(n);
    order.splice(to, 0, order.splice(index, 1)[0]);
    savePostOrder(fi, order);
  }
  // 폴더 안 글의 순서를 바꿔 저장합니다. order: 놓인 순서대로 적은 원래 글 번호들.
  async function savePostOrder(fi, order) {
    var items = S.data.folders[fi].items;
    var same = order.every(function (n, i) { return n === i; });
    if (same || order.length !== items.length || S.busy) { if (!same) showView(); return; }
    var data = clone(S.data);
    data.folders[fi].items = order.map(function (n) { return data.folders[fi].items[n]; });
    S.busy = true; S.note = "순서를 저장하는 중입니다."; S.noteKind = "";
    var prev = S.data; S.data = data; showView();
    try { await B.save(data); S.note = "글 순서를 바꿨습니다."; S.noteKind = "ok"; }
    catch (e) { S.data = prev; S.note = explain(e); S.noteKind = "error"; }
    S.busy = false; showView();
  }

  // 글 하나에 붙은 첨부파일의 순서를 바꿔 저장합니다. order: 놓인 순서대로 적은 원래 파일 번호들.
  async function saveFileOrder(fi, ii, order) {
    var files = S.data.folders[fi].items[ii].files;
    var same = order.every(function (n, i) { return n === i; });
    if (same || order.length !== files.length || S.busy) { if (!same) showView(); return; }
    var data = clone(S.data);
    data.folders[fi].items[ii].files = order.map(function (n) { return files[n]; });
    S.busy = true; S.note = "순서를 저장하는 중입니다."; S.noteKind = "";
    var prev = S.data; S.data = data; showView();
    try { await B.save(data); S.note = "첨부파일 순서를 바꿨습니다."; S.noteKind = "ok"; }
    catch (e) { S.data = prev; S.note = explain(e); S.noteKind = "error"; }
    S.busy = false; showView();
  }

  // 폴더를 한 칸 앞(-1)이나 뒤(+1)로 옮기고 바로 저장합니다.
  async function moveFolder(index, step) {
    var to = index + step;
    if (S.busy || to < 0 || to >= S.data.folders.length) return;
    var data = clone(S.data);
    var moved = data.folders.splice(index, 1)[0];
    data.folders.splice(to, 0, moved);
    S.busy = true; S.note = "순서를 바꾸는 중입니다."; S.noteKind = ""; showView();
    try {
      await B.save(data);
      S.data = data; S.note = "폴더 순서를 바꿨습니다."; S.noteKind = "ok";
    } catch (e) { S.note = explain(e); S.noteKind = "error"; }
    S.busy = false; showView();
  }

  /* 고치는 화면은 한 번에 한 가지만 보여 줍니다.
     - 글쓰기: 새로 쓸 글 하나만.
     - 폴더 오른쪽 '수정'(또는 폴더 추가): 그 폴더와 그 안의 글만. */
  function startNew(folderIndex) {
    S.note = ""; S.draft = clone(S.data); S.newFiles = [];
    if (!S.draft.folders.length) S.draft.folders.push({ name: FIRST_FOLDER, items: [] });
    var into = folderIndex > 0 && folderIndex < S.draft.folders.length ? folderIndex : 0;
    S.scope = { type: "new", folder: into, item: { title: "", url: "", body: "", files: [] } };
    S.focusNew = true;
    showEdit();
  }
  function startFolder(index, isNew) {
    S.note = ""; S.draft = clone(S.data); S.newFiles = [];
    if (isNew) { S.draft.folders.push({ name: "", items: [] }); index = S.draft.folders.length - 1; }
    S.scope = { type: "folder", index: index, gone: false };
    S.focusNew = !!isNew;
    showEdit();
  }
  function cancelEdit() {
    var kept = fileIds(S.data);
    B.drop(S.newFiles.filter(function (id) { return kept.indexOf(id) < 0; }));
    S.newFiles = []; S.note = ""; showView();
  }

  // 글 하나를 고치는 칸: 제목, 링크, 내용, 첨부파일, 저장.
  function itemRow(it, onSave, onDelete) {
    var row = el("div", "edit-item");
    row._item = it;   // 파일을 이 칸에 끌어다 놓으면 이 글에 붙습니다.
    var t = input("text", nid("title"), it.title, "제목", "제목");
    var u = input("text", nid("url"), it.url, "링크 (https://...) 없으면 비워 두기", "링크");
    var n = input("textarea", nid("body"), it.body, "글 내용 (없으면 비워 두기)", "글 내용");
    [t, u, n].forEach(function (i) { i.className = "plain"; });
    t.addEventListener("input", function () { it.title = t.value; });
    u.addEventListener("input", function () { it.url = u.value.trim(); });
    n.addEventListener("input", function () { it.body = n.value; });
    row.appendChild(t); row.appendChild(u); row.appendChild(n);

    // 첨부파일: 글 하나에 최대 MAX_FILES 개
    var attached = el("div", "edit-files");
    function arrange(order) {
      var copy = it.files.slice();
      it.files.length = 0;
      order.forEach(function (n) { it.files.push(copy[n]); });
      showEdit();
    }
    it.files.forEach(function (x, xi) {
      var line = el("div", "edit-file");
      line.dataset.index = String(xi);
      // 첨부파일 순서 바꾸기: 손잡이를 잡고 위아래로 끕니다. 저장을 눌러야 반영됩니다.
      if (it.files.length > 1) {
        var fgrip = gripButton("끌어서 첨부파일 순서 바꾸기");
        makeDraggable(fgrip, line, attached, xi, {
          selector: ".edit-file",
          onDrop: arrange,
          onKey: function (index, step) {
            var to = index + step; if (to < 0 || to >= it.files.length) return;
            var order = it.files.map(function (_, n) { return n; });
            order.splice(to, 0, order.splice(index, 1)[0]);
            arrange(order);
          }
        });
        line.appendChild(fgrip);
      }
      line.appendChild(el("span", "file-chip static", x.name + (x.size ? " · " + sizeText(x.size) : "")));
      line.appendChild(btn("떼기", "btn ghost", function () { it.files.splice(xi, 1); showEdit(); }));
      attached.appendChild(line);
    });
    if (it.files.length) row.appendChild(attached);

    var tools = el("div", "edit-tools");
    var pick = document.createElement("input");
    pick.type = "file"; pick.id = nid("file"); pick.hidden = true; pick.multiple = true;
    var pickBtn = btn("파일 첨부 (" + it.files.length + "/" + MAX_FILES + ")", "btn ghost", function () { pick.click(); });
    pickBtn.disabled = S.busy || it.files.length >= MAX_FILES;
    pick.addEventListener("change", function () { if (pick.files && pick.files.length) attach(it, Array.prototype.slice.call(pick.files)); });
    tools.appendChild(el("span", "drop-hint", "파일을 이 칸에 끌어다 놓아도 붙습니다"));
    tools.appendChild(pick); tools.appendChild(pickBtn);
    if (onDelete) tools.appendChild(btn("지우기", "btn ghost danger", onDelete));
    var one = btn("저장", "btn", onSave);
    one.disabled = S.busy;
    tools.appendChild(one);
    row.appendChild(tools);
    return row;
  }

  function showEdit() {
    clear();
    var sc = S.scope;
    var cancelBtn = btn("취소", "btn ghost", cancelEdit);
    cancelBtn.disabled = S.busy;

    if (sc.type === "new") {
      root.appendChild(toolbar("새 글 쓰는 중", [cancelBtn]));
      root.appendChild(noteLine());
      var card = el("div", "card edit-folder");
      if (S.draft.folders.length > 1) {
        var sel = document.createElement("select");
        sel.id = nid("where"); sel.className = "plain";
        S.draft.folders.forEach(function (f, i) {
          var o = el("option", null, f.name || "이름 없는 폴더");
          o.value = String(i); if (i === sc.folder) o.selected = true;
          sel.appendChild(o);
        });
        sel.addEventListener("change", function () { sc.folder = Number(sel.value); });
        card.appendChild(field("넣을 폴더", sel));
      }
      card.appendChild(itemRow(sc.item, saveNew, null));
      root.appendChild(card);
    } else {
      var saveBtn = btn("저장하고 닫기", "btn", function () { save(false); });
      saveBtn.disabled = S.busy;
      root.appendChild(toolbar("폴더 고치는 중", [saveBtn, cancelBtn]));
      root.appendChild(noteLine());
      if (sc.gone) {
        var gone = el("div", "empty");
        gone.appendChild(el("strong", null, "폴더를 지우려고 합니다"));
        gone.appendChild(document.createTextNode("'저장하고 닫기'를 누르면 폴더와 그 안의 글이 지워집니다. 되돌리려면 '취소'를 누르세요."));
        root.appendChild(gone);
      } else {
        var f = S.draft.folders[sc.index];
        var box = el("div", "card edit-folder");
        var head = el("div", "edit-head");
        var name = input("text", nid("folder"), f.name, "폴더 이름", "폴더 이름");
        name.className = "plain";
        name.addEventListener("input", function () { f.name = name.value; });
        head.appendChild(name);
        head.appendChild(btn("폴더 지우기", "btn ghost danger", function () { S.draft.folders.splice(sc.index, 1); sc.gone = true; showEdit(); }));
        box.appendChild(head);
        var rowsBox = el("div", "edit-items");
        function arrangePosts(order) {
          var copy = f.items.slice();
          f.items.length = 0;
          order.forEach(function (n) { f.items.push(copy[n]); });
          showEdit();
        }
        f.items.forEach(function (it, ii) {
          var row = itemRow(it, function () { save(true); }, function () { f.items.splice(ii, 1); showEdit(); });
          row.dataset.index = String(ii);
          // 글 순서 바꾸기: 글 칸 왼쪽 위 손잡이. 저장을 눌러야 반영됩니다.
          if (f.items.length > 1) {
            var bar = el("div", "edit-row-head");
            var egrip = gripButton("끌어서 글 순서 바꾸기");
            makeDraggable(egrip, row, rowsBox, ii, {
              selector: ".edit-items > .edit-item",
              onDrop: arrangePosts,
              onKey: function (index, step) {
                var to = index + step; if (to < 0 || to >= f.items.length) return;
                var order = f.items.map(function (_, n) { return n; });
                order.splice(to, 0, order.splice(index, 1)[0]);
                arrangePosts(order);
              }
            });
            bar.appendChild(egrip);
            bar.appendChild(el("span", "edit-row-no", "글 " + (ii + 1)));
            row.insertBefore(bar, row.firstChild);
          }
          rowsBox.appendChild(row);
        });
        box.appendChild(rowsBox);
        // 새 글은 맨 위에 생기므로, 추가 단추도 글 목록 위에 둡니다.
        box.insertBefore(btn("이 폴더에 글 추가", "btn ghost add", function () {
          f.items.unshift({ title: "", url: "", body: "", files: [] }); S.focusNew = true; showEdit();
        }), rowsBox);
        root.appendChild(box);
      }
    }
    if (S.focusNew) {
      S.focusNew = false;
      var target = root.querySelector('.edit-item input[aria-label="제목"]') || root.querySelector('input[aria-label="폴더 이름"]');
      if (sc.type === "folder" && !sc.gone && !S.draft.folders[sc.index].items.length) target = root.querySelector('input[aria-label="폴더 이름"]');
      if (target) target.focus();
    }
  }

  // 글쓰기 화면의 저장: 고른 폴더 맨 위에 새 글을 넣고 저장한 뒤 보기 화면으로 돌아갑니다.
  async function saveNew() {
    if (S.busy) return;
    var sc = S.scope, it = sc.item;
    if (isEmptyItem(it)) {
      S.note = "글을 적거나 파일을 붙여 주세요."; S.noteKind = "error"; showEdit(); return;
    }
    var list = S.draft.folders[sc.folder].items;
    list.unshift(it);
    var ok = await save(false);
    if (!ok) { var at = list.indexOf(it); if (at >= 0) list.splice(at, 1); }
  }

  async function uploadFile(file) {
    if (file.size > MAX_FILE) throw new Error("big");
    return B.upload(file, new Uint8Array(await file.arrayBuffer()));
  }
  function uploadError(e) {
    var text = explain(e);
    return text === ERRORS.fail ? "파일을 올리지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요." : text;
  }

  // 고른 파일들을 차례로 올립니다. 올라간 것까지의 정보와, 실패했다면 그 이유를 돌려줍니다.
  async function uploadMany(files, onEach) {
    var done = [], error = null;
    for (var i = 0; i < files.length; i++) {
      if (onEach) onEach(i + 1, files.length);
      try { done.push(await uploadFile(files[i])); }
      catch (e) { error = e; break; }
    }
    return { done: done, error: error };
  }

  // 고치기 화면에서 글에 파일 붙이기 (글 하나에 최대 MAX_FILES 개). 저장을 눌러야 반영됩니다.
  async function attach(it, files) {
    var room = MAX_FILES - it.files.length;
    var skipped = Math.max(0, files.length - room);
    files = files.slice(0, room);
    S.busy = true; S.noteKind = "";
    var r = await uploadMany(files, function (n, total) { S.note = "파일을 올리는 중입니다 (" + n + "/" + total + "). 창을 닫지 마세요."; showEdit(); });
    r.done.forEach(function (meta) { it.files.push(meta); S.newFiles.push(meta.id); });
    if (r.error) { S.note = uploadError(r.error); S.noteKind = "error"; }
    else if (skipped) { S.note = "파일은 글 하나에 " + MAX_FILES + "개까지 붙일 수 있어 " + skipped + "개는 올리지 않았습니다. 저장을 눌러야 반영됩니다."; S.noteKind = "error"; }
    else { S.note = "파일을 올렸습니다. 저장을 눌러야 반영됩니다."; S.noteKind = "ok"; }
    S.busy = false; showEdit();
  }

  // 보기 화면의 '파일 올리기': 고른 파일(최대 MAX_FILES 개)을 글 하나로 묶어 올리고 저장까지 합니다.
  // 폴더를 자세히 보는 화면에서는 그 폴더에, 전체 화면에서는 첫 폴더에 들어갑니다.
  async function quickUpload(files, folderIndex) {
    if (S.busy) return;
    var skipped = Math.max(0, files.length - MAX_FILES);
    files = files.slice(0, MAX_FILES);
    S.busy = true; S.noteKind = "";
    var r = await uploadMany(files, function (n, total) { S.note = "파일을 올리는 중입니다 (" + n + "/" + total + "). 창을 닫지 마세요."; showView(); });
    try {
      if (r.error) throw r.error;
      var data = clone(S.data);
      if (!data.folders.length) data.folders.push({ name: FIRST_FOLDER, items: [] });
      var into = folderIndex > 0 && folderIndex < data.folders.length ? folderIndex : 0;
      data.folders[into].items.unshift({ title: "", url: "", body: "", files: r.done });
      await B.save(data);
      S.data = data;
      S.note = skipped ? "파일은 글 하나에 " + MAX_FILES + "개까지라 앞의 " + MAX_FILES + "개만 올렸습니다." : "파일을 올렸습니다. 제목이나 글을 덧붙이려면 폴더 오른쪽 '수정'을 누르세요.";
      S.noteKind = skipped ? "error" : "ok";
    } catch (e) {
      if (r.done.length && B.canEdit()) B.drop(r.done.map(function (m) { return m.id; }));
      S.note = uploadError(e); S.noteKind = "error";
    }
    S.busy = false; showView();
  }

  // stay: 글마다 있는 저장 버튼. 지금까지 고친 내용을 저장하고 고치는 화면에 그대로 머뭅니다.
  async function save(stay) {
    if (S.busy) return false;
    S.busy = true; S.note = "저장하는 중입니다."; S.noteKind = ""; showEdit();
    try {
      var data = withoutEmpty(normalize(S.draft));
      await B.save(data);
      var keep = fileIds(data);
      B.drop(fileIds(S.data).concat(S.newFiles).filter(function (id, i, all) { return keep.indexOf(id) < 0 && all.indexOf(id) === i; }));
      S.busy = false; S.newFiles = []; S.data = data; S.note = "저장했습니다."; S.noteKind = "ok";
      if (stay) showEdit(); else showView();
      return true;
    } catch (e) {
      S.busy = false; S.note = explain(e); S.noteKind = "error";
      if (!B.canEdit()) { S.note += " 쓰던 내용은 이 화면에 그대로 있습니다."; }
    }
    showEdit();
    return false;
  }

  /* ---------- Claude 전달함 ----------
     Claude가 저장소의 data/inbox/ 에 암호화해서 올려 둔 파일을, 로그인한 주인이 '받기'를 누르면
     이 카테고리의 지정한 폴더로 옮겨 담습니다. 전달함의 파일은 이 사이트의 공개 열쇠로 잠겨 있어서
     비밀번호로 로그인한 브라우저에서만 풀 수 있습니다. 공개 열쇠와 (비밀번호 열쇠로 잠근) 개인 열쇠는
     data/inbox-key.json 에 둡니다. */
  var INBOX_DIR = "data/inbox", INBOX_KEY = "data/inbox-key.json";
  var RSA = { name: "RSA-OAEP", hash: "SHA-256" };
  function refQuery() { return "?ref=" + encodeURIComponent(GH.branch); }
  async function inboxPrivateKey() {
    var found = await ghReadText(INBOX_KEY);
    if (found) {
      return crypto.subtle.importKey("jwk", await openJson(JSON.parse(found.text).priv), RSA, false, ["decrypt"]);
    }
    var pair = await crypto.subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["encrypt", "decrypt"]);
    var pub = await crypto.subtle.exportKey("jwk", pair.publicKey);
    var priv = await crypto.subtle.exportKey("jwk", pair.privateKey);
    await ghWrite(INBOX_KEY, toB64(utf8(JSON.stringify({ pub: pub, priv: await sealJson(priv) }))), null);
    return pair.privateKey;
  }
  // 전달함에서 이 카테고리 앞으로 온 파일을 찾아 둡니다. 있으면 보기 화면 위에 '받기' 줄이 나타납니다.
  async function checkInbox() {
    if (!GHS.ready() || !A.key || !A.gh || !(window.crypto && crypto.subtle)) return;
    try {
      var priv = await inboxPrivateKey();
      var res = await ghFetch(ghUrl(INBOX_DIR) + refQuery());
      var list = res ? await res.json() : [];
      if (!Array.isArray(list)) return;
      var mine = [];
      for (var i = 0; i < list.length; i++) {
        if (!/\.json$/.test(list[i].name)) continue;
        try {
          var f = await ghReadText(INBOX_DIR + "/" + list[i].name);
          var rec = JSON.parse(f.text);
          var raw = new Uint8Array(await crypto.subtle.decrypt({ name: "RSA-OAEP" }, priv, fromB64(rec.wk)));
          var key = await importKey(raw);
          var meta = await openJson(rec.meta, key);
          if (meta.space === SPACE) mine.push({ id: list[i].name.replace(/\.json$/, ""), key: key, meta: meta });
        } catch (e) {}
      }
      S.inbox = mine;
      if (mine.length && !S.draft && !S.busy) showView();
    } catch (e) {}
  }
  function inboxBar() {
    var take = btn("받기", "btn", receiveInbox), toss = btn("버리기", "btn ghost", discardInbox);
    take.disabled = toss.disabled = S.busy;
    root.appendChild(toolbar("Claude가 보낸 파일 " + S.inbox.length + "개", [take, toss]));
    var names = S.inbox.map(function (b) {
      return String(b.meta.name || (b.meta.kind === "link" ? "링크: " + (b.meta.title || b.meta.url) : "파일")) + (b.meta.folder ? " → " + b.meta.folder : "");
    }).join(", ");
    root.appendChild(el("p", "notice inbox-list", names));
  }
  // 받은 파일을 어느 폴더의 어느 글에 붙일지 정합니다. 같은 폴더·같은 제목으로 온 파일은 글 하나로 묶습니다.
  function placeInbox(data, meta, file, made) {
    var name = String(meta.folder || ""), fi = -1;
    data.folders.forEach(function (f, i) { if (fi < 0 && f.name === name) fi = i; });
    // into "title": 새 글을 만들지 않고, 제목이 같은 기존 글을 찾아 거기에 붙입니다. (폴더를 안 적으면 모든 폴더에서 찾습니다.)
    if (meta.into === "title") {
      var want = String(meta.title || "").replace(/\s+/g, ""), hit = made["t|" + name + "|" + want];
      if (!hit) {
        var exact = [], loose = [];
        data.folders.forEach(function (f, i) {
          if (name && i !== fi) return;
          f.items.forEach(function (it) {
            var t = String(it.title || "").replace(/\s+/g, "");
            if (!want || !t) return;
            if (t === want) exact.push(it); else if (t.indexOf(want) >= 0 || want.indexOf(t) >= 0) loose.push(it);
          });
        });
        var found = exact.length ? exact : loose;
        if (found.length !== 1) throw new Error("nopost");
        hit = made["t|" + name + "|" + want] = found[0];
        if (meta.note) hit.body = (hit.body.trim() ? hit.body.replace(/\s+$/, "") + "\n" : "") + String(meta.note);
      }
      if (hit.files.length >= MAX_FILES) throw new Error("many");
      hit.files.push(file);
      return;
    }
    if (fi < 0) {
      if (name) { data.folders.push({ name: name, items: [] }); fi = data.folders.length - 1; }
      else { if (!data.folders.length) data.folders.push({ name: FIRST_FOLDER, items: [] }); fi = 0; }
    }
    var items = data.folders[fi].items, title = String(meta.title || ""), tag = fi + "|" + title;
    var target = made[tag];
    if (!target && meta.into === "first" && items.length) target = items[0];
    if (!target || target.files.length >= MAX_FILES) {
      target = { title: title, url: "", body: "", files: [] };
      items.unshift(target);
    }
    made[tag] = target;
    target.files.push(file);
  }
  // 파일 없이 링크만 온 경우: 그 폴더에 제목과 링크가 있는 글을 하나 만듭니다.
  function placeInboxLink(data, meta) {
    var url = String(meta.url || "");
    if (!/^https?:\/\//i.test(url)) throw new Error("fail");
    var name = String(meta.folder || ""), fi = -1;
    data.folders.forEach(function (f, i) { if (fi < 0 && f.name === name) fi = i; });
    if (fi < 0) {
      if (name) { data.folders.push({ name: name, items: [] }); fi = data.folders.length - 1; }
      else { if (!data.folders.length) data.folders.push({ name: FIRST_FOLDER, items: [] }); fi = 0; }
    }
    data.folders[fi].items.unshift({ title: String(meta.title || ""), url: url, body: String(meta.note || ""), files: [] });
  }
  async function removeInbox(ids) {
    for (var i = 0; i < ids.length; i++) {
      try { await ghDelete(INBOX_DIR + "/" + ids[i] + ".bin"); } catch (e) {}
      try { await ghDelete(INBOX_DIR + "/" + ids[i] + ".json"); } catch (e) {}
    }
  }
  async function receiveInbox() {
    if (S.busy || !S.inbox || !S.inbox.length) return;
    S.busy = true; S.noteKind = ""; S.note = "Claude가 보낸 파일을 받는 중입니다. 창을 닫지 마세요."; showView();
    var done = [], taken = [];
    try {
      var data = clone(S.data), made = {};
      for (var i = 0; i < S.inbox.length; i++) {
        var box = S.inbox[i], m = box.meta;
        if (m.kind === "link") { placeInboxLink(data, m); taken.push(box.id); continue; }
        var res = await ghFetch(ghUrl(INBOX_DIR + "/" + box.id + ".bin") + refQuery(), { raw: true });
        if (!res) throw new Error("fail");
        var bytes = await decryptBytes(m.fiv, new Uint8Array(await res.arrayBuffer()), box.key);
        if (bytes.length > MAX_FILE) throw new Error("big");
        var file = await B.upload({ name: String(m.name || "파일"), size: bytes.length, type: String(m.type || "") }, bytes);
        done.push(file.id);
        placeInbox(data, m, file, made);
        taken.push(box.id);
      }
      await B.save(data);
      S.data = data; S.inbox = [];
      await removeInbox(taken);
      S.note = "Claude가 보낸 파일 " + taken.length + "개를 받았습니다."; S.noteKind = "ok";
    } catch (e) {
      if (done.length && B.canEdit()) B.drop(done);
      S.note = e && e.message === "nopost" ? "파일을 붙일 글을 찾지 못했습니다. 글 제목을 확인해 주세요."
        : e && e.message === "many" ? "그 글에는 파일을 더 붙일 수 없습니다. (글 하나에 " + MAX_FILES + "개까지)"
        : uploadError(e);
      S.noteKind = "error";
    }
    S.busy = false; showView();
  }
  async function discardInbox() {
    if (S.busy || !S.inbox || !S.inbox.length) return;
    S.busy = true; S.noteKind = ""; S.note = "전달함을 비우는 중입니다."; showView();
    var ids = S.inbox.map(function (b) { return b.id; });
    S.inbox = [];
    await removeInbox(ids);
    S.busy = false; S.note = "받지 않고 버렸습니다."; S.noteKind = "ok"; showView();
  }

  async function enter() {
    message("불러오는 중입니다", "잠시만 기다려 주세요.");
    try {
      S.data = await B.load();
      showView();
      paintLock();
      checkInbox();
      if (LOCKED) document.dispatchEvent(new CustomEvent("ezspace:open"));
    } catch (e) {
      if (e && e.message === "auth" && LOCKED) { B.lock(); start(); return; }
      message("내용을 불러오지 못했어요", "인터넷 연결을 확인하고 새로고침해 주세요.");
    }
  }

  /* ---------- 맨 위 자물쇠 버튼(로그인): 한 번 로그인하면 잠긴 카테고리가 모두 열리고, 모든 카테고리에 글을 쓸 수 있습니다 ---------- */
  var lockBtn = document.getElementById("site-lock");
  var ICON_LOCKED = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>';
  var ICON_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.7"/></svg>';
  function paintLock() {
    if (!lockBtn || !GHS.ready() || !(window.crypto && crypto.subtle)) return;
    var open = GHS.opened();
    lockBtn.hidden = false;
    lockBtn.innerHTML = open ? ICON_OPEN : ICON_LOCKED;
    lockBtn.appendChild(el("span", null, open ? "로그아웃" : "로그인"));
    lockBtn.setAttribute("aria-label", open ? "로그아웃하고 잠그기" : "로그인");
    lockBtn.classList.toggle("open", open);
    paintHome(open);
  }
  // 첫 화면의 잠긴 카테고리 카드: 로그인해야 들어갈 수 있습니다.
  var lockedCards = document.querySelectorAll("a[data-locked]");
  function paintHome(open) {
    lockedCards.forEach(function (a) {
      a.classList.toggle("locked", !open);
      var go = a.querySelector(".go");
      if (go) go.textContent = open ? "들어가기" : "로그인 후 열립니다";
    });
  }
  lockedCards.forEach(function (a) {
    a.addEventListener("click", function (ev) {
      if (!lockBtn || !GHS.ready() || !(window.crypto && crypto.subtle) || GHS.opened()) return;
      ev.preventDefault();
      openLockDialog(function () { location.href = a.getAttribute("href"); });
    });
  });
  // then: 로그인에 성공한 뒤 할 일 (없으면 지금 화면을 다시 불러옵니다)
  function openLockDialog(then) {
    var back = el("div", "modal");
    var box = el("div", "modal-box");
    back.appendChild(box);
    function close() { back.remove(); document.removeEventListener("keydown", onKey); lockBtn.focus(); }
    function onKey(ev) { if (ev.key === "Escape") close(); }
    back.addEventListener("click", function (ev) { if (ev.target === back) close(); });
    document.addEventListener("keydown", onKey);
    var wait = el("div", "empty");
    wait.appendChild(el("strong", null, "확인하는 중입니다"));
    wait.appendChild(document.createTextNode("잠시만 기다려 주세요."));
    box.appendChild(wait);
    document.body.appendChild(back);
    GHS.gate(function () { close(); paintLock(); if (typeof then === "function") then(); else if (HAS) enter(); }, close, box).then(function () {
      var first = box.querySelector("input"); if (first) first.focus();
    }).catch(function () {
      box.textContent = "";
      var err = el("div", "empty");
      err.appendChild(el("strong", null, "저장소에 연결하지 못했어요"));
      err.appendChild(document.createTextNode("인터넷 연결을 확인하고 다시 눌러 주세요."));
      box.appendChild(err);
      box.appendChild(btn("닫기", "btn ghost", close));
    });
  }
  if (lockBtn) lockBtn.addEventListener("click", function () {
    if (GHS.opened()) {
      GHS.lock(); paintLock();
      document.dispatchEvent(new CustomEvent("ezspace:lock"));
      S.note = "";
      if (LOCKED) { S.data = null; start(); } else if (HAS && S.data) showView();
      return;
    }
    if (LOCKED) { var first = root.querySelector("input"); if (first) first.focus(); return; }
    openLockDialog(null);
  });

  async function start() {
    if (GHS.ready() && window.crypto && crypto.subtle) { await GHS.restore(); ensureShared(); }
    paintLock();
    if (!HAS) return;
    if (!B.ready()) {
      if (LOCKED) message("아직 준비 중입니다", "저장소 연결이 끝나면 여기에서 비밀번호를 정하고 사용할 수 있습니다.");
      else message("아직 올라온 자료가 없어요", "준비되는 대로 여기에 올라옵니다.");
      return;
    }
    if (!(window.crypto && crypto.subtle)) { message("이 브라우저에서는 열 수 없어요", "최신 크롬, 엣지, 사파리에서 다시 열어 주세요."); return; }
    await B.restore();
    if (LOCKED && !B.opened()) { openGate(enter, null); return; }
    enter();
  }

  /* ---------- 컴퓨터의 파일을 끌어다 놓아 첨부하기 (로그인한 주인만) ----------
     - 글 쓰는 칸 위에 놓으면: 그 글에 붙습니다.
     - 폴더 카드 위에 놓으면: 그 폴더에 새 글로 올라갑니다.
     - 폴더를 자세히 보는 화면에 놓으면: 그 폴더에, 그 밖의 자리에 놓으면 첫 폴더에 올라갑니다. */
  var hot = null;
  function setHot(node) {
    if (hot === node) return;
    if (hot) hot.classList.remove("drop-hot");
    hot = node;
    if (hot) hot.classList.add("drop-hot");
  }
  function hasFiles(ev) {
    var t = ev.dataTransfer && ev.dataTransfer.types;
    return !!t && Array.prototype.indexOf.call(t, "Files") >= 0;
  }
  function dropTarget(ev) {
    if (!HAS || !S.data || !B.canEdit() || !hasFiles(ev)) return null;
    var node = ev.target && ev.target.closest ? ev.target : null;
    if (S.draft) {
      var row = node && node.closest(".edit-item");
      if (!row && S.scope && S.scope.type === "new") row = root.querySelector(".edit-item");
      return row && row._item ? { node: row, item: row._item } : { node: null };
    }
    var detail = detailIndex();
    if (detail !== null) return { node: root, folder: detail };
    var card = node && node.closest(".folder");
    if (card && card.parentNode && card.parentNode.classList.contains("folders")) return { node: card, folder: Number(card.dataset.index) };
    return { node: root, folder: 0 };
  }
  document.addEventListener("dragover", function (ev) {
    var t = dropTarget(ev);
    if (!t) return;
    ev.preventDefault();   // 브라우저가 파일을 새 창으로 열어 버리지 않게 합니다.
    ev.dataTransfer.dropEffect = t.node && !S.busy ? "copy" : "none";
    setHot(S.busy ? null : t.node);
  });
  document.addEventListener("dragleave", function (ev) { if (!ev.relatedTarget) setHot(null); });
  document.addEventListener("drop", function (ev) {
    var t = dropTarget(ev);
    setHot(null);
    if (!t) return;
    ev.preventDefault();
    var files = Array.prototype.slice.call((ev.dataTransfer && ev.dataTransfer.files) || []);
    if (!files.length || S.busy || !t.node) return;
    if (t.item) attach(t.item, files); else quickUpload(files, t.folder);
  });

  // 폴더 이름을 누르거나 뒤로 가기를 누르면 화면을 바꿉니다. 글을 고치는 중에는 그대로 둡니다.
  window.addEventListener("hashchange", function () {
    if (HAS && S.data && !S.draft && !S.busy) { S.note = ""; showView(); window.scrollTo(0, 0); }
  });

  start();
})();
