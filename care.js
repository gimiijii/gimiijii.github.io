/* 예지의 자기관리: 운동 · 읽은 책 · 가지고 싶은 것
   내용은 잠긴 카테고리와 같은 비밀번호 열쇠로 암호화해서 data/care.json 에, 사진은 data/care/아이디.json 에 저장합니다.
   애플워치·아이폰 운동은 ① 단축어가 care.html#w=... 주소로 보내거나 ② 건강 앱에서 내보낸 zip 파일을 골라서 가져옵니다.
   # 뒤의 글은 인터넷으로 나가지 않고 이 기기 안에서만 읽힙니다. */
(function () {
  "use strict";
  var box = document.getElementById("care");
  if (!box) return;
  var space = document.getElementById("space");
  var waitEl = document.getElementById("care-wait");
  var PATH = "data/care.json", WAIT = "ezsci-care-wait";
  var DAYS = ["일", "월", "화", "수", "목", "금", "토"];
  var TABS = [["ex", "운동"], ["books", "책"], ["wish", "가지고 싶은 것"]];

  // { ex:[{id, at:"YYYY-MM-DDTHH:MM", nt:1(시각 없이 날짜만), kind, min, kcal, km, memo, src}], books:[...], wish:[...], gone:[지운 가져온 운동의 at] }
  // books 에는 두 가지가 있습니다. 일정표에 적은 그날의 기록: {id, day, title, memo, end:1(다 읽음)} / 책 카드: {id, title, author, st, date, star, memo, pic}
  var D = null, sha = null, tab = "ex", month = iso(new Date()).slice(0, 7);
  var ops = [], pumping = false, state = ["", ""], statusEl = null, pics = {}, week = monday(iso(new Date())), exView = "week", bookView = "week", turn = 0, late = false, pend = {}, note = "", helpOpen = false, dlg = null;

  /* ---------- 작은 도구 ---------- */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function button(label, cls, fn, aria) {
    var b = el("button", cls, label);
    b.type = "button";
    if (aria) b.setAttribute("aria-label", aria);
    b.addEventListener("click", fn);
    return b;
  }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function iso(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function nowAt() { var d = new Date(); return iso(d) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function newId() { return Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(8)), function (b) { return (b < 16 ? "0" : "") + b.toString(16); }).join(""); }
  function dayName(s) { var p = s.split("-"); return DAYS[new Date(+p[0], +p[1] - 1, +p[2]).getDay()]; }
  function dayText(s) { var p = s.split("-"); return +p[1] + "월 " + +p[2] + "일 (" + dayName(s) + ")"; }
  function shift(s, n) { var p = s.split("-"); return iso(new Date(+p[0], +p[1] - 1, +p[2] + n)); }
  function monday(s) { var p = s.split("-"), d = new Date(+p[0], +p[1] - 1, +p[2]).getDay(); return shift(s, -((d + 6) % 7)); }
  function won(n) { return Number(n).toLocaleString("ko-KR") + "원"; }
  function minText(m) { m = Math.round(m || 0); return m < 60 ? m + "분" : Math.floor(m / 60) + "시간" + (m % 60 ? " " + (m % 60) + "분" : ""); }
  function kmText(k) { return (Math.round(k * 100) / 100) + "km"; }
  function canEdit() { return !!(window.EZSPACE && window.EZSPACE.canEdit()); }
  function safeUrl(u) { return /^https?:\/\//i.test(u || "") ? u : ""; }

  /* ---------- 저장: 바뀐 것만 차례로 적용하므로, 다른 기기에서 적은 것과 섞여도 사라지지 않습니다 ---------- */
  function normalize(d) {
    d = d || {};
    function arr(x) { return Array.isArray(x) ? x : []; }
    return Object.assign({}, d, { v: 1, ex: arr(d.ex), books: arr(d.books), wish: arr(d.wish), gone: arr(d.gone) });
  }
  // quiet: 일정표에 적는 중에는 화면을 새로 그리지 않아 글쓰기가 끊기지 않습니다
  function commit(fn, quiet) { fn(D); ops.push(fn); if (!quiet) render(); pump(); }
  function put(part, item, quiet) {
    commit(function (d) {
      var i = d[part].findIndex(function (x) { return x.id === item.id; });
      if (i >= 0) d[part][i] = item; else d[part].push(item);
    }, quiet);
  }
  function drop(part, item, quiet) {
    commit(function (d) {
      d[part] = d[part].filter(function (x) { return x.id !== item.id; });
      if (part === "ex" && item.src && d.gone.indexOf(item.at) < 0) d.gone.push(item.at);   // 다음에 가져올 때 되살아나지 않게
    }, quiet);
    if (item.pic) window.EZSPACE.removeSealed("data/care/" + item.pic + ".json").catch(function () {});
  }
  async function pump() {
    if (pumping || !ops.length) return;
    pumping = true;
    status("저장하는 중…", "");
    try {
      while (ops.length && D) {
        for (var tries = 0; ; tries++) {
          var n = ops.length;
          try { var next = await window.EZSPACE.writeSealed(PATH, D, sha); if (!D) return; sha = next; ops.splice(0, n); break; }
          catch (e) {
            if (!e || e.message !== "conflict" || tries > 3) throw e;
            var f = await window.EZSPACE.readSealed(PATH);
            if (!D) return;
            sha = f && f.sha;
            D = normalize(f && f.data);
            ops.forEach(function (fn) { fn(D); });
            if (writing()) late = true; else render();
          }
        }
      }
      var t = new Date();
      status("저장됨 " + pad(t.getHours()) + ":" + pad(t.getMinutes()), "ok");
    } catch (e) {
      status(e && e.message === "token" ? "저장 권한이 없어요. 다시 로그인해 주세요." : "저장하지 못했어요. 인터넷을 확인해 주세요.", "error");
    } finally { pumping = false; }
  }
  function status(text, kind) {
    state = [text, kind];
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = "dy-status" + (kind ? " " + kind : "");
    if (kind === "error") statusEl.appendChild(button("다시 저장", "btn ghost small", pump));
  }
  function writing() { return Object.keys(pend).length > 0 || !!(document.activeElement && document.activeElement.closest && document.activeElement.closest(".cr-line")); }
  function flushLines() { Object.keys(pend).forEach(function (k) { pend[k](); }); }
  document.addEventListener("focusout", function () { setTimeout(function () { if (late && D && !writing()) { late = false; render(); } }, 0); });
  document.addEventListener("visibilitychange", function () { if (document.hidden) flushLines(); });
  window.addEventListener("beforeunload", function (e) { flushLines(); if (ops.length || (dlg && dlg.dirty)) { e.preventDefault(); e.returnValue = ""; } });

  /* ---------- 사진: 줄여서 암호화해 따로 둡니다 ---------- */
  async function shrink(file) {
    var url = URL.createObjectURL(file);
    try {
      var img = new Image();
      await new Promise(function (ok, no) { img.onload = ok; img.onerror = no; img.src = url; });
      var k = Math.min(1, 720 / Math.max(img.naturalWidth, img.naturalHeight));
      var c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      var g = c.getContext("2d");
      g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.82);
    } finally { URL.revokeObjectURL(url); }
  }
  function picture(id, alt) {
    var img = el("img", "cr-pic");
    img.alt = alt || "";
    if (!pics[id]) pics[id] = window.EZSPACE.readSealed("data/care/" + id + ".json").then(function (f) {
      if (!f || !/^data:image\/jpeg;base64,/.test(f.data.src)) throw new Error("fail");
      return f.data.src;
    });
    pics[id].then(function (src) { img.src = src; }).catch(function () { delete pics[id]; img.replaceWith(el("span", "cr-nopic", "사진을 못 불러왔어요")); });
    return img;
  }

  /* ---------- 운동 글 읽기 ---------- */
  var KINDS = {
    walking: "걷기", running: "달리기", cycling: "자전거", hiking: "등산", yoga: "요가", pilates: "필라테스", swimming: "수영",
    traditionalstrengthtraining: "근력 운동", functionalstrengthtraining: "근력 운동", coretraining: "코어 운동",
    highintensityintervaltraining: "인터벌 운동", elliptical: "일립티컬", rowing: "로잉", stairclimbing: "계단 오르기", stairs: "계단 오르기", stairstepper: "스텝퍼",
    dance: "댄스", cardiodance: "댄스", socialdance: "댄스", cooldown: "마무리 운동", jumprope: "줄넘기", badminton: "배드민턴", tennis: "테니스",
    tabletennis: "탁구", bowling: "볼링", climbing: "클라이밍", golf: "골프", boxing: "복싱", kickboxing: "킥복싱", barre: "바레",
    flexibility: "스트레칭", mindandbody: "명상·호흡", mixedcardio: "유산소", crosstraining: "크로스 트레이닝", soccer: "축구", basketball: "농구",
    volleyball: "배구", baseball: "야구", skatingsports: "스케이트", downhillskiing: "스키", snowboarding: "스노보드", taichi: "태극권", other: "기타 운동"
  };
  function kindName(raw) {
    var s = String(raw || "").trim().replace(/^HKWorkoutActivityType/, "");
    var k = s.toLowerCase().replace(/[^a-z]/g, "");
    if (!k) return s || "운동";
    return KINDS[k] || KINDS[k.replace(/^(outdoor|indoor|poolswim|openwater)/, "")] ||
      { walk: "걷기", run: "달리기", cycle: "자전거", swim: "수영", poolswim: "수영", openwaterswim: "수영", row: "로잉", hike: "등산", strengthtraining: "근력 운동" }[k.replace(/^(outdoor|indoor)/, "")] ||
      s.replace(/([a-z])([A-Z])/g, "$1 $2").slice(0, 40);
  }
  function num(s) { var m = String(s || "").replace(/,/g, "").match(/\d+(\.\d+)?/); return m ? parseFloat(m[0]) : 0; }
  function readMinutes(s) {
    s = String(s || "").trim();
    var c = s.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?/);
    if (c) return c[3] !== undefined ? +c[1] * 60 + +c[2] + +c[3] / 60 : +c[1] + +c[2] / 60;
    var h = s.match(/([\d.]+)\s*(시간|h)/i), m = s.match(/([\d.]+)\s*(분|m)/i), x = s.match(/([\d.,]+)\s*(초|s)/i);
    if (h || m || x) return (h ? +h[1] * 60 : 0) + (m ? +m[1] : 0) + (x ? num(x[1]) / 60 : 0);
    var n = num(s);
    return n >= 300 ? n / 60 : n;   // 단위가 없고 큰 수면 초로 봅니다
  }
  function readKm(s) {
    var n = num(s);
    if (/km|킬로/i.test(s)) return n;
    if (/mi|마일/i.test(s)) return n * 1.609344;
    if (/\d\s*(m|미터)/i.test(s) || n > 200) return n / 1000;
    return n;
  }
  function readKcal(s) { var n = num(s); return /kj/i.test(s) ? n / 4.184 : n; }
  // 2026-12-30T09:06:00+09:00, 2026-12-30 09:06, 2026. 12. 30. 오전 9:06, 2026년 12월 30일 오후 1:05
  function readAt(s) {
    s = String(s || "").trim();
    var z = s.match(/^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d)?)(?:\.\d+)?\s*(Z|[+-]\d\d:?\d\d)$/);
    if (z) {
      var off = z[3] === "Z" ? "Z" : z[3].replace(/^(...):?(..)$/, "$1:$2"), d = new Date(z[1] + "T" + z[2] + off);
      if (!isNaN(d)) return iso(d) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes());
    }
    var m = s.match(/(\d{4})\D{1,3}(\d{1,2})\D{1,3}(\d{1,2})/);
    if (!m) { var g = new Date(s.replace(/\bat\b/, "")); return /[a-z]{3}/i.test(s) && !isNaN(g) ? iso(g) + "T" + pad(g.getHours()) + ":" + pad(g.getMinutes()) : ""; }
    if (+m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31) return "";
    var rest = s.slice(m.index + m[0].length), t = rest.match(/(\d{1,2}):(\d\d)/), h = t ? +t[1] : 0;
    if (t && /오후|pm/i.test(rest) && h < 12) h += 12;
    if (t && /오전|am/i.test(rest) && h === 12) h = 0;
    return m[1] + "-" + pad(+m[2]) + "-" + pad(+m[3]) + "T" + pad(h) + ":" + (t ? t[2] : "00");
  }
  // 한 줄에 운동 하나: 시작|종류|시간|칼로리|거리
  function parseLines(text) {
    return String(text).split(/\r?\n/).map(function (line) {
      var p = line.split("|").map(function (x) { return x.trim(); }), at = readAt(p[0]);
      return p.length >= 3 && at ? workout(at, p[1], readMinutes(p[2]), readKcal(p[3]), readKm(p[4])) : null;
    }).filter(Boolean);
  }
  function workout(at, kind, min, kcal, km) {
    var o = { at: at, kind: kindName(kind), min: Math.round(min), src: "apple" };
    if (kcal >= 1) o.kcal = Math.round(kcal);
    if (km >= 0.01) o.km = Math.round(km * 100) / 100;
    return o;
  }
  function stamp(at) { return new Date(at).getTime(); }
  // 시작 시각이 2분 안으로 같으면 같은 운동으로 보고 두 번 넣지 않습니다.
  function fresh(list, d) {
    var seen = {};
    function mark(at) { var m = Math.round(stamp(at) / 60000); for (var i = -2; i <= 2; i++) seen[m + i] = 1; }
    d.ex.forEach(function (x) { if (!x.nt) mark(x.at); });
    d.gone.forEach(mark);
    return list.filter(function (x) {
      if (seen[Math.round(stamp(x.at) / 60000)]) return false;
      mark(x.at); return true;
    });
  }
  function addWorkouts(list, quiet) {
    var add = fresh(list, D);
    if (add.length) {
      add.forEach(function (x) { x.id = newId(); });
      var newest = add.reduce(function (a, x) { return x.at > a ? x.at : a; }, "");
      month = newest.slice(0, 7); week = monday(newest.slice(0, 10));
      tab = "ex";
      note = "운동 " + add.length + "개를 새로 넣었어요." + (add.length < list.length ? " 이미 있던 " + (list.length - add.length) + "개는 건너뛰었어요." : "");
      commit(function (d) {
        fresh(add, d).forEach(function (x) {
          // 같은 날 같은 운동을 손으로 먼저 적어 두었으면 두 줄로 만들지 않고 그 줄을 채웁니다
          var i = d.ex.findIndex(function (y) { return y.nt && y.kind === x.kind && y.at.slice(0, 10) === x.at.slice(0, 10); });
          if (i < 0) { d.ex.push(x); return; }
          var y = Object.assign({}, d.ex[i], x, { id: d.ex[i].id }); delete y.nt; d.ex[i] = y;
        });
      });
    } else {
      note = list.length ? "보낸 운동은 이미 모두 들어 있어요." : (quiet ? "" : "읽을 수 있는 운동이 없었어요.");
      render();
    }
  }

  /* ---------- 단축어가 보낸 운동: 로그인 전이면 이 기기에 잠깐 두었다가 로그인하면 저장합니다 ---------- */
  function takeHash() {
    if (!/^#w=/.test(location.hash)) return;
    var raw = location.hash.slice(3), text = raw;
    try { text = decodeURIComponent(raw.replace(/\+/g, "%20")); if (/%[0-9A-F]{2}/i.test(text)) text = decodeURIComponent(text); } catch (e) {}
    history.replaceState(null, "", location.pathname + location.search);
    var list = parseLines(text);
    if (!list.length) { note = "단축어가 보낸 글을 읽지 못했어요: " + text.slice(0, 120); if (D) { tab = "ex"; render(); } else paintWait(note); return; }
    try { localStorage.setItem(WAIT, JSON.stringify(waiting().concat(list).slice(-500))); } catch (e) {}
    if (D) takeWaiting(); else paintWait();
  }
  function waiting() { try { var w = JSON.parse(localStorage.getItem(WAIT) || "[]"); return Array.isArray(w) ? w : []; } catch (e) { return []; } }
  function takeWaiting() {
    var w = waiting();
    if (!w.length || !canEdit()) return;
    try { localStorage.removeItem(WAIT); } catch (e) {}
    addWorkouts(w);
  }
  function paintWait(text) {
    var n = waiting().length;
    waitEl.hidden = !(text || n);
    waitEl.textContent = text || "애플워치 운동 " + n + "개를 받아 두었어요. 로그인하면 저장돼요.";
  }
  window.addEventListener("hashchange", takeHash);

  /* ---------- 건강 앱에서 내보낸 zip(또는 xml) 읽기: 파일은 밖으로 나가지 않고 이 기기에서만 읽습니다 ---------- */
  async function openXml(file) {
    if (/\.xml$/i.test(file.name)) return file.stream();
    var tailAt = Math.max(0, file.size - 66000), tail = new DataView(await file.slice(tailAt).arrayBuffer()), i = tail.byteLength - 22;
    while (i >= 0 && tail.getUint32(i, true) !== 0x06054b50) i--;
    if (i < 0) throw new Error("zip");
    var size = tail.getUint32(i + 12, true), at = tail.getUint32(i + 16, true);
    if (at === 0xffffffff) {   // 4GB가 넘는 zip
      var j = i - 20;
      if (j < 0 || tail.getUint32(j, true) !== 0x07064b50) throw new Error("zip");
      var e64 = new DataView(await file.slice(Number(tail.getBigUint64(j + 8, true))).slice(0, 56).arrayBuffer());
      size = Number(e64.getBigUint64(40, true)); at = Number(e64.getBigUint64(48, true));
    }
    var c = new DataView(await file.slice(at, at + size).arrayBuffer()), p = 0, best = null;
    while (p + 46 <= c.byteLength && c.getUint32(p, true) === 0x02014b50) {
      var nl = c.getUint16(p + 28, true), xl = c.getUint16(p + 30, true), cl = c.getUint16(p + 32, true);
      var name = new TextDecoder().decode(new Uint8Array(c.buffer, p + 46, nl));
      var it = { method: c.getUint16(p + 10, true), comp: c.getUint32(p + 20, true), full: c.getUint32(p + 24, true), at: c.getUint32(p + 42, true) };
      for (var x = p + 46 + nl, end = x + xl; x + 4 <= end; x += 4 + c.getUint16(x + 2, true)) {
        if (c.getUint16(x, true) !== 1) continue;
        var q = x + 4;
        if (it.full === 0xffffffff) { it.full = Number(c.getBigUint64(q, true)); q += 8; }
        if (it.comp === 0xffffffff) { it.comp = Number(c.getBigUint64(q, true)); q += 8; }
        if (it.at === 0xffffffff) it.at = Number(c.getBigUint64(q, true));
      }
      if (/\.xml$/i.test(name) && !/_cda\.xml$/i.test(name) && (!best || it.full > best.full)) best = it;
      p += 46 + nl + xl + cl;
    }
    if (!best) throw new Error("zip");
    var h = new DataView(await file.slice(best.at, best.at + 30).arrayBuffer());
    var from = best.at + 30 + h.getUint16(26, true) + h.getUint16(28, true), body = file.slice(from, from + best.comp).stream();
    if (best.method === 0) return body;
    if (!window.DecompressionStream) throw new Error("old");
    return body.pipeThrough(new DecompressionStream("deflate-raw"));
  }
  function readWorkout(xml) {
    var end = xml.indexOf(">"), head = xml.slice(0, end), km = 0, kcal = 0;
    function attr(s, n) { var m = s.match(new RegExp("\\s" + n + '="([^"]*)"')); return m ? m[1] : ""; }
    (xml.slice(end).match(/<WorkoutStatistics\s[^>]*>/g) || []).forEach(function (s) {
      var t = attr(s, "type"), v = attr(s, "sum") + " " + attr(s, "unit");
      if (/ActiveEnergyBurned$/.test(t)) kcal += readKcal(v);
      else if (/IdentifierDistance/.test(t)) km += readKm(v);
    });
    if (!km && attr(head, "totalDistance")) km = readKm(attr(head, "totalDistance") + " " + attr(head, "totalDistanceUnit"));
    if (!kcal && attr(head, "totalEnergyBurned")) kcal = readKcal(attr(head, "totalEnergyBurned") + " " + attr(head, "totalEnergyBurnedUnit"));
    var at = readAt(attr(head, "startDate")), u = attr(head, "durationUnit"), d = num(attr(head, "duration"));
    return at ? workout(at, attr(head, "workoutActivityType"), /^(s|sec)/.test(u) ? d / 60 : /^h/.test(u) ? d * 60 : d, kcal, km) : null;
  }
  async function readExport(file, onCount) {
    var r = (await openXml(file)).getReader(), dec = new TextDecoder(), buf = "", out = [], open = false, any = false, seen = 0, told = 0;
    for (;;) {
      var c = await r.read();
      buf += c.done ? dec.decode() : dec.decode(c.value, { stream: true });
      if (!any && buf.indexOf("<HealthData") >= 0) any = true;
      for (;;) {
        if (!open) {
          var s = buf.search(/<Workout\s/);
          if (s < 0) { buf = buf.slice(-12); break; }
          buf = buf.slice(s); open = true;
        }
        var g = buf.indexOf(">");
        if (g < 0) break;
        var e = buf[g - 1] === "/" ? g + 1 : buf.indexOf("</Workout>") + 10;
        if (e === 9) break;
        var w = readWorkout(buf.slice(0, e));
        if (w) out.push(w);
        buf = buf.slice(e); open = false;
      }
      if (c.done) break;
      seen += c.value.length;
      if (seen - told > 2e7) { told = seen; onCount(Math.round(seen / 1048576), out.length); }
    }
    if (!any) throw new Error("zip");
    return out;
  }
  async function importFile(file, say) {
    say("파일을 읽는 중입니다. 창을 닫지 마세요…");
    try {
      var list = await readExport(file, function (mb, n) { say("읽는 중… " + mb + "MB, 운동 " + n + "개 찾음"); });
      if (D) addWorkouts(list);
    } catch (e) {
      say(e && e.message === "old" ? "이 브라우저는 zip을 못 풀어요. 압축을 푼 뒤 '내보내기.xml' 파일을 골라 주세요."
        : "건강 앱에서 내보낸 파일이 아니거나 파일이 깨졌어요. '내보내기.zip'을 골라 주세요.");
    }
  }

  /* ---------- 적는 창 ---------- */
  // fields: [이름, 이름표, 종류, 도움말]
  function editor(part, title, item, fields, need) {
    var isNew = !item.id, draft = Object.assign({}, item), shot = null, back = el("div", "modal"), form = el("form", "modal-box cr-form");
    var card = el("div", "cr-card"), say = el("p", "dy-status error"), old = document.activeElement;
    function close() { back.remove(); document.removeEventListener("keydown", key); dlg = null; if (old && old.focus && old.isConnected) old.focus(); }
    function key(e) { if (e.key === "Escape" && !e.isComposing) tryClose(); }
    function tryClose() { if (!dlg.dirty || window.confirm("적던 내용을 버릴까요?")) close(); }
    dlg = { dirty: false, close: close };
    back.setAttribute("role", "dialog"); back.setAttribute("aria-modal", "true"); back.setAttribute("aria-label", title);
    card.appendChild(el("h2", null, title));
    fields.forEach(function (f) {
      var row = el("div", "cr-field"), lab = el("label", null, f[1]), inp, id = "cr-" + f[0];
      lab.htmlFor = id;
      if (f[2] === "star") {
        inp = el("div", "cr-stars"); lab = el("span", "cr-lab", f[1]);
        var paint = function () { Array.prototype.forEach.call(inp.children, function (b, i) { b.textContent = i < (draft.star || 0) ? "♥" : "♡"; b.setAttribute("aria-pressed", String(i < (draft.star || 0))); }); };
        [1, 2, 3, 4, 5].forEach(function (n) { inp.appendChild(button("♡", "", function () { draft.star = draft.star === n ? 0 : n; dlg.dirty = true; paint(); }, "하트 " + n + "개")); });
        paint();
      } else if (f[2] === "photo") {
        inp = el("div", "cr-photo");
        var file = el("input"); file.type = "file"; file.accept = "image/*"; file.id = id; file.hidden = true;
        var show = el("div");
        var pick = button("", "btn ghost small", function () { file.click(); });
        var off = button("사진 빼기", "btn ghost small", function () { shot = null; delete draft.pic; dlg.dirty = true; paintPic(); });
        var paintPic = function () {
          show.textContent = "";
          if (shot) { var im = el("img", "cr-pic"); im.src = shot; im.alt = "고른 사진"; show.appendChild(im); }
          else if (draft.pic) show.appendChild(picture(draft.pic, "지금 사진"));
          var has = !!(shot || draft.pic);
          pick.textContent = has ? "사진 바꾸기" : "사진 고르기"; off.hidden = !has;
        };
        file.addEventListener("change", async function () {
          if (!file.files[0]) return;
          try { shot = await shrink(file.files[0]); dlg && (dlg.dirty = true); say.textContent = ""; paintPic(); } catch (e) { say.textContent = "이 사진은 열 수 없어요. JPG나 PNG로 골라 주세요."; }
          file.value = "";
        });
        paintPic();
        [show, pick, off, file].forEach(function (n) { inp.appendChild(n); });
        lab = el("span", "cr-lab", f[1]);
      } else {
        inp = el(f[2] === "area" ? "textarea" : f[2] === "select" ? "select" : "input");
        inp.id = id;
        if (f[2] === "select") f[3].forEach(function (o) { var op = el("option", null, o[1]); op.value = o[0]; inp.appendChild(op); });
        else if (f[2] === "area") inp.rows = 3;
        else { inp.type = f[2] === "number" ? "text" : f[2]; if (f[2] === "number") inp.inputMode = "decimal"; }
        if (f[2] !== "select" && f[3]) inp.placeholder = f[3];
        if (f[4]) { var dl = el("datalist"); dl.id = id + "-list"; f[4].forEach(function (o) { var op = el("option"); op.value = o; dl.appendChild(op); }); inp.setAttribute("list", dl.id); row.appendChild(dl); }
        inp.value = draft[f[0]] === undefined ? "" : draft[f[0]];
        inp.addEventListener("input", function () {
          dlg.dirty = true;
          var v = inp.value;
          if (f[2] === "number") v = num(v);
          if (v === "" || v === 0) delete draft[f[0]]; else draft[f[0]] = v;
        });
      }
      row.insertBefore(lab, row.firstChild); row.appendChild(inp); card.appendChild(row);
    });
    card.appendChild(say);
    var foot = el("div", "cr-foot"), ok = el("button", "btn", "저장"); ok.type = "submit";
    foot.appendChild(ok); foot.appendChild(button("닫기", "btn ghost", tryClose));
    if (!isNew) {
      var del = button("삭제", "btn ghost danger", function () {
        if (del.dataset.sure) { close(); drop(part, item); return; }
        del.dataset.sure = "1"; del.textContent = "정말 삭제할까요?";
      });
      foot.appendChild(del);
    }
    card.appendChild(foot); form.appendChild(card); back.appendChild(form);
    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      if (ok.disabled) return;
      var miss = need(draft);
      if (miss) { say.textContent = miss; return; }
      if (shot) {
        ok.disabled = true; ok.textContent = "사진 올리는 중…"; say.textContent = "";
        try {
          var id = newId();
          await window.EZSPACE.writeSealed("data/care/" + id + ".json", { src: shot }, null);
          draft.pic = id; pics[id] = Promise.resolve(shot);
        } catch (err) { ok.disabled = false; ok.textContent = "저장"; say.textContent = "사진을 올리지 못했어요. 다시 눌러 주세요."; return; }
      }
      if (!D) return;
      if (item.pic && item.pic !== draft.pic) window.EZSPACE.removeSealed("data/care/" + item.pic + ".json").catch(function () {});
      if (!draft.id) draft.id = newId();
      if (back.isConnected) close();
      note = "";
      put(part, draft);
    });
    document.addEventListener("keydown", key);
    document.body.appendChild(back);
    if (isNew) { var first = card.querySelector("input:not([hidden]), textarea"); if (first && first.type !== "datetime-local") first.focus(); }
  }
  function editEx(x) {
    var names = D.ex.map(function (y) { return y.kind; }).concat(["걷기", "달리기", "필라테스", "요가", "근력 운동", "자전거", "등산", "수영"]);
    editor("ex", x ? "운동 고치기" : "운동 적기", x || { at: nowAt() }, [
      ["at", "언제", "datetime-local"], ["kind", "무슨 운동", "text", "예: 필라테스", names.filter(function (n, i) { return n && names.indexOf(n) === i; })],
      ["min", "몇 분", "number", "예: 50"], ["kcal", "칼로리 (kcal)", "number", "몰라도 돼요"], ["km", "거리 (km)", "number", "몰라도 돼요"], ["memo", "메모", "area", ""]
    ], function (d) {
      if (!d.at) return "언제 했는지 골라 주세요."; if (!String(d.kind || "").trim()) return "무슨 운동인지 적어 주세요."; if (!d.min) return "몇 분 했는지 적어 주세요.";
      d.at = d.at.slice(0, 16); if (d.at.slice(11) !== "12:00") delete d.nt; month = d.at.slice(0, 7);
    });
  }
  function sameBook(a, b) { function k(t) { return String(t || "").replace(/\s+/g, "").toLowerCase(); } return k(a) === k(b); }
  function editBook(x) {
    editor("books", x ? "책 고치기" : "책 추가", x || { st: "done", date: iso(new Date()) }, [
      ["title", "책 이름", "text", ""], ["author", "지은이", "text", ""], ["st", "상태", "select", [["done", "다 읽음"], ["now", "읽는 중"]]],
      ["date", "다 읽은 날 (읽는 중이면 시작한 날)", "date"], ["star", "마음에 든 정도", "star"], ["memo", "남기고 싶은 말", "area", ""], ["pic", "표지 사진", "photo"]
    ], function (d) {
      if (!String(d.title || "").trim()) return "책 이름을 적어 주세요.";
      d.title = d.title.trim();
      var from = x && x.title;
      if (from && from !== d.title) commit(function (all) { all.books = all.books.map(function (y) { return y.day && sameBook(y.title, from) ? Object.assign({}, y, { title: d.title }) : y; }); }, true);
    });
  }
  function editWish(x) {
    editor("wish", x ? "고치기" : "가지고 싶은 것 추가", x || {}, [
      ["title", "이름", "text", ""], ["price", "가격 (원)", "number", "예: 35000"], ["url", "링크", "url", "https://"], ["memo", "메모", "area", ""], ["pic", "사진", "photo"]
    ], function (d) {
      if (!String(d.title || "").trim()) return "이름을 적어 주세요.";
      if (d.url && !safeUrl(d.url)) return "링크는 https:// 로 시작해야 해요.";
      if (!d.on) d.on = iso(new Date());
    });
  }

  /* ---------- 화면 ---------- */
  function render() {
    if (!D) return;
    flushLines(); late = false;
    box.textContent = "";
    var bar = el("div", "dy-bar cr-bar"), sw = el("div", "dy-switch cr-switch");
    TABS.forEach(function (t) {
      var b = button(t[1], "", function () { flushLines(); tab = t[0]; note = ""; render(); });
      b.setAttribute("aria-pressed", String(tab === t[0]));
      sw.appendChild(b);
    });
    bar.appendChild(sw);
    statusEl = el("p", "dy-status"); statusEl.setAttribute("role", "status");
    bar.appendChild(statusEl);
    box.appendChild(bar);
    status(state[0], state[1]);
    if (note) { var n = el("p", "cr-note", note); n.setAttribute("role", "status"); box.appendChild(n); }
    ({ ex: showEx, books: showBooks, wish: showWish })[tab]();
  }
  function stat(label, value) { var d = el("div", "cr-stat"); d.appendChild(el("span", null, label)); d.appendChild(el("strong", null, value)); return d; }
  // 넘기는 단추와 주별·월별 같은 보기 단추가 있는 줄
  function pager(title, step, views, now, pick, extra) {
    var tools = el("div", "dy-bar cr-pager");
    if (step) {
      tools.appendChild(button("‹", "att-nav", function () { step(-1); }, "앞으로 넘기기"));
      tools.appendChild(el("h2", "dy-title", title));
      tools.appendChild(button("›", "att-nav", function () { step(1); }, "뒤로 넘기기"));
      tools.appendChild(button("오늘", "btn ghost small", function () { step(0); }));
    } else tools.appendChild(el("h2", "dy-title cr-title", title));
    var right = el("div", "cr-right"), sw = el("div", "dy-switch");
    (extra || []).forEach(function (b) { right.appendChild(b); });
    views.forEach(function (v) { var b = button(v[1], "", function () { flushLines(); note = ""; pick(v[0]); render(); }); b.setAttribute("aria-pressed", String(now === v[0])); sw.appendChild(b); });
    right.appendChild(sw); tools.appendChild(right); box.appendChild(tools);
  }
  function weekTitle() { var e = shift(week, 6), a = week.split("-"), b = e.split("-"); return +a[1] + "월 " + +a[2] + "일 ~ " + (a[1] === b[1] ? "" : +b[1] + "월 ") + +b[2] + "일"; }
  function stepWeek(n) {
    flushLines(); note = "";
    var to = n ? shift(week, 7 * n) : monday(iso(new Date()));
    turn = to > week ? 1 : to < week ? -1 : 0; week = to; month = shift(week, 3).slice(0, 7); render();
  }
  // 두 쪽 다이어리: 왼쪽 월~수, 오른쪽 목~일. day(날짜, 줄 목록)이 그날 칸을 채웁니다
  function planner(addName, fill) {
    var spread = el("div", "dy-spread cr-week" + (turn ? (turn > 0 ? " next" : " prev") : "")), now = iso(new Date()), x0 = null, y0 = 0;
    turn = 0;
    [[0, 3], [3, 7]].forEach(function (part, side) {
      if (side) { var rings = el("div", "dy-rings"); rings.setAttribute("aria-hidden", "true"); spread.appendChild(rings); }
      var page = el("div", "dy-page");
      for (var i = part[0]; i < part[1]; i++) (function (date) {
        var sec = el("section", "cr-day" + (date === now ? " today" : "")), top = el("div", "cr-day-top"), p = date.split("-"), w = dayName(date);
        var h = el("h3", w === "일" ? "sun" : w === "토" ? "sat" : "");
        h.appendChild(el("span", "cr-num", +p[2])); h.appendChild(document.createTextNode(w + "요일"));
        sec.setAttribute("aria-label", dayText(date));
        var ul = el("ul", "cr-lines"), add = fill(date, ul);
        top.appendChild(h);
        if (canEdit()) top.appendChild(button("+", "cr-add", function () { var li = add(); li.querySelector("input").focus(); }, dayText(date) + " " + addName + " 줄 추가"));
        sec.appendChild(top); sec.appendChild(ul); page.appendChild(sec);
      })(shift(week, i));
      spread.appendChild(page);
    });
    // 핸드폰에서는 옆으로 밀어서 넘깁니다
    spread.addEventListener("touchstart", function (e) { x0 = e.touches.length === 1 ? e.touches[0].clientX : null; y0 = e.touches[0].clientY; }, { passive: true });
    spread.addEventListener("touchend", function (e) {
      if (x0 === null) return;
      var dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) stepWeek(dx < 0 ? 1 : -1);
    }, { passive: true });
    box.appendChild(spread);
  }
  // 한 줄: read()는 칸의 글을 x에 옮기고, 적을 것이 있으면 true를 돌려줍니다. 적고 잠시 뒤나 칸을 나갈 때 저장합니다
  function line(ul, part, x, read, after) {
    var li = el("li", "cr-line" + (x.id ? " filled" : "")), timer = null, key = newId();
    function save(leaving) {
      clearTimeout(timer); delete pend[key];
      if (!D) return;
      if (read()) {
        if (!x.id) x.id = newId();
        li.classList.add("filled");
        put(part, Object.assign({}, x), true);
      } else if (x.id && leaving) { drop(part, x, true); delete x.id; li.classList.remove("filled"); }
      if (after) after();
    }
    li.later = function () { clearTimeout(timer); pend[key] = function () { save(true); }; timer = setTimeout(function () { save(false); }, 1200); };
    li.input = function (cls, value, tip, aria) {
      var i = el("input", cls); i.type = "text"; i.value = value; i.placeholder = tip; i.disabled = !canEdit(); i.setAttribute("aria-label", aria); i.autocomplete = "off";
      i.addEventListener("input", li.later);
      i.addEventListener("blur", function () { setTimeout(function () { if (!li.contains(document.activeElement) && (pend[key] || (x.id && !read()))) save(true); }, 0); });
      i.addEventListener("keydown", function (e) {
        if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        var all = Array.prototype.slice.call(box.querySelectorAll(".cr-week .cr-line input[type=text]")), to = all[all.indexOf(i) + 1];
        if (to) to.focus();
      });
      li.appendChild(i); return i;
    };
    li.end = function () {
      if (canEdit()) li.appendChild(button("×", "dy-x", function () {
        clearTimeout(timer); delete pend[key];
        if (x.id) drop(part, x, true);
        li.remove(); if (after) after();
      }, "이 줄 지우기"));
      ul.appendChild(li); return li;
    };
    return li;
  }
  function options(id, names) {
    var dl = el("datalist"); dl.id = id;
    names.filter(function (n, i) { return n && names.indexOf(n) === i; }).forEach(function (n) { var o = el("option"); o.value = n; dl.appendChild(o); });
    box.appendChild(dl);
  }
  function exLine(ul, date, x, after) {
    x = Object.assign({}, x || { at: date + "T12:00", nt: 1 });
    var li = line(ul, "ex", x, function () {
      x.kind = name.value.trim(); var m = Math.round(readMinutes(min.value));
      if (m) x.min = m; else delete x.min;
      if (!x.kind && m) x.kind = "운동";
      return !!x.kind;
    }, after);
    var name = li.input("cr-name", x.kind || "", "운동", dayText(date) + " 운동 이름"); name.setAttribute("list", "cr-kinds");
    if (x.kcal || x.km) li.appendChild(el("span", "cr-more", [x.kcal ? x.kcal + "kcal" : "", x.km ? kmText(x.km) : ""].filter(Boolean).join(" · ")));
    var min = li.input("cr-min", x.min || "", "0", dayText(date) + " 운동한 시간(분)"); min.inputMode = "numeric";
    li.appendChild(el("span", "cr-unit", "분"));
    return li.end();
  }
  function statsOf(list) {
    var days = {}, sum = { min: 0, kcal: 0, km: 0 }, stats = el("div", "cr-stats");
    list.forEach(function (x) { days[x.at.slice(0, 10)] = 1; sum.min += x.min || 0; sum.kcal += x.kcal || 0; sum.km += x.km || 0; });
    stats.appendChild(stat("운동한 날", Object.keys(days).length + "일"));
    stats.appendChild(stat("운동 시간", minText(sum.min)));
    if (sum.kcal) stats.appendChild(stat("쓴 칼로리", Math.round(sum.kcal).toLocaleString("ko-KR") + "kcal"));
    if (sum.km) stats.appendChild(stat("움직인 거리", kmText(sum.km)));
    return stats;
  }
  function showEx() {
    var p = month.split("-"), y = +p[0], m = +p[1], wk = exView === "week";
    var imp = button("애플워치 가져오기", "btn ghost small", function () { helpOpen = !helpOpen; render(); });
    imp.setAttribute("aria-expanded", String(helpOpen));
    pager(wk ? weekTitle() : y + "년 " + m + "월", wk ? stepWeek : function (n) { month = iso(n ? new Date(y, m - 1 + n, 1) : new Date()).slice(0, 7); note = ""; render(); },
      [["week", "주별"], ["month", "월별"]], exView, function (v) { if (v === "week" && shift(week, 3).slice(0, 7) !== month) week = monday(month + "-01"); exView = v; }, [imp]);
    if (helpOpen) box.appendChild(help());
    if (wk) {
      options("cr-kinds", D.ex.map(function (x) { return x.kind; }).concat(["걷기", "달리기", "필라테스", "요가", "근력 운동", "자전거", "등산", "수영"]));
      var sums = el("div"), paint = function () { sums.textContent = ""; sums.appendChild(statsOf(D.ex.filter(function (x) { var k = x.at.slice(0, 10); return k >= week && k <= shift(week, 6); }))); };
      paint(); box.appendChild(sums);
      planner("운동", function (date, ul) {
        var mine = D.ex.filter(function (x) { return x.at.slice(0, 10) === date; }).sort(function (a, b) { return a.at < b.at ? -1 : 1; });
        mine.forEach(function (x) { exLine(ul, date, x, paint); });
        if (!mine.length && canEdit()) exLine(ul, date, null, paint);
        return function () { return exLine(ul, date, null, paint); };
      });
      return;
    }
    var list = D.ex.filter(function (x) { return x.at.slice(0, 7) === month; }).sort(function (a, b) { return a.at < b.at ? 1 : -1; });
    var days = {};
    list.forEach(function (x) { var k = x.at.slice(0, 10); (days[k] = days[k] || []).unshift(x); });
    box.appendChild(statsOf(list));

    var two = el("div", "cr-two"), cal = el("div", "dy-page cr-cal"), names = el("div", "dy-week"), grid = el("div", "dy-grid");
    DAYS.forEach(function (d, i) { names.appendChild(el("span", i === 0 ? "sun" : i === 6 ? "sat" : "", d)); });
    var lead = new Date(y, m - 1, 1).getDay(), len = new Date(y, m, 0).getDate(), now = iso(new Date());
    for (var i = 0; i < Math.ceil((lead + len) / 7) * 7; i++) {
      var n = i - lead + 1, cell = el("div", "cr-cell");
      if (n > 0 && n <= len) (function (date) { cell = button("", "cr-cell", function () { week = monday(date); exView = "week"; note = ""; render(); }, dayText(date) + " 적으러 가기"); })(month + "-" + pad(n));
      if (n > 0 && n <= len) {
        var date = month + "-" + pad(n), did = days[date];
        cell.appendChild(el("span", "cr-num" + (i % 7 === 0 ? " sun" : i % 7 === 6 ? " sat" : ""), n));
        if (date === now) cell.classList.add("today");
        if (did) {
          var t = did.reduce(function (a, x) { return a + (x.min || 0); }, 0);
          cell.classList.add("did");
          cell.appendChild(el("b", null, t ? t + "분" : did[0].kind));
          cell.title = did.map(function (x) { return x.kind + (x.min ? " " + minText(x.min) : ""); }).join(", ");
        }
      }
      grid.appendChild(cell);
    }
    cal.appendChild(names); cal.appendChild(grid); two.appendChild(cal);

    var log = el("div", "dy-page"), ul = el("ul", "cr-log");
    log.appendChild(el("h3", null, "운동 기록"));
    if (!list.length) log.appendChild(el("p", "att-muted", "이달에 적은 운동이 아직 없어요."));
    list.forEach(function (x) {
      var li = el("li"), main = el("div", "cr-main");
      main.appendChild(el("strong", null, x.kind + (x.min ? " " + minText(x.min) : "")));
      main.appendChild(el("span", "cr-sub", [dayText(x.at.slice(0, 10)) + (x.nt ? "" : " " + x.at.slice(11)), x.kcal ? x.kcal + "kcal" : "", x.km ? kmText(x.km) : ""].filter(Boolean).join(" · ")));
      if (x.memo) main.appendChild(el("p", "cr-memo", x.memo));
      li.appendChild(main);
      if (canEdit()) li.appendChild(button("수정", "btn ghost small", function () { editEx(x); }, x.kind + " 수정"));
      ul.appendChild(li);
    });
    log.appendChild(ul); two.appendChild(log); box.appendChild(two);
  }
  function help() {
    var h = el("section", "dy-page cr-help"), say = el("p", "att-muted");
    function steps(title, sub, items) {
      var d = el("div"); d.appendChild(el("h3", null, title)); d.appendChild(el("p", "att-muted", sub));
      var ol = el("ol"); items.forEach(function (t) { var li = el("li"); if (typeof t === "string") li.textContent = t; else li.appendChild(t); ol.appendChild(li); });
      d.appendChild(ol); h.appendChild(d); return d;
    }
    function copyLine(before, text) {
      var s = el("span"); s.appendChild(document.createTextNode(before + " ")); s.appendChild(el("code", null, text));
      var b = button("복사", "att-todo-btn", function () { navigator.clipboard.writeText(text).then(function () { b.textContent = "복사됨"; }).catch(function () { b.textContent = "길게 눌러 복사하세요"; }); });
      s.appendChild(document.createTextNode(" ")); s.appendChild(b); return s;
    }
    var a = steps("지금까지 한 운동 한꺼번에 넣기", "아이폰과 애플워치에 쌓인 운동이 모두 들어와요. 다시 넣어도 겹치지 않아요.", [
      "아이폰 '건강' 앱을 열고 오른쪽 위 내 사진을 눌러요.", "맨 아래 '모든 건강 데이터 내보내기'를 누르고, 다 되면 '파일에 저장'을 골라요.", "아래 단추로 저장한 zip 파일을 골라요."
    ]);
    if (canEdit()) {
      var f = el("input"); f.type = "file"; f.accept = ".zip,.xml,application/zip,text/xml"; f.hidden = true;
      var b = button("내보낸 파일 고르기", "btn", function () { f.click(); });
      f.addEventListener("change", async function () { if (!f.files[0]) return; b.disabled = true; await importFile(f.files[0], function (t) { say.textContent = t; }); b.disabled = false; f.value = ""; });
      a.appendChild(b); a.appendChild(f); a.appendChild(say);
    }
    a.appendChild(el("p", "att-muted", "파일은 이 기기 안에서만 읽고, 운동 기록만 골라 암호화해 저장해요."));
    steps("앞으로 한 운동 단축어로 보내기", "한 번 만들어 두면 누르기만 하면 돼요. 무료 앱 'Actions'(만든 사람 Sindre Sorhus, iOS 26 이상)가 필요해요. 아이폰 기본 단축어만으로는 운동 기록을 읽을 수 없는 경우가 많아요.", [
      "App Store에서 Actions를 받은 뒤, '단축어' 앱에서 + 를 눌러 새 단축어를 만들어요.",
      "Actions의 'Find Workout' 동작을 넣고, 최근 운동 10개 정도만 나오게 해요.",
      "'각각 반복'을 넣고, 그 안에 '텍스트' 동작을 넣어요. 텍스트에는 반복 항목의 값을 이 순서로, 사이에 | 를 넣어 적어요: 시작 날짜|운동 종류|운동 시간|활동 칼로리|거리",
      "반복이 끝난 아래에 '텍스트 결합'(새로운 줄)을 넣고, 그다음 'URL 인코딩'을 넣어요.",
      copyLine("'URL 열기'를 넣고, 이 주소를 적은 바로 뒤에 'URL 인코딩된 텍스트'를 붙여요:", location.origin + location.pathname + "#w="),
      "운동한 뒤 단축어를 누르면 이 페이지가 열려요. 로그인하면 새 운동만 저장돼요.",
      "저절로 열리게 하려면 단축어 앱의 '자동화'에서 'Apple Watch 운동'이 끝날 때 이 단축어를 실행하게 해요."
    ]);
    return h;
  }
  function empty(text) { var e = el("div", "empty"); e.appendChild(el("strong", null, "아직 비어 있어요")); e.appendChild(document.createTextNode(text)); return e; }
  function head(title, add, fn) {
    var t = el("div", "dy-bar"); t.appendChild(el("h2", "dy-title cr-title", title));
    if (canEdit()) { var r = el("div", "cr-right"); r.appendChild(button(add, "btn", fn)); t.appendChild(r); }
    box.appendChild(t);
  }
  function cardOf(x, cls, edit) {
    var c = el("li", "cr-item " + cls), pic = el("div", "cr-frame");
    if (x.pic) { pic.appendChild(picture(x.pic, x.title)); c.appendChild(pic); }
    var b = el("div", "cr-body"); b.appendChild(el("strong", null, x.title)); c.appendChild(b);
    c.body = b;
    c.done = function (extra) {
      if (x.memo) b.appendChild(el("p", "cr-memo", x.memo));
      var f = el("div", "cr-row"); if (extra) f.appendChild(extra);
      if (canEdit()) f.appendChild(button("수정", "btn ghost small cr-edit", function () { edit(x); }, x.title + " 수정"));
      b.appendChild(f); return c;
    };
    return c;
  }
  function bookLine(ul, date, x) {
    x = Object.assign({}, x || { day: date });
    var li = line(ul, "books", x, function () {
      x.title = title.value.trim();
      if (memo.value.trim()) x.memo = memo.value.trim(); else delete x.memo;
      if (ck.checked) x.end = 1; else delete x.end;
      return !!x.title;
    });
    li.classList.add("book");
    var title = li.input("cr-name", x.title || "", "책 이름", dayText(date) + " 읽은 책"); title.setAttribute("list", "cr-titles");
    var memo = li.input("cr-say", x.memo || "", "남기고 싶은 말", dayText(date) + " 책에 남기고 싶은 말");
    var lab = el("label", "cr-got"), ck = el("input"); ck.type = "checkbox"; ck.checked = !!x.end; ck.disabled = !canEdit(); ck.addEventListener("change", li.later);
    lab.appendChild(ck); lab.appendChild(document.createTextNode("다 읽음")); li.appendChild(lab);
    return li.end();
  }
  // 일정표에 적은 날들과 책 카드를 책 이름으로 묶습니다 (띄어쓰기는 달라도 같은 책으로 봅니다)
  function library() {
    var all = [];
    D.books.filter(function (x) { return !x.day; }).forEach(function (x) { all.push({ card: x, title: x.title, days: [] }); });
    D.books.filter(function (x) { return x.day; }).sort(function (a, b) { return a.day < b.day ? -1 : 1; }).forEach(function (x) {
      var b = all.find(function (y) { return sameBook(y.title, x.title); });
      if (!b) { b = { card: null, title: x.title, days: [] }; all.push(b); }
      b.days.push(x);
    });
    all.forEach(function (b) {
      var end = b.days.filter(function (x) { return x.end; }).pop(), c = b.card || {};
      b.done = !!end || (!!b.card && c.st !== "now");
      b.date = end ? end.day : b.done ? c.date || "" : b.days.length ? b.days[b.days.length - 1].day : c.date || "";
    });
    return all;
  }
  function showBooks() {
    var wk = bookView === "week", lib = library(), done = lib.filter(function (b) { return b.done; }), now = lib.filter(function (b) { return !b.done; });
    pager(wk ? weekTitle() : "읽은 책 " + done.length + "권", wk ? stepWeek : null, [["week", "일정표"], ["all", "모아보기"]], bookView, function (v) { bookView = v; },
      !wk && canEdit() ? [button("책 추가", "btn small", function () { editBook(null); })] : []);
    if (wk) {
      options("cr-titles", now.concat(done).map(function (b) { return b.title; }));
      planner("책", function (date, ul) {
        var mine = D.books.filter(function (x) { return x.day === date; });
        mine.forEach(function (x) { bookLine(ul, date, x); });
        if (!mine.length && canEdit()) bookLine(ul, date, null);
        return function () { return bookLine(ul, date, null); };
      });
      return;
    }
    if (!lib.length) { box.appendChild(empty("일정표에 읽은 책을 적으면 여기에 저절로 모여요.")); return; }
    var groups = {};
    done.forEach(function (b) { var k = b.date ? b.date.slice(0, 4) + "년에 읽은 책" : "날짜 없음"; (groups[k] = groups[k] || []).push(b); });
    function shelf(name, list) {
      box.appendChild(el("h3", "cr-group", name + " · " + list.length + "권"));
      var ul = el("ul", "cr-cards");
      list.sort(function (a, b) { return a.date < b.date ? 1 : -1; }).forEach(function (b) {
        var x = b.card || { title: b.title }, p = b.date ? b.date.split("-") : null;
        var c = cardOf(x, "book", function () {
          editBook(b.card || { title: b.title, st: b.done ? "done" : "now", date: b.date });
        });
        var sub = [x.author, p ? +p[1] + "월 " + +p[2] + "일" + (b.done ? "" : "까지") : "", b.days.length ? b.days.length + "일 읽음" : ""].filter(Boolean).join(" · ");
        if (sub) c.body.appendChild(el("span", "cr-sub", sub));
        if (x.star) { var s = el("span", "cr-hearts", "♥".repeat(x.star)); s.setAttribute("aria-label", "하트 " + x.star + "개"); s.setAttribute("role", "img"); c.body.appendChild(s); }
        c.done();
        var said = b.days.filter(function (d) { return d.memo; });
        if (said.length) {
          var dl = el("ul", "cr-said");
          said.forEach(function (d) {
            var li = el("li"), q = d.day.split("-");
            li.appendChild(button(+q[1] + "/" + +q[2], "", function () { week = monday(d.day); bookView = "week"; render(); }, dayText(d.day) + " 일정표로 가기"));
            li.appendChild(el("span", null, d.memo)); dl.appendChild(li);
          });
          c.body.insertBefore(dl, c.body.lastChild);
        }
        ul.appendChild(c);
      });
      box.appendChild(ul);
    }
    if (now.length) shelf("읽는 중", now);
    Object.keys(groups).sort().reverse().forEach(function (k) { shelf(k, groups[k]); });
  }
  function showWish() {
    var want = D.wish.filter(function (x) { return !x.got; }), got = D.wish.filter(function (x) { return x.got; });
    var total = want.reduce(function (a, x) { return a + (x.price || 0); }, 0);
    head("가지고 싶은 것 " + want.length + "개" + (total ? " · 모두 " + won(total) : ""), "추가", function () { editWish(null); });
    if (!D.wish.length) { box.appendChild(empty("가지고 싶은 것을 사진, 가격, 링크와 함께 모아 보세요.")); return; }
    function shelf(list) {
      var ul = el("ul", "cr-cards");
      list.slice().reverse().forEach(function (x) {
        var c = cardOf(x, "wish", editWish), url = safeUrl(x.url);
        if (x.price) c.body.appendChild(el("span", "cr-price", won(x.price)));
        if (url) { var a = el("a", "cr-link", "보러 가기"); a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer"; c.body.appendChild(a); }
        var lab = el("label", "cr-got"), ck = el("input"); ck.type = "checkbox"; ck.checked = !!x.got; ck.disabled = !canEdit();
        ck.addEventListener("change", function () { var n = Object.assign({}, x); if (ck.checked) n.got = iso(new Date()); else delete n.got; put("wish", n); });
        lab.appendChild(ck); lab.appendChild(document.createTextNode("가졌어요"));
        ul.appendChild(c.done(lab));
      });
      box.appendChild(ul);
    }
    if (want.length) shelf(want);
    if (got.length) { box.appendChild(el("h3", "cr-group", "이제 가진 것 · " + got.length + "개")); shelf(got); }
  }

  // 이 화면에는 폴더가 없으므로, 끌어다 놓은 파일이 보이지 않는 폴더로 올라가지 않게 막습니다.
  ["dragover", "drop"].forEach(function (n) {
    document.addEventListener(n, function (e) {
      if (!e.dataTransfer || Array.prototype.indexOf.call(e.dataTransfer.types, "Files") < 0) return;
      e.preventDefault(); e.stopImmediatePropagation(); e.dataTransfer.dropEffect = "none";
    }, true);
  });

  /* ---------- 열고 닫기 ---------- */
  document.addEventListener("ezspace:open", async function () {
    if (!window.EZSPACE || !window.EZSPACE.opened()) return;
    space.hidden = true; waitEl.hidden = true; box.hidden = false; box.textContent = "";
    box.appendChild(el("p", "dy-status", "불러오는 중입니다…"));
    try {
      var f = await window.EZSPACE.readSealed(PATH);
      if (!window.EZSPACE.opened()) return;
      sha = f ? f.sha : null;
      D = normalize(f && f.data);
      render();
      takeWaiting();
    } catch (e) {
      box.textContent = "";
      box.appendChild(el("p", "dy-status error", "내용을 불러오지 못했어요. 인터넷을 확인하고 새로고침해 주세요."));
    }
  });
  document.addEventListener("ezspace:lock", function () {
    flushLines();
    if (dlg) dlg.close();
    D = null; pend = {}; late = false; sha = null; ops = []; pics = {}; state = ["", ""]; note = ""; statusEl = null; helpOpen = false;
    box.textContent = ""; box.hidden = true; space.hidden = false;
  });
  paintWait();
  takeHash();
})();
