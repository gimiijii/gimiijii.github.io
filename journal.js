/* 예지의 일기장: 왼쪽은 달력, 오른쪽은 그날의 일기
   내용은 잠긴 카테고리와 같은 비밀번호 열쇠로 암호화해서 한 달에 한 파일씩 data/journal/YYYY-MM.json 에,
   사진은 data/journal-pic/아이디.json 에 저장합니다.
   data-kind="reflect" (예지의 반성과 다짐)는 저장 방식은 같고, 날짜별 일화가 아래로 쌓이는 화면입니다. data/reflect/YYYY-MM.json */
(function () {
  "use strict";
  var box = document.getElementById("journal");
  if (!box) return;
  var MINE = ((document.currentScript && document.currentScript.src || "").match(/[?&]v=(\d+)/) || [])[1];   // 이 파일의 버전
  var space = document.getElementById("space");
  var STACK = box.dataset.kind === "reflect", NAME = STACK ? "reflect" : "journal";
  var DIR = "data/" + NAME, PICS = "data/journal-pic/";
  var DAYS = ["일", "월", "화", "수", "목", "금", "토"];

  // 하루에 일기를 여러 개 쓰면 두 번째부터는 이름이 "2026-12-30#적기 시작한 시각" 입니다
  // M["2026-12"] = { sha, days: { "2026-12-30": { text, pics:[사진 아이디] } }, base: 마지막으로 저장소와 맞춘 days }
  var M = {}, open = false, view = "write", day = iso(new Date()), cur = day, month = day.slice(0, 7), word = "";
  var dirty = {}, timer = null, pumping = false, state = ["", ""], statusEl = null, pics = {}, page = null, visit = 0, seenAt = 0, uploading = 0, jump = "";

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
  function dateOf(s) { var p = s.split("-"); return new Date(+p[0], +p[1] - 1, +(p[2] || 1)); }
  function shift(s, n) { var d = dateOf(s); d.setDate(d.getDate() + n); return iso(d); }
  function shiftMonth(m, n) { var d = dateOf(m); d.setMonth(d.getMonth() + n); return iso(d).slice(0, 7); }
  function dayText(s) { return +s.slice(5, 7) + "월 " + +s.slice(8) + "일 (" + DAYS[dateOf(s).getDay()] + ")"; }
  function newId() { return Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(8)), function (b) { return (b < 16 ? "0" : "") + b.toString(16); }).join(""); }
  function canEdit() { return !!(window.EZSPACE && window.EZSPACE.canEdit()); }
  function copy(o) { return JSON.parse(JSON.stringify(o)); }
  function dayOf(k) { return k.slice(0, 10); }
  function filled(e) { return !!e && (!!e.text.trim() || e.pics.length > 0); }

  /* ---------- 읽기 ---------- */
  function clean(data) {
    var src = (data && data.days) || {}, out = {};
    Object.keys(src).forEach(function (k) {
      var e = src[k] || {};
      if (/^\d{4}-\d\d-\d\d(#\d+)?$/.test(k)) out[k] = { text: String(e.text || ""), pics: Array.isArray(e.pics) ? e.pics.map(String) : [] };
    });
    return out;
  }
  async function fetchMonth(m) {
    var f = await window.EZSPACE.readSealed(DIR + "/" + m + ".json");
    return { sha: f ? f.sha : null, days: clean(f && f.data) };
  }
  async function load(m) {
    if (M[m]) return M[m];
    var mine = visit, got = await fetchMonth(m);
    if (mine !== visit) throw new Error("closed");
    if (!M[m]) M[m] = { sha: got.sha, days: got.days, base: copy(got.days) };
    return M[m];
  }
  function entry(d) { var m = M[d.slice(0, 7)]; return (m && m.days[d]) || { text: "", pics: [] }; }

  // 그날 쓴 일기들 (쓴 차례대로)
  function keysOn(d) {
    var m = M[d.slice(0, 7)];
    return m ? Object.keys(m.days).filter(function (k) { return dayOf(k) === d && filled(m.days[k]); }).sort() : [];
  }

  /* ---------- 저장 ---------- */
  function change(d, fn) {
    var m = M[d.slice(0, 7)];
    if (!m) return;
    var e = copy(entry(d)); fn(e); m.days[d] = e;
    dirty[d] = 1;
    status("적는 중…", "");
    clearTimeout(timer); timer = setTimeout(pump, 2500);
  }
  // 다른 기기에서 같은 날 일기를 고쳤으면 어느 쪽 글도 버리지 않고 합칩니다
  function merge(mine, base, theirs) {
    base = base || { text: "", pics: [] }; theirs = theirs || { text: "", pics: [] };
    var out = copy(mine);
    if (theirs.text !== base.text && theirs.text !== mine.text) {
      if (mine.text === base.text || theirs.text.indexOf(mine.text) >= 0) out.text = theirs.text;
      else if (theirs.text.trim() && mine.text.indexOf(theirs.text) < 0) out.text = theirs.text + "\n\n" + mine.text;
    }
    out.pics = mine.pics.filter(function (p) { return theirs.pics.indexOf(p) >= 0 || base.pics.indexOf(p) < 0; });
    theirs.pics.forEach(function (p) { if (out.pics.indexOf(p) < 0 && base.pics.indexOf(p) < 0) out.pics.push(p); });
    return out;
  }
  function takeRemote(key, got) {
    var m = M[key], days = got.days;
    Object.keys(dirty).forEach(function (d) { if (d.slice(0, 7) === key) days[d] = merge(entry(d), m.base[d], got.days[d]); });
    m.sha = got.sha; m.base = copy(clean({ days: got.raw })); m.days = days;
    if (page && (STACK || page.day.slice(0, 7) === key)) page.sync();
  }
  async function readRemote(key) { var g = await fetchMonth(key); g.raw = copy(g.days); return g; }
  async function pump() {
    clearTimeout(timer);
    if (pumping || !Object.keys(dirty).length) return;
    pumping = true;
    var mine = visit;
    status("저장하는 중…", "");
    try {
      while (Object.keys(dirty).length) {
        var key = Object.keys(dirty)[0].slice(0, 7), m = M[key];
        for (var tries = 0; ; tries++) {
          var going = Object.keys(dirty).filter(function (d) { return d.slice(0, 7) === key; });
          var sent = {};
          Object.keys(m.days).forEach(function (d) { if (filled(m.days[d])) sent[d] = copy(m.days[d]); });
          going.forEach(function (d) { delete dirty[d]; });
          try {
            var sha = await window.EZSPACE.writeSealed(DIR + "/" + key + ".json", { v: 1, days: sent }, m.sha);
            if (mine !== visit) return;
            m.sha = sha; m.base = sent;
            break;
          } catch (e) {
            if (mine !== visit) return;
            going.forEach(function (d) { dirty[d] = 1; });
            if (!e || e.message !== "conflict" || tries > 3) throw e;
            var got = await readRemote(key);
            if (mine !== visit) return;
            takeRemote(key, got);
          }
        }
      }
      var t = new Date();
      status("저장됨 " + pad(t.getHours()) + ":" + pad(t.getMinutes()), "ok");
      if (page) page.marks();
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
  // 다른 기기에서 적은 것을 보여 줍니다
  async function refresh() {
    if (!open || document.hidden || pumping || Object.keys(dirty).length || Date.now() - seenAt < 20000) return;
    seenAt = Date.now();
    var mine = visit, key = STACK ? iso(new Date()).slice(0, 7) : month;
    if (!M[key]) return;
    try {
      var got = await readRemote(key);
      if (mine !== visit || pumping || got.sha === M[key].sha) return;
      takeRemote(key, got);
      if (page) page.marks();
    } catch (e) {}
  }
  document.addEventListener("visibilitychange", function () { if (document.hidden) pump(); else refresh(); });
  window.addEventListener("beforeunload", function (e) { if (Object.keys(dirty).length || pumping || uploading) { pump(); e.preventDefault(); e.returnValue = ""; } });

  /* ---------- 사진: 줄여서 암호화해 따로 둡니다 ---------- */
  async function shrink(file) {
    var url = URL.createObjectURL(file);
    try {
      var img = new Image();
      await new Promise(function (ok, no) { img.onload = ok; img.onerror = no; img.src = url; });
      var k = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
      var c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      var g = c.getContext("2d");
      g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.82);
    } finally { URL.revokeObjectURL(url); }
  }
  function picture(id, alt) {
    var img = el("img");
    img.alt = alt;
    if (!pics[id]) pics[id] = window.EZSPACE.readSealed(PICS + id + ".json").then(function (f) {
      if (!f || !/^data:image\/jpeg;base64,/.test(f.data.src)) throw new Error("fail");
      return f.data.src;
    });
    pics[id].then(function (src) { img.src = src; }).catch(function () { delete pics[id]; img.replaceWith(el("span", "cr-nopic", "사진을 못 불러왔어요")); });
    return img;
  }

  /* ---------- 화면 ---------- */
  function render() {
    if (!open) return;
    box.textContent = ""; page = null;
    if (STACK) {
      var tabs = el("div", "rf-tabs"), pickView = el("div", "dy-switch cr-switch"), top = document.querySelector(".top");
      [["write", "쓰기"], ["all", "모아보기"]].forEach(function (t) {
        var b = button(t[1], "", function () { if (view !== t[0]) { pump(); view = t[0]; render(); } });
        b.setAttribute("aria-pressed", String(view === t[0]));
        pickView.appendChild(b);
      });
      tabs.appendChild(pickView); box.appendChild(tabs);
      // 핸드폰에서는 사이트 메뉴가 위에 붙어 있으므로 그 아래에 탭을 붙입니다
      box.style.setProperty("--rf-top", (window.matchMedia("(max-width: 900px)").matches && top ? top.offsetHeight : 0) + "px");
      if (view === "write") showStack(); else showCards();
      return;
    }
    var bar = el("div", "dy-bar jr-bar"), sw = el("div", "dy-switch cr-switch");
    [["write", "일기 쓰기"], ["all", "모아보기"]].forEach(function (t) {
      var b = button(t[1], "", function () { if (view !== t[0]) { pump(); view = t[0]; render(); } });
      b.setAttribute("aria-pressed", String(view === t[0]));
      sw.appendChild(b);
    });
    statusEl = el("p"); statusEl.setAttribute("role", "status");
    bar.appendChild(sw); bar.appendChild(statusEl); box.appendChild(bar);
    status(state[0], state[1]);
    if (!canEdit()) box.appendChild(el("p", "cr-note", "지금은 읽기만 할 수 있어요. 적으려면 다시 로그인해 주세요."));
    if (view === "write") showWrite(); else showAll();
    paintNew();
  }
  /* ---------- 반성과 다짐: 날짜별 일화가 아래로 쌓입니다 ---------- */
  async function loadAll() {
    var names = await window.EZSPACE.list(DIR), months = names.map(function (n) { return n.replace(/\.json$/, ""); }).filter(function (n) { return /^\d{4}-\d\d$/.test(n); });
    Object.keys(M).concat(iso(new Date()).slice(0, 7)).forEach(function (k) { if (months.indexOf(k) < 0) months.push(k); });
    for (var i = 0; i < months.length; i += 6) await Promise.all(months.slice(i, i + 6).map(load));
  }
  // 찾는 말을 노랗게 표시하며 글을 넣습니다
  function lit(host, text) {
    var w = word.trim().toLowerCase(), low = text.toLowerCase(), i = 0, j;
    if (w && low.length === text.length) while ((j = low.indexOf(w, i)) >= 0) {
      host.appendChild(document.createTextNode(text.slice(i, j))); host.appendChild(el("mark", null, text.slice(j, j + w.length))); i = j + w.length;
    }
    host.appendChild(document.createTextNode(text.slice(i)));
  }
  // 모아보기: 일화 카드를 가로로 나란히, 최근 날부터
  async function showCards() {
    var q = el("input", "cr-search"), count = el("p", "cr-sub"), list = el("div", "rf-cards");
    q.type = "search"; q.placeholder = "일화에서 찾기"; q.value = word; q.setAttribute("aria-label", "일화에서 찾기");
    statusEl = el("p"); statusEl.setAttribute("role", "status");
    box.querySelector(".rf-tabs").appendChild(statusEl); box.querySelector(".rf-tabs").classList.add("jr-bar");
    status(state[0], state[1]); paintNew();
    box.appendChild(q); box.appendChild(count); box.appendChild(list);
    wait(list, "일화를 모으는 중입니다…");
    try { await loadAll(); }
    catch (e) {
      if (!list.isConnected) return;
      list.textContent = "";
      list.appendChild(el("p", "dy-status error", "일화를 모으지 못했어요. 인터넷을 확인해 주세요."));
      list.appendChild(button("다시 불러오기", "btn ghost small", render));
      return;
    }
    if (!list.isConnected) return;
    function paint() {
      word = q.value;
      var w = word.trim().toLowerCase(), all = savedKeys().sort(order), hit = all.filter(function (k) { return !w || entry(k).text.toLowerCase().indexOf(w) >= 0; }), year = iso(new Date()).slice(0, 4);
      count.textContent = w ? "찾은 일화 " + hit.length + "개" : all.length ? "일화 " + all.length + "개" : "";
      list.textContent = "";
      if (!hit.length) list.appendChild(el("p", "cr-sub", w ? "그 말이 들어간 일화가 없어요." : "일화를 쓰면 여기에 모여요."));
      hit.forEach(function (k) {
        var d = dayOf(k), c = button("", "rf-card", function () { pump(); jump = k; view = "write"; render(); }), p = el("span", "rf-text");
        c.appendChild(el("strong", null, (d.slice(0, 4) === year ? "" : d.slice(0, 4) + "년 ") + dayText(d)));
        lit(p, entry(k).text.trim()); c.appendChild(p); list.appendChild(c);
      });
    }
    q.addEventListener("input", paint);
    page = { day: "", sync: paint, marks: function () {} };
    paint(); window.scrollTo(0, 0);
  }
  function savedKeys() {
    var out = [];
    Object.keys(M).forEach(function (m) { Object.keys(M[m].days).forEach(function (k) { if (filled(M[m].days[k])) out.push(k); }); });
    return out.sort();
  }
  async function showStack() {
    var paper = el("div", "dy-page rf-paper"), bar = el("div", "jr-bar rf-bar"), areas = {}, blank = {}, late = false;
    var wrap = el("div", "rf-wrap"), cal = el("div", "dy-page rf-cal jr-left"), main = el("div", "rf-main"), shown = iso(new Date()).slice(0, 7), picked = "", days = {};
    main.appendChild(paper); main.appendChild(bar); wrap.appendChild(cal); wrap.appendChild(main); box.appendChild(wrap);
    cal.hidden = true;
    statusEl = el("p"); statusEl.setAttribute("role", "status");
    wait(paper);
    try { await loadAll(); }
    catch (e) {
      if (!paper.isConnected) return;
      paper.textContent = "";
      paper.appendChild(el("p", "dy-status error", "글을 불러오지 못했어요. 인터넷을 확인해 주세요."));
      paper.appendChild(button("다시 불러오기", "btn ghost small", render));
      return;
    }
    if (!paper.isConnected) return;
    // 여러 칸의 높이를 한꺼번에 글 길이에 맞춥니다
    function fit(list) {
      var y = window.scrollY;
      list.forEach(function (a) { a.style.height = "auto"; });
      var hs = list.map(function (a) { return a.scrollHeight; });
      list.forEach(function (a, i) { a.style.height = hs[i] + "px"; });
      window.scrollTo(0, y);
    }
    function row(k) {
      var li = el("div", "rf-one"), a = el("textarea", "jr-text");
      a.rows = 1; a.value = entry(k).text; a.disabled = !canEdit();
      a.placeholder = "있었던 일을 적어 보세요"; a.setAttribute("aria-label", dayText(dayOf(k)) + " 일화");
      a.addEventListener("input", function () { change(k, function (e) { e.text = a.value; }); fit([a]); });
      a.addEventListener("blur", function () { pump(); setTimeout(settle, 400); });
      areas[k] = a; li.appendChild(a);
      if (canEdit()) {
        var x = button("×", "dy-x", function () {
          if (filled(entry(k)) && !x.dataset.sure) { x.dataset.sure = "1"; x.textContent = "지울까요?"; setTimeout(function () { delete x.dataset.sure; x.textContent = "×"; }, 4000); return; }
          delete blank[k];
          if (M[k.slice(0, 7)].days[k]) change(k, function (e) { e.text = ""; });
          paint();
        }, "이 일화 지우기");
        li.appendChild(x);
      }
      return li;
    }
    function paint() {
      var keys = savedKeys(), last = "", side = null, month = "";
      Object.keys(blank).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });
      keys.sort(); late = false; areas = {}; days = {}; paper.textContent = "";
      if (!keys.length) paper.appendChild(el("p", "cr-sub", "아직 쓴 글이 없어요."));
      keys.forEach(function (k) {
        var d = dayOf(k);
        if (d.slice(0, 7) !== month) { month = d.slice(0, 7); paper.appendChild(el("h2", "rf-month", +d.slice(0, 4) + "년 " + +d.slice(5, 7) + "월")); }
        if (d !== last) {
          last = d;
          var sec = days[d] = el("section", "rf-day" + (d === picked ? " on" : "")); side = el("div", "rf-list");
          var h = el("h3", null, dayText(d));
          if (canEdit()) h.appendChild(button("+", "cr-add", function () { add(d); }, dayText(d) + "에 일화 추가"));
          sec.appendChild(h); sec.appendChild(side); paper.appendChild(sec);
        }
        side.appendChild(row(k));
      });
      fit(Object.keys(areas).map(function (k) { return areas[k]; }));
    }
    function paintCal() {
      cal.textContent = "";
      calendar(cal, shown, picked, function (n) { shown = shiftMonth(shown, n); paintCal(); }, function (d) {
        picked = d; paintCal(); cal.classList.remove("open");
        if (!days[d]) { if (canEdit()) add(d); else status(dayText(d) + "에는 쓴 글이 없어요.", ""); return; }
        days[d].scrollIntoView({ block: "start" });
        paper.querySelectorAll(".rf-day.on").forEach(function (x) { x.classList.remove("on"); });
        days[d].classList.add("on");
      });
    }
    function settle() { if (late && paper.isConnected && !paper.contains(document.activeElement)) paint(); }
    async function add(d) {
      try { await load(d.slice(0, 7)); } catch (e) { status("그 달을 불러오지 못했어요. 인터넷을 확인해 주세요.", "error"); return; }
      if (!paper.isConnected) return;
      var k = Object.keys(blank).filter(function (x) { return dayOf(x) === d && !filled(entry(x)); })[0] || d + "#" + Date.now();
      blank[k] = 1; picked = d; shown = d.slice(0, 7); paint(); paintCal();
      areas[k].focus(); areas[k].scrollIntoView({ block: "center" });
    }
    if (canEdit()) {
      bar.appendChild(button("+ 일화 추가", "btn small", function () { add(iso(new Date())); }));
      var today = iso(new Date());
      if (!keysOn(today).length) blank[today + "#" + Date.now()] = 1;   // 오늘 쓴 글이 없으면 적을 칸 하나를 열어 둡니다
    } else bar.appendChild(el("span", "cr-sub", "지금은 읽기만 할 수 있어요. 적으려면 다시 로그인해 주세요."));
    bar.appendChild(button("달력", "btn ghost small rf-open", function () { cal.classList.toggle("open"); }));   // 핸드폰에서만 보입니다
    bar.appendChild(statusEl); status(state[0], state[1]);
    document.addEventListener("pointerdown", function (e) { if (!cal.contains(e.target) && !(e.target.closest && e.target.closest(".rf-open"))) cal.classList.remove("open"); });
    cal.hidden = false; paint(); paintCal();
    page = {
      day: "",
      sync: function () {
        var keys = savedKeys();
        if (keys.some(function (k) { return !areas[k]; })) late = true;
        Object.keys(areas).forEach(function (k) {
          var a = areas[k], t = entry(k).text;
          if (!blank[k] && keys.indexOf(k) < 0) late = true;
          if (a.value === t) return;
          var tail = a.value.length - a.selectionStart, here = document.activeElement === a;
          a.value = t; fit([a]);
          if (here) a.setSelectionRange(Math.max(0, t.length - tail), Math.max(0, t.length - tail));
        });
        settle();
      },
      marks: function () { if (cal.isConnected && !cal.contains(document.activeElement)) paintCal(); }
    };
    paintNew();
    if (jump && areas[jump]) {   // 모아보기에서 고른 일화로 갑니다
      picked = dayOf(jump); shown = jump.slice(0, 7); paint(); paintCal();
      areas[jump].scrollIntoView({ block: "center" });
    } else window.scrollTo(0, document.documentElement.scrollHeight);
    jump = "";
    var wide = window.innerWidth;
    window.addEventListener("resize", function () { if (paper.isConnected && window.innerWidth !== wide) { wide = window.innerWidth; fit(Object.keys(areas).map(function (k) { return areas[k]; })); } });
  }

  function wait(host, text) { host.appendChild(el("p", "dy-status", text || "불러오는 중입니다…")); }
  // 최근 날부터, 같은 날은 먼저 쓴 것부터
  function order(a, b) { return dayOf(a) === dayOf(b) ? (a < b ? -1 : 1) : (dayOf(a) < dayOf(b) ? 1 : -1); }
  function go(k) { pump(); cur = k; day = dayOf(k); month = k.slice(0, 7); view = "write"; render(); }

  async function showWrite() {
    var spread = el("div", "dy-spread jr-spread"), left = el("div", "dy-page jr-left"), rings = el("div", "dy-rings"), right = el("div", "dy-page jr-right");
    rings.setAttribute("aria-hidden", "true");
    [left, rings, right].forEach(function (n) { spread.appendChild(n); });
    box.appendChild(spread);
    wait(left); wait(right);
    var at = cur;
    try { await load(month); await load(at.slice(0, 7)); }
    catch (e) {
      if (!right.isConnected) return;
      left.textContent = ""; right.textContent = "";
      right.appendChild(el("p", "dy-status error", "일기를 불러오지 못했어요. 인터넷을 확인해 주세요."));
      right.appendChild(button("다시 불러오기", "btn ghost small", render));
      return;
    }
    if (!right.isConnected) return;
    left.textContent = ""; right.textContent = "";
    if (at === day && !filled(entry(at)) && keysOn(day).length) at = cur = keysOn(day)[0];
    paintLeft(left);
    paintDay(right, at, left);
  }

  // 달력: m 달을 그리고, 달을 넘기면 turn, 날짜를 누르면 pick 을 부릅니다
  function calendar(host, m, picked, turn, pick) {
    var head = el("div", "dy-bar"), today = iso(new Date());
    head.appendChild(button("‹", "att-nav", function () { turn(-1); }, "앞 달"));
    head.appendChild(el("h2", "dy-title", +m.slice(0, 4) + "년 " + +m.slice(5) + "월"));
    head.appendChild(button("›", "att-nav", function () { turn(1); }, "다음 달"));
    host.appendChild(head);
    var week = el("div", "dy-week"), grid = el("div", "jr-grid");
    DAYS.forEach(function (d, i) { week.appendChild(el("span", i === 0 ? "sun" : i === 6 ? "sat" : "", d)); });
    for (var i = dateOf(m).getDay(); i > 0; i--) grid.appendChild(el("span"));
    for (var d = m + "-01"; d.slice(0, 7) === m; d = shift(d, 1)) (function (d) {
      var w = dateOf(d).getDay(), n = keysOn(d).length, has = n > 0;
      var b = button(String(+d.slice(8)), "jr-date" + (w === 0 ? " sun" : w === 6 ? " sat" : "") + (has ? " has" : "") + (d === today ? " today" : ""), function () { pick(d); }, dayText(d) + (has ? (STACK ? " 일화 " : " 일기 ") + n + "개" : ""));
      if (d === picked) b.setAttribute("aria-current", "date");
      grid.appendChild(b);
    })(d);
    host.appendChild(week); host.appendChild(grid);
  }
  function paintLeft(left) {
    left.textContent = "";
    var days = M[month].days;
    calendar(left, month, day, function (n) { pump(); month = shiftMonth(month, n); showMonth(left); }, go);

    var wrote = Object.keys(days).filter(function (k) { return filled(days[k]); }).sort(order);
    var list = el("div", "jr-month");
    list.appendChild(el("h3", null, "이달의 일기" + (wrote.length ? " · " + wrote.length + "개" : "")));
    if (!wrote.length) list.appendChild(el("p", "cr-sub", "아직 쓴 일기가 없어요."));
    wrote.forEach(function (k) {
      var b = button("", "jr-row", function () { go(k); });
      b.appendChild(el("strong", null, +dayOf(k).slice(8) + "일 " + DAYS[dateOf(dayOf(k)).getDay()]));
      b.appendChild(el("span", null, days[k].text.trim().split("\n")[0].slice(0, 80) || "사진 " + days[k].pics.length + "장"));
      list.appendChild(b);
    });
    left.appendChild(list);
  }
  async function showMonth(left) {
    var want = month;
    try { await load(want); } catch (e) { if (left.isConnected) status("그 달을 불러오지 못했어요. 인터넷을 확인해 주세요.", ""); month = day.slice(0, 7); return; }
    if (left.isConnected && month === want) paintLeft(left);
  }

  function paintDay(right, at, left) {
    var head = el("div", "dy-bar jr-head"), today = iso(new Date()), on = dayOf(at), tabs = el("div", "jr-tabs");
    head.appendChild(button("‹", "att-nav", function () { go(shift(on, -1)); }, "앞 날"));
    head.appendChild(el("h2", "dy-title", (on.slice(0, 4) === today.slice(0, 4) ? "" : on.slice(0, 4) + "년 ") + dayText(on)));
    head.appendChild(button("›", "att-nav", function () { go(shift(on, 1)); }, "다음 날"));
    if (on !== today) head.appendChild(button("오늘", "btn ghost small", function () { go(iso(new Date())); }));
    head.appendChild(tabs); right.appendChild(head);

    var area = el("textarea", "jr-text"), shots = el("div", "jr-shots"), foot = el("div", "jr-foot"), say = el("p", "dy-status error"), del = null;
    area.value = entry(at).text; area.disabled = !canEdit();
    area.placeholder = on === today ? "오늘은 어떤 하루였나요?" : "이날은 어떤 하루였나요?";
    area.setAttribute("aria-label", dayText(on) + " 일기");
    // 핸드폰에서는 글 길이만큼 칸이 늘어나고, 컴퓨터에서는 쪽 안에서 넘겨 봅니다
    function grow() {
      if (!window.matchMedia("(max-width: 900px)").matches) { area.style.height = ""; return; }
      var y = window.scrollY; area.style.height = "auto"; area.style.height = area.scrollHeight + 2 + "px"; window.scrollTo(0, y);
    }
    area.addEventListener("input", function () { change(at, function (e) { e.text = area.value; }); grow(); paintDel(); });
    area.addEventListener("blur", pump);

    function paintShots() {
      shots.textContent = "";
      entry(at).pics.forEach(function (id, i) {
        var f = el("div", "jr-shot"), big = button("", "jr-pic", function () { big.setAttribute("aria-expanded", String(f.classList.toggle("big"))); }, "사진 " + (i + 1) + " 크게 보기");
        big.setAttribute("aria-expanded", "false");
        big.appendChild(picture(id, "일기 사진 " + (i + 1))); f.appendChild(big);
        if (canEdit()) {
          var x = button("×", "jr-shot-x", function () {
            if (!x.dataset.sure) { x.dataset.sure = "1"; x.textContent = "지울까요?"; setTimeout(function () { delete x.dataset.sure; x.textContent = "×"; }, 4000); return; }
            change(at, function (e) { e.pics = e.pics.filter(function (p) { return p !== id; }); });
            paintShots(); paintDel(); dropPics([id]);
          }, "사진 " + (i + 1) + " 지우기");
          f.appendChild(x);
        }
        shots.appendChild(f);
      });
      shots.hidden = !shots.firstChild;
    }
    // 일기에서 빠진 것이 저장된 뒤에만 사진 파일을 지웁니다
    async function dropPics(ids) {
      await pump();
      for (var i = 0; (pumping || dirty[at]) && i < 100; i++) await new Promise(function (ok) { setTimeout(ok, 200); });
      if (!open || pumping || dirty[at]) return;
      ids.forEach(function (id) { window.EZSPACE.removeSealed(PICS + id + ".json").catch(function () {}); });
    }
    // 그날 일기가 둘 이상이면 고르는 단추가, 쓴 일기가 있으면 '하나 더 쓰기'가 보입니다
    function paintDel() {
      var has = filled(entry(at)), all = keysOn(on);
      if (del) del.hidden = !has;
      if (all.indexOf(at) < 0) all = all.concat(at).sort();
      var look = all.join() + "|" + at + "|" + has;
      if (tabs.dataset.look === look) return;
      tabs.dataset.look = look; tabs.textContent = "";
      if (all.length > 1) {
        var sw = el("div", "dy-switch");
        all.forEach(function (k, i) {
          var b = button("일기 " + (i + 1), "", function () { if (k !== at) go(k); });
          b.setAttribute("aria-pressed", String(k === at)); sw.appendChild(b);
        });
        tabs.appendChild(sw);
      }
      if (canEdit() && has) tabs.appendChild(button("+ 하나 더 쓰기", "btn ghost small", function () {
        go(on + "#" + Date.now());
        setTimeout(function () { var t = box.querySelector(".jr-text"); if (t) t.focus(); }, 0);
      }));
    }

    if (canEdit()) {
      var pick = el("input"); pick.type = "file"; pick.accept = "image/*"; pick.multiple = true; pick.hidden = true;
      var add = button("사진 넣기", "btn ghost small", function () { pick.click(); });
      pick.addEventListener("change", async function () {
        var files = Array.prototype.slice.call(pick.files), bad = 0, mine = visit;
        pick.value = ""; add.disabled = true; say.textContent = "";
        uploading++;
        for (var i = 0; i < files.length; i++) {
          add.textContent = "올리는 중… " + (i + 1) + "/" + files.length;
          try {
            var src = await shrink(files[i]), id = newId();
            await window.EZSPACE.writeSealed(PICS + id + ".json", { src: src }, null);
            if (mine !== visit) { uploading--; return; }
            pics[id] = Promise.resolve(src);
            change(at, function (e) { e.pics.push(id); });
            paintShots(); paintDel();
          } catch (e) { bad++; }
        }
        uploading--;
        add.disabled = false; add.textContent = "사진 넣기";
        if (bad) say.textContent = "사진 " + bad + "장을 올리지 못했어요. 인터넷을 확인하거나 JPG, PNG로 다시 골라 주세요.";
        pump();
      });
      del = button("일기 지우기", "btn ghost small danger", function () {
        if (!del.dataset.sure) { del.dataset.sure = "1"; del.textContent = "이 일기를 지울까요?"; setTimeout(function () { delete del.dataset.sure; del.textContent = "일기 지우기"; }, 4000); return; }
        var ids = entry(at).pics;
        change(at, function (e) { e.text = ""; e.pics = []; });
        area.value = ""; grow(); paintShots(); paintDel(); dropPics(ids);
        if (keysOn(on).length) go(keysOn(on)[0]);
      });
      foot.appendChild(add); foot.appendChild(pick); foot.appendChild(say); foot.appendChild(del);
    }
    [area, shots, foot].forEach(function (n) { right.appendChild(n); });
    paintShots(); paintDel(); grow();
    page = {
      day: at,
      sync: function () {
        var t = entry(at).text;
        if (area.value !== t) {
          var tail = area.value.length - area.selectionStart, here = document.activeElement === area;
          area.value = t; grow();
          if (here) area.setSelectionRange(Math.max(0, t.length - tail), Math.max(0, t.length - tail));
        }
        paintShots(); paintDel();
      },
      marks: function () { if (left.isConnected && M[month] && !left.contains(document.activeElement)) paintLeft(left); }
    };
  }

  async function showAll() {
    var q = el("input", "cr-search"), count = el("p", "cr-sub"), list = el("div", "jr-all"), days = [];
    q.type = "search"; q.placeholder = "일기에서 찾기"; q.value = word; q.setAttribute("aria-label", "일기에서 찾기");
    box.appendChild(q); box.appendChild(count); box.appendChild(list);
    wait(list, "일기를 모으는 중입니다…");
    try {
      var names = await window.EZSPACE.list(DIR), months = names.map(function (n) { return n.replace(/\.json$/, ""); }).filter(function (n) { return /^\d{4}-\d\d$/.test(n); });
      Object.keys(M).forEach(function (k) { if (months.indexOf(k) < 0) months.push(k); });
      for (var i = 0; i < months.length; i += 6) await Promise.all(months.slice(i, i + 6).map(load));
      if (!list.isConnected) return;
      months.forEach(function (k) { Object.keys(M[k].days).forEach(function (d) { if (filled(M[k].days[d])) days.push(d); }); });
      days.sort(order);
    } catch (e) {
      if (!list.isConnected) return;
      list.textContent = "";
      list.appendChild(el("p", "dy-status error", "일기를 모으지 못했어요. 인터넷을 확인해 주세요."));
      list.appendChild(button("다시 불러오기", "btn ghost small", render));
      return;
    }
    function paint() {
      word = q.value;
      var w = word.trim().toLowerCase(), hit = days.filter(function (d) { return !w || entry(d).text.toLowerCase().indexOf(w) >= 0; }), last = "";
      count.textContent = w ? "찾은 일기 " + hit.length + "개" : days.length ? "일기 " + days.length + "개" : "";
      list.textContent = "";
      if (!hit.length) { list.appendChild(el("p", "cr-sub", w ? "그 말이 들어간 일기가 없어요." : "일기를 쓰면 여기에 모여요.")); return; }
      hit.forEach(function (d) {
        var e = entry(d), m = +d.slice(0, 4) + "년 " + +d.slice(5, 7) + "월", art = el("article", "jr-one"), body = el("div", "jr-body");
        if (m !== last) { list.appendChild(el("h3", "cr-group", m)); last = m; }
        var same = keysOn(dayOf(d)), no = same.length > 1 ? "일기 " + (same.indexOf(d) + 1) : "";
        var name = button(+dayOf(d).slice(8) + "일 (" + DAYS[dateOf(dayOf(d)).getDay()] + ")", "cr-from", function () { go(d); }, dayText(dayOf(d)) + " " + (no || "일기") + " 열기");
        if (no) name.appendChild(el("span", "cr-sub", no));
        art.appendChild(name);
        if (e.text.trim()) { var p = el("p"); lit(p, e.text.trim()); body.appendChild(p); }
        if (e.pics.length) body.appendChild(el("span", "cr-sub", "사진 " + e.pics.length + "장"));
        art.appendChild(body); list.appendChild(art);
      });
    }
    q.addEventListener("input", paint);
    paint();
  }

  // 이 화면에는 폴더가 없으므로, 끌어다 놓은 파일이 보이지 않는 폴더로 올라가지 않게 막습니다.
  ["dragover", "drop"].forEach(function (n) {
    document.addEventListener(n, function (e) {
      if (!e.dataTransfer || Array.prototype.indexOf.call(e.dataTransfer.types, "Files") < 0) return;
      e.preventDefault(); e.stopImmediatePropagation(); e.dataTransfer.dropEffect = "none";
    }, true);
  });

  /* ---------- 새 버전이 올라오면 저절로 바꾸기: 쓰는 중이면 단추로 알리고, 보던 날로 돌아옵니다 ---------- */
  var BACK = NAME + "-back", DONE = NAME + "-swap", newer = "";
  function sess(k, v) { try { if (v === undefined) return sessionStorage.getItem(k); if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) {} return null; }
  function busy() { return Object.keys(dirty).length > 0 || pumping || uploading > 0; }
  function idle() {
    var a = document.activeElement;
    return !busy() && !(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) && !document.querySelector(".modal")
      && !Array.prototype.some.call(document.querySelectorAll("#space input"), function (i) { return i.value; });
  }
  function reloadNew() {
    sess(DONE, newer);
    if (open) sess(BACK, JSON.stringify({ cur: cur, day: day, view: view }));
    location.reload();
  }
  function paintNew() {
    var bar = box.querySelector(".jr-bar");
    if (!newer || !bar || bar.querySelector(".cr-new")) return;
    bar.appendChild(button("새 버전이 나왔어요 · 새로고침", "btn small cr-new", async function () {
      pump();
      for (var i = 0; busy() && i < 100; i++) await new Promise(function (ok) { setTimeout(ok, 100); });
      if (!busy()) reloadNew();
    }));
  }
  async function lookForNew() {
    if (document.hidden || !MINE) return;
    try {
      if (!newer) {
        var v = ((await (await fetch("sw.js", { cache: "no-store" })).text()).match(/var V = "(\d+)"/) || [])[1];
        if (!v || v === MINE) return;
        var res = await fetch(NAME + ".html?v=" + v, { cache: "no-store" });
        if (!res.ok) return;
        var text = await res.clone().text();
        if (text.indexOf("journal.js?v=" + v) < 0) return;
        if (window.caches) await (await caches.open("ezsci-shell")).put(location.pathname, new Response(text, { headers: { "Content-Type": "text/html; charset=utf-8" } }));
        newer = v;
        if (navigator.serviceWorker) navigator.serviceWorker.getRegistration().then(function (g) { if (g) g.update(); }).catch(function () {});
      }
      if (idle() && sess(DONE) !== newer) reloadNew(); else paintNew();
    } catch (e) {}
  }
  setTimeout(lookForNew, 1500);
  setInterval(lookForNew, 60000);
  document.addEventListener("visibilitychange", lookForNew);

  /* ---------- 열고 닫기 ---------- */
  document.addEventListener("ezspace:open", function () {
    if (!window.EZSPACE || !window.EZSPACE.opened() || open) return;
    open = true; seenAt = Date.now();
    space.hidden = true; box.hidden = false;
    var b = null; try { b = JSON.parse(sess(BACK) || "null"); } catch (e) {}
    sess(BACK, null);
    cur = b && (b.cur || b.day) || iso(new Date()); day = dayOf(cur); month = day.slice(0, 7); view = b && b.view || "write";
    render();
  });
  // 저장이 덜 끝났을 때 잠그면, 저장을 마친 다음에 잠급니다
  document.addEventListener("click", async function (e) {
    var b = e.target.closest && e.target.closest("#site-lock");
    if (!b || !open || !busy()) return;
    e.stopImmediatePropagation(); e.preventDefault();
    pump();
    for (var i = 0; busy() && state[1] !== "error" && i < 300; i++) await new Promise(function (ok) { setTimeout(ok, 100); });
    if (!busy()) b.click();
  }, true);
  document.addEventListener("ezspace:lock", function () {
    visit++; open = false; M = {}; dirty = {}; pics = {}; page = null; word = ""; state = ["", ""]; statusEl = null; clearTimeout(timer);
    box.textContent = ""; box.hidden = true; space.hidden = false;
  });
})();
