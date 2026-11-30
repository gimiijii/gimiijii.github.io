/* 카테고리 내용 보기와 고치기.
   - 공개 카테고리: 누구나 읽고, 비밀번호를 넣은 사람만 고칩니다. 저장은 구글 Apps Script.
   - 잠긴 카테고리: 글과 파일을 이 브라우저에서 비밀번호로 암호화한 뒤 깃허브 저장소에 저장합니다.
   비밀번호는 이 페이지 밖으로 나가지 않습니다. */
(function () {
  "use strict";

  var root = document.getElementById("space");
  var HAS = !!root;   // 카테고리 페이지가 아니면(첫 화면, 과제제출) 맨 위 자물쇠 버튼만 씁니다.
  var CFG = window.SITE_CONFIG || {};
  var URL_ = CFG.scriptUrl || "";
  var GH = CFG.github || null;
  var GH_API = (GH && GH.api) || "https://api.github.com";
  var SPACE = HAS ? root.dataset.space : "";
  var LOCKED = HAS && root.dataset.mode === "locked";
  var FIRST_FOLDER = (HAS && root.dataset.firstFolder) || "";
  var ITER = 400000;
  var MIN_LEN = 12;
  var MAX_FILE = 10 * 1024 * 1024;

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

  /* =====================================================================
     저장소 1: 구글 Apps Script (공개 카테고리)
     ===================================================================== */
  async function api(body) {
    var res = await fetch(URL_, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body)
    });
    return res.json();
  }
  var AS = {
    ready: function () { return !!URL_; },
    canEdit: function () { return !!A.token; },
    opened: function () { return true; },
    restore: async function () { var s = readStore("session", "ezsci-as"); if (s && s.t) A.token = s.t; },
    lock: function () { A.token = null; dropStore("session", "ezsci-as"); },
    load: async function () {
      var res = await api({ action: "spaceGet", space: SPACE });
      if (!res || !res.ok) throw new Error("fail");
      return res.exists ? normalize(res.data) : blank();
    },
    save: async function (data) {
      var res = await api({ action: "spaceSet", space: SPACE, token: A.token, data: data });
      if (!res || !res.ok) throw new Error(res && res.error === "auth" ? "auth" : "fail");
    },
    upload: async function (file, bytes) {
      var res = await api({ action: "fileUp", space: SPACE, token: A.token, name: file.name, mimeType: file.type, data: toB64(bytes) });
      if (!res || !res.ok) throw new Error(res && (res.error === "share" || res.error === "auth") ? res.error : "fail");
      return { id: res.id, url: res.url, name: file.name, size: file.size, type: file.type };
    },
    drop: function (ids) { ids.forEach(function (id) { api({ action: "fileDel", id: id, token: A.token }).catch(function () {}); }); },
    gate: async function (done, onCancel) {
      var meta = await api({ action: "authMeta" });
      if (!meta || !meta.ok) throw new Error("fail");
      var first = !meta.exists;
      var f = gateShell(first ? "관리 비밀번호 정하기" : "관리자 확인",
        first ? "공개 카테고리를 고칠 때 쓸 비밀번호를 정해 주세요." : "비밀번호를 입력하면 이 카테고리를 고칠 수 있습니다.");
      var a = input("password", nid("pw")), b = input("password", nid("pw"));
      f.body.appendChild(field(first ? "새 비밀번호" : "비밀번호", a, first ? MIN_LEN + "자 이상" : ""));
      if (first) f.body.appendChild(field("한 번 더 입력", b));
      f.finish(first ? "이 비밀번호로 정하기" : "열기", onCancel, async function (say) {
        if (first && a.value.length < MIN_LEN) return say("비밀번호를 " + MIN_LEN + "자 이상으로 정해 주세요.", "error");
        if (first && a.value !== b.value) return say("두 비밀번호가 서로 다릅니다.", "error");
        if (!a.value) return say("비밀번호를 입력해 주세요.", "error");
        say("확인하는 중입니다.");
        var salt = first ? crypto.getRandomValues(new Uint8Array(16)) : fromB64(meta.salt);
        var iter = first ? ITER : meta.iter;
        var d = await derive(a.value, salt, iter);
        var res = first
          ? await api({ action: "authCreate", salt: toB64(salt), iter: iter, token: d.token })
          : await api({ action: "authCheck", token: d.token });
        if (res && res.ok) { A.token = d.token; writeStore("session", "ezsci-as", { t: d.token }); done(); return true; }
        if (res && res.error === "auth") return say("비밀번호가 맞지 않습니다.", "error");
        if (res && res.error === "exists") return say("이미 비밀번호가 정해져 있습니다. 새로고침한 뒤 입력해 주세요.", "error");
        say("확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.", "error");
      });
    }
  };

  /* =====================================================================
     저장소 2: 깃허브 저장소의 data 브랜치 (잠긴 카테고리)
     - data/auth.json           : 비밀번호 확인용 값 (비밀번호 자체는 아닙니다)
     - data/space-이름.json      : 암호화된 내용
     - data/files/아이디.bin     : 암호화된 파일
     ===================================================================== */
  function ghUrl(path) { return GH_API + "/repos/" + GH.owner + "/" + GH.repo + (path ? "/contents/" + path : ""); }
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
      return fromB64((await openJson(auth.wrap, await importKey(d.raw))).k);
    } catch (e) { return null; }
  }
  function tokenHelp() {
    return "깃허브에서 만든 토큰(github_pat_...)을 붙여 넣습니다. 이 기기에는 비밀번호로 암호화해서 보관합니다.";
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
      A.gh = null; dropStore("local", "ezsci-gh-token");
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
      var f = gateShell(first ? "비밀번호 정하기" : "잠긴 공간입니다",
        first ? "잠긴 공간을 처음 여는 것입니다. 깃허브 토큰을 넣고, 앞으로 쓸 비밀번호를 정해 주세요. 잠긴 공간 세 곳이 같은 비밀번호를 씁니다."
              : "비밀번호를 입력하면 열립니다.", box);
      var tok = input("password", nid("tok"), "", "github_pat_...");
      var a = input("password", nid("pw")), b = input("password", nid("pw"));
      if (first) f.body.appendChild(field("깃허브 토큰", tok, tokenHelp()));
      f.body.appendChild(field(first ? "새 비밀번호" : "비밀번호", a, first ? MIN_LEN + "자 이상. 잊어버리면 내용을 되찾을 수 없습니다." : ""));
      if (first) f.body.appendChild(field("한 번 더 입력", b));
      if (!first && !hasLocal) f.body.appendChild(field("깃허브 토큰 (선택)", tok, "이 기기에서 글을 쓰거나 고치려면 넣어 주세요. 비워 두면 읽기만 할 수 있습니다."));

      f.finish(first ? "이 비밀번호로 잠그기" : "열기", onCancel || null, async function (say) {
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
          var record = { salt: toB64(salt), iter: ITER, wrap: await sealJson({ k: toB64(master) }, await importKey(d.raw)) };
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
        if (hasLocal) {
          try { useToken = (await openJson(readStore("local", "ezsci-gh-token"), k)).g || ""; } catch (e) { useToken = ""; }
          writeStore("session", "ezsci-gh", { k: toB64(opened), g: useToken });
        } else {
          if (token) {
            try { await ghCheckToken(token); useToken = token; }
            catch (e) { return say("토큰이 맞지 않습니다. 다시 확인하거나 비워 두고 열어 주세요.", "error"); }
          }
          await rememberGh(opened, useToken, k);
        }
        A.key = k; A.gh = useToken || null;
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
        var master = await unwrapMaster(JSON.parse(found.text), cur.value);
        if (!master) return say("지금 비밀번호가 맞지 않습니다.", "error");
        var salt = crypto.getRandomValues(new Uint8Array(16));
        var d = await derive(a.value, salt, ITER);
        var record = { salt: toB64(salt), iter: ITER, wrap: await sealJson({ k: toB64(master) }, await importKey(d.raw)) };
        try { await ghWrite("data/auth.json", toB64(utf8(JSON.stringify(record))), found.sha); }
        catch (e) { return say(explain(e), "error"); }
        done(); return true;
      });
    },

    // 열려 있는 상태에서 이 기기에 토큰을 등록합니다.
    tokenForm: function (done, onCancel) {
      var f = gateShell("이 기기에서 고치기", "글을 쓰거나 파일을 올리려면 깃허브 토큰이 필요합니다.");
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
        done(); return true;
      });
    }
  };

  var B = LOCKED ? GHS : AS;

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
  function lockNow() {
    B.lock(); S.note = "";
    paintLock();
    if (LOCKED) { S.data = null; start(); } else showView();
  }
  var ERRORS = {
    big: "파일이 10MB보다 큽니다. 용량을 줄이거나 드라이브 링크로 올려 주세요.",
    share: "파일을 공개 링크로 만들지 못했습니다. 구글 계정이 링크 공유를 막고 있을 수 있어요.",
    auth: "비밀번호 확인이 풀렸습니다. 잠그기를 누른 뒤 다시 열어 주세요.",
    token: "깃허브 토큰이 만료되었거나 맞지 않습니다. '이 기기에서 고치기'로 새 토큰을 등록해 주세요.",
    conflict: "다른 기기에서 먼저 내용이 바뀌었습니다. 쓰던 글을 복사해 두고 새로고침한 뒤 다시 저장해 주세요.",
    fail: "저장하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요."
  };
  function explain(e) {
    var code = e && e.message;
    if (code === "token" && LOCKED) GHS.forgetToken();
    return ERRORS[code] || ERRORS.fail;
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
        var bytes = await GHS.download(file);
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
    var canEdit = B.canEdit();
    var opened = LOCKED ? B.opened() : canEdit;
    if (canEdit) {
      var pick = document.createElement("input");
      pick.type = "file"; pick.id = nid("upload"); pick.hidden = true;
      pick.addEventListener("change", function () { if (pick.files && pick.files[0]) quickUpload(pick.files[0]); });
      var upBtn = btn("파일 올리기", "btn", function () { pick.click(); });
      var editBtn = btn("글 쓰기·고치기", "btn ghost", function () { S.note = ""; S.draft = clone(S.data); S.newFiles = []; showEdit(); });
      var lockBtn = btn("잠그기", "btn ghost", lockNow);
      upBtn.disabled = editBtn.disabled = lockBtn.disabled = S.busy;
      root.appendChild(toolbar(LOCKED ? "열림" : "관리 중", [upBtn, editBtn, lockBtn]));
      root.appendChild(pick);
    } else if (LOCKED) {
      root.appendChild(toolbar("읽기 전용", [
        btn("이 기기에서 고치기", "btn", function () { GHS.tokenForm(function () { S.note = "이제 이 기기에서 고칠 수 있습니다."; S.noteKind = "ok"; showView(); }, showView); }),
        btn("잠그기", "btn ghost", lockNow)
      ]));
    }
    root.appendChild(noteLine());

    if (!countItems(S.data)) {
      var e = el("div", "empty");
      e.appendChild(el("strong", null, "아직 올라온 자료가 없어요"));
      e.appendChild(document.createTextNode(canEdit ? "파일 올리기나 글 쓰기·고치기를 눌러 채워 보세요." : "준비되는 대로 여기에 올라옵니다."));
      root.appendChild(e);
    } else {
      S.data.folders.forEach(function (f) {
        if (!f.items.length && !opened) return;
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

    if (LOCKED && canEdit) {
      var pwFoot = el("div", "admin-entry");
      pwFoot.appendChild(btn("비밀번호 바꾸기", "btn ghost small", function () {
        GHS.passwordForm(function () { S.note = "비밀번호를 바꿨습니다. 다음부터 새 비밀번호로 여세요."; S.noteKind = "ok"; showView(); },
                         function () { S.note = ""; showView(); });
      }));
      root.appendChild(pwFoot);
    }
    if (!canEdit && !LOCKED && B.ready()) {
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
      var kept = fileIds(S.data);
      B.drop(S.newFiles.filter(function (id) { return kept.indexOf(id) < 0; }));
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

  async function uploadFile(file) {
    if (file.size > MAX_FILE) throw new Error("big");
    return B.upload(file, new Uint8Array(await file.arrayBuffer()));
  }
  function uploadError(e) {
    var text = explain(e);
    return text === ERRORS.fail ? "파일을 올리지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요." : text;
  }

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
      await B.save(data);
      S.data = data; S.note = "파일을 올렸습니다. 제목이나 폴더는 글 쓰기·고치기에서 바꿀 수 있습니다."; S.noteKind = "ok";
    } catch (e) {
      if (meta && B.canEdit()) B.drop([meta.id]);
      S.note = uploadError(e); S.noteKind = "error";
    }
    S.busy = false; showView();
  }

  async function save() {
    if (S.busy) return;
    S.busy = true; S.note = "저장하는 중입니다."; S.noteKind = ""; showEdit();
    try {
      var data = normalize(S.draft);
      await B.save(data);
      var keep = fileIds(data);
      B.drop(fileIds(S.data).concat(S.newFiles).filter(function (id, i, all) { return keep.indexOf(id) < 0 && all.indexOf(id) === i; }));
      S.busy = false; S.newFiles = []; S.data = data; S.note = "저장했습니다."; S.noteKind = "ok";
      showView(); return;
    } catch (e) {
      S.busy = false; S.note = explain(e); S.noteKind = "error";
      if (!B.canEdit()) { S.note += " 쓰던 내용은 이 화면에 그대로 있습니다."; }
    }
    showEdit();
  }

  async function enter() {
    message("불러오는 중입니다", "잠시만 기다려 주세요.");
    try {
      S.data = await B.load();
      showView();
      paintLock();
    } catch (e) {
      if (e && e.message === "auth" && LOCKED) { B.lock(); start(); return; }
      message("내용을 불러오지 못했어요", "인터넷 연결을 확인하고 새로고침해 주세요.");
    }
  }

  /* ---------- 맨 위 자물쇠 버튼: 어느 화면에서든 한 번 열면 잠긴 카테고리 세 곳이 모두 열립니다 ---------- */
  var lockBtn = document.getElementById("site-lock");
  var ICON_LOCKED = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>';
  var ICON_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 7.6-1.7"/></svg>';
  function paintLock() {
    if (!lockBtn || !GHS.ready() || !(window.crypto && crypto.subtle)) return;
    var open = GHS.opened();
    lockBtn.hidden = false;
    lockBtn.innerHTML = open ? ICON_OPEN : ICON_LOCKED;
    lockBtn.appendChild(el("span", null, open ? "잠그기" : "열기"));
    lockBtn.setAttribute("aria-label", open ? "잠긴 공간 잠그기" : "잠긴 공간 열기");
    lockBtn.classList.toggle("open", open);
  }
  function openLockDialog() {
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
    GHS.gate(function () { close(); paintLock(); }, close, box).then(function () {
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
      if (LOCKED) { S.data = null; S.note = ""; start(); }
      return;
    }
    if (LOCKED) { var first = root.querySelector("input"); if (first) first.focus(); return; }
    openLockDialog();
  });

  async function start() {
    if (GHS.ready() && window.crypto && crypto.subtle) await GHS.restore();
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

  start();
})();
