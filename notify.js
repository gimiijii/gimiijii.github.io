/* 업무 일지 알림: 정한 시간에 오늘 남은 할 일을 폰 알림으로 띄웁니다.
   깃허브 예약 작업(tools/remind.mjs)이 내용 없는 신호를 보내면, 폰의 sw.js 가 업무 일지를 읽어 알림을 만듭니다. */
(function () {
  "use strict";
  var GH = (window.SITE_CONFIG || {}).github;
  if (!GH) return;
  var DIR = "data/push/", ID = "ezsci-push-id";
  var IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var PHONE = IOS || /Android/.test(navigator.userAgent);
  var APP = navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
  var EC = { name: "ECDH", namedCurve: "P-256" };
  var shown = false, panel = null, pub = null, state = null, made = "";

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; }
  function b64(bytes) { var s = ""; new Uint8Array(bytes).forEach(function (c) { s += String.fromCharCode(c); }); return btoa(s); }
  function url64(bytes) { return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
  function un64(t) { return Uint8Array.from(atob(t.replace(/-/g, "+").replace(/_/g, "/")), function (c) { return c.charCodeAt(0); }); }
  function utf8(t) { return new TextEncoder().encode(t); }
  function mine() { try { return JSON.parse(localStorage.getItem(ID) || "null"); } catch (e) { return null; } }
  function keep(v) { try { if (v) localStorage.setItem(ID, JSON.stringify(v)); else localStorage.removeItem(ID); } catch (e) {} }
  // 알림을 만들 때 쓸 열쇠를 sw.js 와 함께 쓰는 곳에 둡니다. 밖으로 꺼낼 수 없는, 읽기 전용 열쇠입니다.
  function vault(write) {
    return new Promise(function (ok, no) {
      var r = indexedDB.open("ezsci-notify", 1);
      r.onupgradeneeded = function () { r.result.createObjectStore("k"); };
      r.onerror = function () { no(r.error); };
      r.onsuccess = function () {
        var t = r.result.transaction("k", "readwrite");
        write(t.objectStore("k"));
        t.oncomplete = function () { r.result.close(); ok(); };
        t.onerror = function () { no(t.error); };
      };
    });
  }

  /* ---------- 컴퓨터에서 한 번: 보내기 열쇠 만들기 ---------- */
  async function makeKey() {
    var v = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    var b = await crypto.subtle.generateKey(EC, true, ["deriveBits"]);
    var secret = { v: await crypto.subtle.exportKey("jwk", v.privateKey), b: await crypto.subtle.exportKey("jwk", b.privateKey) };
    var open = { v: url64(await crypto.subtle.exportKey("raw", v.publicKey)), b: b64(await crypto.subtle.exportKey("raw", b.publicKey)) };
    await window.EZSPACE.writePlain(DIR + "public.json", open);
    pub = open;
    return b64(utf8(JSON.stringify(secret)));
  }

  /* ---------- 폰에서: 켜고 끄기 ---------- */
  async function sealFor(obj) {
    var pair = await crypto.subtle.generateKey(EC, true, ["deriveBits"]);
    var bits = await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", un64(pub.b), EC, false, []) }, pair.privateKey, 256);
    var key = await crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", bits), "AES-GCM", false, ["encrypt"]);
    var iv = crypto.getRandomValues(new Uint8Array(12));
    return { e: b64(await crypto.subtle.exportKey("raw", pair.publicKey)), iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, utf8(JSON.stringify(obj)))) };
  }
  async function turnOn(time) {
    if (await Notification.requestPermission() !== "granted") throw new Error("denied");
    var reg = await navigator.serviceWorker.ready;
    var sub = await reg.pushManager.getSubscription();
    var old = mine();
    if (sub && !(old && old.key === pub.v)) { await sub.unsubscribe(); sub = null; }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: un64(pub.v) });
    var key = await window.EZSPACE.readerKey();
    await vault(function (s) {
      s.put(key, "key");
      s.put({ owner: GH.owner, repo: GH.repo, branch: GH.branch }, "gh");
    });
    var id = old && old.id || Array.from(crypto.getRandomValues(new Uint8Array(8)), function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
    await window.EZSPACE.writePlain(DIR + "sub-" + id + ".json", await sealFor({ time: time, since: Date.now(), sub: sub.toJSON() }));
    keep({ id: id, time: time, key: pub.v, end: sub.endpoint });
  }
  async function turnOff() {
    var m = mine();
    if (m) await window.EZSPACE.remove(DIR + "sub-" + m.id + ".json");
    keep(null);
    await vault(function (s) { s.clear(); });
    var reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  }

  /* ---------- 화면 ---------- */
  function say(text, bad) { var p = panel && panel.querySelector(".nt-say"); if (p) { p.textContent = text; p.classList.toggle("bad", !!bad); } }
  function reason(e) {
    var m = e && e.message;
    return m === "denied" ? "알림이 허용되지 않았어요. 아이폰 설정 → 알림 → 업무 일지에서 알림을 허용해 주세요."
      : m === "token" ? "저장 권한이 없어요. 다시 로그인해 주세요." : "안 됐어요. 인터넷을 확인하고 다시 눌러 주세요. (" + (e && e.name || "") + " " + (m || "") + ")";
  }
  function act(label, cls, fn) {
    var b = el("button", "btn small " + (cls || ""), label);
    b.type = "button";
    b.addEventListener("click", async function () {
      b.disabled = true;
      try { await fn(); } catch (e) { say(reason(e), true); }
      b.disabled = false;
    });
    return b;
  }
  function row() { var r = el("div", "nt-row"); Array.prototype.forEach.call(arguments, function (x) { r.appendChild(x); }); return r; }
  function steps(list) { var ol = el("ol", "nt-steps"); list.forEach(function (x) { var li = el("li"); (Array.isArray(x) ? x : [x]).forEach(function (y) { li.appendChild(typeof y === "string" ? document.createTextNode(y) : y); }); ol.appendChild(li); }); return ol; }
  async function load() {
    pub = ((await window.EZSPACE.readPlain(DIR + "public.json")) || {}).data || null;
    state = ((await window.EZSPACE.readPlain(DIR + "state.json")) || {}).data || {};
  }
  function linked() { return !!(pub && state && state.ready === pub.v); }

  function paint() {
    if (!panel) return;
    panel.textContent = "";
    panel.appendChild(el("h3", null, "할 일 알림"));
    if (PHONE) phone(); else computer();
    panel.appendChild(el("p", "nt-say"));
  }
  function computer() {
    if (!window.EZSPACE.canEdit()) { panel.appendChild(el("p", null, "다시 로그인하면 설정할 수 있어요.")); return; }
    if (linked() && !made) {
      panel.appendChild(el("p", null, "컴퓨터에서 할 일은 끝났어요. 이제 아이폰에서 켜면 됩니다."));
      panel.appendChild(steps(["아이폰 사파리에서 업무 일지를 열고, 공유 단추 → '홈 화면에 추가'를 누르세요.", "홈 화면에 생긴 '업무 일지' 아이콘으로 열고 비밀번호를 넣으세요.", "위쪽 '알림'을 누르고 시간을 고른 뒤 '알림 켜기'를 누르세요."]));
      return;
    }
    panel.appendChild(el("p", null, "처음 한 번만 하면 됩니다. 알림을 보내는 데 쓰는 열쇠를 깃허브에 넣는 일이에요."));
    var name = el("code", null, "PUSH_KEY");
    var link = el("a", null, "깃허브 열쇠 넣는 곳 열기");
    link.href = "https://github.com/" + GH.owner + "/" + GH.repo + "/settings/secrets/actions/new";
    link.target = "_blank"; link.rel = "noopener";
    panel.appendChild(steps([
      [act(made ? "열쇠 다시 복사" : pub ? "열쇠 새로 만들고 복사" : "열쇠 만들고 복사", "", async function () {
        var first = !made;
        if (first) made = await makeKey();
        await navigator.clipboard.writeText(made);
        if (first) paint();
        say("복사했어요. 열쇠는 다른 곳에 붙여 넣지 말고, 채팅에도 보내지 마세요.");
      })],
      [link, " (깃허브 로그인이 필요할 수 있어요)"],
      ["Name 칸에 ", name, " 라고 적고, Secret 칸에 붙여 넣은 뒤 'Add secret'을 누르세요."],
      "이 화면에서 '연결 확인'을 눌러 보세요. 확인되기까지 15분에서 30분쯤 걸릴 수 있어요."
    ]));
    panel.appendChild(row(act("연결 확인", "ghost", async function () {
      await load();
      if (linked()) { made = ""; paint(); say("연결됐어요."); } else say("아직이에요. 붙여 넣은 뒤 15분에서 30분쯤 지나서 다시 눌러 주세요.");
    })));
  }
  function phone() {
    if (!window.EZSPACE.canEdit()) { panel.appendChild(el("p", null, "다시 로그인하면 설정할 수 있어요.")); return; }
    if (IOS && !APP) {
      panel.appendChild(el("p", null, "아이폰은 홈 화면에 추가한 아이콘으로 열었을 때만 알림을 켤 수 있어요."));
      panel.appendChild(steps(["사파리 아래쪽(또는 위쪽) 공유 단추를 누르고 '홈 화면에 추가'를 고르세요.", "홈 화면의 '업무 일지' 아이콘으로 열고 비밀번호를 넣으세요.", "다시 여기 '알림'을 누르세요."]));
      return;
    }
    if (!("PushManager" in window) || !("Notification" in window)) { panel.appendChild(el("p", null, "이 폰에서는 알림을 쓸 수 없어요. iOS 16.4 이상으로 업데이트해 주세요.")); return; }
    if (!pub) { panel.appendChild(el("p", null, "먼저 컴퓨터에서 업무 일지의 '알림'을 눌러 열쇠를 한 번 넣어 주세요.")); return; }
    var m = mine(), on = !!(m && m.key === pub.v && Notification.permission === "granted");
    panel.appendChild(el("p", null, on ? "매일 " + m.time + "쯤 오늘 남은 할 일을 알려 드려요. 30분 넘게 늦을 때도 있어요." : "정한 시간쯤 오늘 남은 큰 할 일이 알림으로 떠요. 잠금 화면에도 글자가 보입니다."));
    var time = el("input", "att-pick");
    time.type = "time"; time.value = m && m.time || "08:30"; time.min = "06:00"; time.max = "22:30";
    time.setAttribute("aria-label", "알림 시간");
    var r = row(time, act(on ? "시간 바꾸기" : "알림 켜기", "", async function () {
      if (!time.value || time.value < "06:00" || time.value > "22:30") { say("오전 6시부터 밤 10시 30분 사이로 골라 주세요.", true); return; }
      await turnOn(time.value);
      paint();
      say("켰어요. '지금 시험해 보기'를 눌러 어떻게 뜨는지 보세요.");
    }));
    panel.appendChild(r);
    if (on) panel.appendChild(row(act("지금 시험해 보기", "ghost", async function () {
      (await navigator.serviceWorker.ready).active.postMessage("todo");
      say("알림을 띄웠어요. 안 보이면 아이폰 설정 → 알림 → 업무 일지를 확인해 주세요.");
    }), act("알림 끄기", "ghost", async function () { await turnOff(); paint(); say("껐어요."); })));
    if (!linked()) panel.appendChild(el("p", "nt-note", "깃허브 연결이 아직 확인되지 않았어요. 컴퓨터에서 열쇠를 넣고 30분쯤 지났는데도 이 글이 보이면 정한 시간에 알림이 오지 않습니다."));
    var last = on && state && state.sent && state.sent[m.id.slice(0, 8)];
    if (last) panel.appendChild(el("p", "nt-note", "마지막으로 보낸 알림: " + last.slot + (last.code >= 200 && last.code < 300 ? "" : " (실패 " + last.code + " — '시간 바꾸기'를 한 번 눌러 주세요)")));
  }

  // 폰이 알림 주소를 바꿨으면 열 때 조용히 다시 등록합니다.
  var checked = false;
  async function resync() {
    var m = mine();
    if (checked || !m || !PHONE || !window.EZSPACE.canEdit() || !("PushManager" in window) || Notification.permission !== "granted") return;
    checked = true;
    try {
      var s = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (s && s.endpoint === m.end) return;
      await load();
      if (pub && pub.v === m.key) await turnOn(m.time);
    } catch (e) {}
  }

  window.EZNOTIFY = {
    // 업무 일지가 화면을 그릴 때마다 위쪽 줄에 단추를 답니다.
    mount: function (bar, before) {
      var b = el("button", "btn ghost small", "알림");
      b.type = "button";
      b.setAttribute("aria-expanded", String(shown));
      panel = el("div", "nt-panel");
      panel.hidden = !shown;
      if (shown) paint();
      b.addEventListener("click", async function () {
        shown = !shown;
        b.setAttribute("aria-expanded", String(shown));
        panel.hidden = !shown;
        window.dispatchEvent(new Event("resize"));
        if (!shown) return;
        panel.textContent = "불러오는 중입니다…";
        try { await load(); paint(); } catch (e) { panel.textContent = "불러오지 못했어요. 인터넷을 확인해 주세요."; }
        window.dispatchEvent(new Event("resize"));
      });
      bar.insertBefore(b, before);
      resync();
      return panel;
    }
  };
})();
