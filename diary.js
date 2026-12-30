/* 예지의 업무 일지
   월별: 달력에서 날짜를 눌러 일정을 적습니다. 일별: 일정·할 일·메모를 적고 이달 일정을 모아 봅니다.
   내용은 잠긴 카테고리와 같은 비밀번호 열쇠로 암호화해서 data/diary.json 에 저장합니다. */
(function () {
  "use strict";
  var box = document.getElementById("diary");
  if (!box) return;
  var space = document.getElementById("space");
  var PATH = "data/diary.json";
  var DAYS = ["일", "월", "화", "수", "목", "금", "토"];
  var PAIR = 2, TODO_START = 3, SPLIT = 3;      // 처음에 보이는 칸 수: 일정은 색마다 2, 할 일 3, 쪼개기 3

  // { v, days:{ "YYYY-MM-DD": { ev:[{t, k}], slots:{ "09:00":"글" }, todo:[{t, d, in}], memo:"" } }, months:{ "YYYY-MM":"글" } }
  // 일정의 k: "me"면 이지(분홍), 없으면 학교(노랑). s: 1이면 아이폰 캘린더로 이미 보낸 일정
  // 할 일의 in: 1이면 바로 위 큰 할 일에 딸린 작은 할 일. c: 1이면 작은 할 일을 숨긴 큰 할 일
  var D = null, sha = null;
  var view = /[?&]today/.test(location.search) ? "day" : "month", day = today();
  var last = null;                        // 저장소에 있는 것으로 아는 마지막 내용
  var layers = [];                        // 화면에 아직 안 섞은 다른 기기의 내용: { s: 갈라지기 전, r: 다른 기기가 저장한 것 }
  var dirty = {}, timer = null, saving = false, again = false, late = false;
  var left = false;                       // 큰 할 일 모아보기: 남은 것만
  var only = "all";                       // 일정 모아보기: all | school | me
  var cellMax = 6;                        // 달력 한 칸에 보여 줄 줄 수
  var statusEl = null, gridEl = null, pop = null, state = ["", ""];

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
  // 그림 단추: 마우스를 올리면 무슨 단추인지 글로 뜹니다
  var ICONS = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15a1 1 0 0 1-1-1V6a2 2 0 0 1 2-2h8a1 1 0 0 1 1 1"/>',
    right: '<path d="M4 12h15M13 6l6 6-6 6"/>',
    tri: '<path d="M9 6l8 6-8 6z" fill="currentColor"/>'
  };
  function iconButton(icon, cls, fn, tip, aria) {
    var b = button("", cls, fn, aria);
    b.title = tip;
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[icon] + "</svg>";
    return b;
  }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function iso(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function today() { return iso(new Date()); }
  function parse(s) { var p = s.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function shift(s, n) { var d = parse(s); d.setDate(d.getDate() + n); return iso(d); }
  // 달을 옮길 때 31일 → 30일처럼 없는 날짜는 그 달의 마지막 날로 맞춥니다.
  function toMonth(y, m) {
    var last = new Date(y, m + 1, 0);
    return iso(new Date(last.getFullYear(), last.getMonth(), Math.min(parse(day).getDate(), last.getDate())));
  }
  function label(s) { var d = parse(s); return (d.getMonth() + 1) + "월 " + d.getDate() + "일 " + DAYS[d.getDay()] + "요일"; }
  function canEdit() { return !!(window.EZSPACE && window.EZSPACE.canEdit()); }
  function has(t) { return !!String(t || "").trim(); }

  /* ---------- 내용 읽고 쓰기 ---------- */
  function normalize(d) {
    return {
      v: 1,
      days: d && d.days && typeof d.days === "object" ? d.days : {},
      months: d && d.months && typeof d.months === "object" ? d.months : {}
    };
  }
  function rec(data, date) {
    var r = data.days[date] || (data.days[date] = {});
    if (!Array.isArray(r.ev)) r.ev = [];
    if (!Array.isArray(r.todo)) r.todo = [];
    if (!r.slots) r.slots = {};
    if (!r.memo) r.memo = "";
    return r;
  }
  function peek(date) { return D.days[date] || { ev: [], todo: [], slots: {}, memo: "" }; }
  // 일정은 늘 학교 먼저, 이지 다음 순서로 모읍니다. 같은 색끼리는 적은 순서 그대로입니다.
  function sorted(ev) {
    var list = (ev || []).filter(function (x) { return has(x.t); });
    return list.filter(function (x) { return x.k !== "me"; }).concat(list.filter(function (x) { return x.k === "me"; }));
  }
  function mixed(ev) {
    var list = (ev || []).filter(function (x) { return has(x.t); }), s = sorted(ev);
    return list.some(function (x, i) { return x !== s[i]; });
  }
  // 할 일의 빈 줄을 덜어 냅니다 (작은 할 일이 딸린 큰 할 일은 비어 있어도 남깁니다).
  function tidy(todo) {
    return (todo || []).filter(function (x) { return has(x.t) || !x.in; })
      .filter(function (x, i, t) { return has(x.t) || (t[i + 1] && t[i + 1].in); });
  }
  // 저장하기 전에 빈 줄과 빈 날을 덜어 냅니다.
  function packed() {
    var out = { v: 1, days: {}, months: {} };
    Object.keys(D.days).forEach(function (k) {
      var r = D.days[k], o = {};
      var ev = sorted(r.ev);
      var todo = tidy(r.todo);
      var slots = {};
      Object.keys(r.slots || {}).forEach(function (s) { if (has(r.slots[s])) slots[s] = r.slots[s]; });
      if (ev.length) o.ev = ev;
      if (todo.length) o.todo = todo;
      if (Object.keys(slots).length) o.slots = slots;
      if (has(r.memo)) o.memo = r.memo;
      if (Object.keys(o).length) out.days[k] = o;
    });
    Object.keys(D.months).forEach(function (m) { if (has(D.months[m])) out.months[m] = D.months[m]; });
    return out;
  }

  /* ---------- 저장 (적고 잠시 뒤 저절로) ---------- */
  function changed(date, part, slot) {
    dirty[[date, part, slot || ""].join("|")] = 1;
    status("저장 전", "");
    clearTimeout(timer);
    timer = setTimeout(save, 1500);
  }
  function flush() { if (Object.keys(dirty).length) { clearTimeout(timer); save(); } }
  /* 두 기기에서 함께 적어도 어느 쪽 글도 사라지지 않게 합칩니다.
     s: 갈라지기 전 내용, m: 이 화면의 내용, r: 다른 기기가 저장한 내용 */
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function mergeText(s, m, r) {
    s = s || ""; m = m || ""; r = r || "";
    if (r === s || r === m) return m;
    if (m === s) return r;
    return m + "\n" + r;
  }
  function mergeList(s, m, r) {
    s = s || []; m = m || []; r = r || [];
    if (same(r, s) || same(r, m)) return m;
    if (same(m, s)) return r;
    function find(list, x) { for (var i = 0; i < list.length; i++) if (list[i].t === x.t && !list[i].in === !x.in) return i; return -1; }
    var out = [];
    m.forEach(function (x) {
      var i = find(s, x), j = find(r, x);
      if (has(x.t) && i >= 0 && same(s[i], x)) { if (j >= 0) out.push(r[j]); return; }   // 여기서 안 고친 줄은 저쪽을 따릅니다 (저쪽에서 지웠으면 뺍니다)
      out.push(x);
    });
    r.forEach(function (x, n) {
      if (!has(x.t) || find(s, x) >= 0 || find(m, x) >= 0) return;
      var at = n ? find(out, r[n - 1]) : -1;
      if (at >= 0) out.splice(at + 1, 0, x); else out.push(x);
    });
    return out;
  }
  function merge(s, m, r) {
    if (same(r, s)) return m;
    var out = { v: 1, days: {}, months: {} };
    function keys(a, b) { return Object.keys(Object.assign({}, a, b)); }
    keys(m.days, r.days).forEach(function (k) {
      var S = s.days[k] || {}, M = m.days[k] || {}, R = r.days[k] || {}, o = {}, slots = {};
      var ev = mergeList(S.ev, M.ev, R.ev), todo = mergeList(S.todo, M.todo, R.todo), memo = mergeText(S.memo, M.memo, R.memo);
      keys(M.slots, R.slots).forEach(function (t) {
        var v = mergeText((S.slots || {})[t], (M.slots || {})[t], (R.slots || {})[t]);
        if (has(v)) slots[t] = v;
      });
      if (ev.length) o.ev = ev;
      if (todo.length) o.todo = todo;
      if (Object.keys(slots).length) o.slots = slots;
      if (has(memo)) o.memo = memo;
      if (Object.keys(o).length) out.days[k] = o;
    });
    keys(m.months, r.months).forEach(function (k) {
      var v = mergeText(s.months[k], m.months[k], r.months[k]);
      if (has(v)) out.months[k] = v;
    });
    return out;
  }
  function copy(o) { return JSON.parse(JSON.stringify(o)); }
  async function save() {
    if (!D) return;
    if (saving) { again = true; return; }
    if (!Object.keys(dirty).length) return;
    saving = true;
    var sent = dirty;
    dirty = {};
    status("저장하는 중…", "");
    try {
      for (var tries = 0; ; tries++) {
        var mine = copy(packed()), out = copy(layers.reduce(function (m, l) { return merge(l.s, m, l.r); }, mine));
        try { sha = await window.EZSPACE.writeSealed(PATH, out, sha); break; }
        catch (e) {
          if (!e || e.message !== "conflict" || tries > 2) throw e;
          var f = await window.EZSPACE.readSealed(PATH);
          if (!D) return;
          sha = f && f.sha;
          var theirs = normalize(f && f.data);
          layers.push({ s: last, r: theirs });
          last = theirs;
        }
      }
      if (!D) return;
      last = out;
      if (same(out, mine)) layers = []; else late = true;   // 저쪽 글이 섞였으면 글 쓰기를 마친 뒤 화면에 보여 줍니다
      var t = new Date();
      if (!Object.keys(dirty).length) status("저장됨 " + pad(t.getHours()) + ":" + pad(t.getMinutes()), "ok");
      refreshLate();
    } catch (e) {
      Object.keys(sent).forEach(function (k) { dirty[k] = 1; });
      status(e && e.message === "token" ? "저장 권한이 없어요. 다시 로그인해 주세요." : "저장하지 못했어요. 인터넷을 확인해 주세요.", "error");
    } finally {
      saving = false;
      if (again) { again = false; save(); }
    }
  }
  // 다른 기기의 내용이 섞였을 때: 글을 쓰는 중이면 끊지 않고, 칸에서 나오면 화면을 새로 그립니다.
  function writing() { var a = document.activeElement; return !!a && a.tagName === "TEXTAREA"; }
  function refreshLate() { if (late && D && !writing() && !Object.keys(dirty).length) { late = false; layers = []; D = copy(last); render(); } }
  function status(text, kind) {
    state = [text, kind];
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = "dy-status" + (kind ? " " + kind : "");
    if (kind === "error") statusEl.appendChild(button("다시 저장", "btn ghost small", flush));
  }
  window.addEventListener("beforeunload", function (e) {
    if (Object.keys(dirty).length || saving) { e.preventDefault(); e.returnValue = ""; }
  });
  document.addEventListener("visibilitychange", function () { if (document.hidden) flush(); });
  document.addEventListener("focusout", function () { setTimeout(function () { flush(); refreshLate(); }, 0); });

  /* ---------- 글 칸: 길게 적으면 아래로 늘어나고, Enter를 누르면 다음 칸으로 ---------- */
  function grow(a) { a.style.height = "auto"; if (a.scrollHeight) a.style.height = a.scrollHeight + "px"; }
  function area(value, aria, onInput, oneLine) {
    var a = el("textarea", "dy-in");
    a.rows = 1; a.value = value || ""; a.disabled = !canEdit();
    a.setAttribute("aria-label", aria);
    a.addEventListener("input", function () { onInput(a.value); grow(a); });
    if (oneLine) {
      var move = function (step) {
        if (step > 0 && typeof oneLine === "function" && oneLine()) return;
        var all = Array.prototype.filter.call(a.closest(".dy-lines").querySelectorAll(".dy-in"), function (x) { return x.offsetParent; });
        var to = all[all.indexOf(a) + step];
        if (to) to.focus();
      };
      a.addEventListener("keydown", function (e) {
        if (e.isComposing || e.keyCode === 229) return;
        var arrow = (e.key === "ArrowDown" || e.key === "ArrowUp") && a.value.indexOf("\n") < 0 && a.clientHeight < 44;
        if (e.key !== "Enter" && !arrow) return;
        e.preventDefault();
        if (e.key === "Enter") move(1);
        else { var all = Array.prototype.filter.call(a.closest(".dy-lines").querySelectorAll(".dy-in"), function (x) { return x.offsetParent; }), to = all[all.indexOf(a) + (e.key === "ArrowUp" ? -1 : 1)]; if (to) to.focus(); }
      });
      // 한글을 조합하던 중에 Enter를 눌러도 줄이 바뀌지 않고 다음 칸으로 갑니다.
      a.addEventListener("beforeinput", function (e) {
        if (e.inputType !== "insertLineBreak" && e.inputType !== "insertParagraph") return;
        e.preventDefault();
        setTimeout(function () { if (document.activeElement === a) move(1); }, 0);
      });
    }
    return a;
  }
  // 일정 줄 묶음. pair: 학교·이지 칸을 PAIR개씩 먼저 놓고 + 버튼으로만 늘립니다 (일별 페이지).
  function lines(part, date, min, name, onChange, blankKind, pair) {
    var ul = el("ul", "dy-lines dy-" + part);
    if (part === "ev" && D.days[date]) rec(D, date).ev = sorted(D.days[date].ev);
    if (pair) {
      var ev = rec(D, date).ev, sch = ev.filter(function (x) { return x.k !== "me"; }), mine = ev.filter(function (x) { return x.k === "me"; });
      while (sch.length < PAIR) sch.push({ t: "" });
      while (mine.length < PAIR) mine.push({ t: "", k: "me" });
      rec(D, date).ev = sch.concat(mine);
    }
    // 학교·이지가 섞였으면 순서를 맞춰 다시 그립니다. 새 줄 묶음을 돌려줍니다.
    function arrange(kind) {
      if (part !== "ev" || !mixed(peek(date).ev)) return null;
      var fresh = lines(part, date, min, name, onChange, kind, pair);
      ul.replaceWith(fresh); growAll(fresh); changed(date, part);
      return fresh;
    }
    function touch() { changed(date, part); if (onChange) onChange(); }
    function put(i, own) {
      var list = rec(D, date)[part];
      if (pair) { if (list.indexOf(own) < 0) list.push(own); return own; }
      while (list.length <= i) list.push({ t: "" });
      return list[i];
    }
    // kind: 새로 생기는 빈 줄의 색 ("me"면 이지)
    function add(i, kind0) {
      var it = (peek(date)[part] || [])[i] || { t: "", k: kind0 };
      var li = el("li");
      var kind = button("", "dy-kind", function () {
        var x = put(i, it);
        if (li.classList.contains("me")) delete x.k; else x.k = "me";
        paintKind(x.k);
        if (has(x.t)) touch();
        var fresh = arrange(x.k);
        if (fresh) { fresh.children[peek(date).ev.indexOf(x)].querySelector(".dy-in").focus({ preventScroll: true }); return; }
        li.querySelector(".dy-in").focus({ preventScroll: true });   // 바로 이어서 적을 수 있게
      });
      var paintKind = function (k) {
        kind.textContent = k === "me" ? "이지" : "학교";
        kind.classList.toggle("me", k === "me");
        li.classList.toggle("me", k === "me");
        kind.setAttribute("aria-label", (i + 1) + "번째 일정: " + (k === "me" ? "이지, 누르면 학교로" : "학교, 누르면 이지로") + " 바꾸기");
      };
      li.setKind = paintKind;
      kind.disabled = !canEdit();
      paintKind(it.k);
      li.appendChild(kind);
      var a = area(it.t, (i + 1) + "번째 " + name, function (v) {
        var x = put(i, it), me = li.classList.contains("me");
        x.t = v;
        if (part === "ev") { delete x.s; if (me) x.k = "me"; else delete x.k; }
        li.classList.toggle("filled", has(v)); touch();
        if (!pair && has(v) && i === ul.children.length - 1) add(i + 1, me ? "me" : "");
      }, function () {
        var fresh = arrange(li.classList.contains("me") ? "me" : "");
        if (!fresh) return false;
        if (pair) {
          var k = li.classList.contains("me") ? "me" : "", at = -1;
          peek(date).ev.forEach(function (x, n) { if (at < 0 && !has(x.t) && (x.k || "") === k) at = n; });
          if (at < 0) fresh.addLine(k); else fresh.children[at].querySelector(".dy-in").focus({ preventScroll: true });
          return true;
        }
        fresh.children[peek(date).ev.length].querySelector(".dy-in").focus({ preventScroll: true });
        return true;
      });
      li.appendChild(a);
      li.classList.toggle("filled", has(it.t));
      if (canEdit()) li.appendChild(button("×", "dy-x", function () {
        var all = rec(D, date)[part], at = pair ? all.indexOf(it) : i;
        if (at >= 0) all.splice(at, 1);
        touch();
        var fresh = lines(part, date, min, name, onChange, "", pair);
        ul.replaceWith(fresh); growAll(fresh);
      }, (i + 1) + "번째 " + name + " 지우기"));
      ul.appendChild(li);
    }
    var n = pair ? peek(date).ev.length : Math.max(min, (peek(date)[part] || []).length + 1);
    for (var i = 0; i < n; i++) add(i, i === (peek(date)[part] || []).length ? blankKind : "");
    ul.addLine = function (kind) {
      var fresh = arrange(kind);
      if (fresh) { fresh.addLine(kind); return; }
      if (pair) {   // 그 색 묶음의 맨 끝에 한 칸
        var list = rec(D, date).ev, at = list.length;
        if (kind !== "me") for (var n = 0; n < list.length; n++) if (list[n].k === "me") { at = n; break; }
        list.splice(at, 0, kind === "me" ? { t: "", k: "me" } : { t: "" });
        add(at);
        var made = ul.lastChild;
        ul.insertBefore(made, ul.children[at]);
        made.querySelector(".dy-in").focus({ preventScroll: true });
        return;
      }
      // 맨 끝에 저절로 생긴 빈 줄이 있으면 그 줄을 먼저 씁니다.
      var end = ul.lastChild, a = end && end.querySelector(".dy-in");
      var same = end && end.classList.contains("me") === (kind === "me");
      if (end && !has(a.value) && !end.byHand && !(same && ul.contains(document.activeElement) && document.activeElement === a)) end.setKind(kind);
      else add(ul.children.length, kind);
      ul.lastChild.byHand = true;
      ul.lastChild.querySelector(".dy-in").focus({ preventScroll: true });
      ul.lastChild.scrollIntoView({ block: "nearest" });
    };
    return ul;
  }
  // root 안의 일정 줄 묶음에 한 줄을 더하는 '+ 학교', '+ 이지' 단추
  function addButtons(root) {
    var more = el("div", "dy-add");
    [["", "+ 학교"], ["me", "+ 이지"]].forEach(function (k) {
      more.appendChild(button(k[1], "dy-add-btn " + k[0], function () { root.querySelector(".dy-ev").addLine(k[0]); fitPop(); }, k[1].slice(2) + " 일정 한 줄 추가"));
    });
    more.addEventListener("mousedown", function (e) { e.preventDefault(); });
    return more;
  }
  function growAll(root) { Array.prototype.forEach.call(root.querySelectorAll(".dy-in"), grow); }

  /* ---------- 할 일: 큰 할 일을 '쪼개기'로 작은 할 일들로 나눕니다 ---------- */
  // i번째 큰 할 일에 딸린, 글이 있는 작은 할 일들
  function smallOf(todo, i) {
    var out = [];
    for (var n = i + 1; todo[n] && todo[n].in; n++) if (has(todo[n].t)) out.push(todo[n]);
    return out;
  }
  // 할 일 n줄을(작은 할 일까지) 다른 날의 할 일 맨 뒤로 옮깁니다.
  function moveTodo(from, to, i, n) {
    var a = rec(D, from).todo, b = rec(D, to).todo;
    while (b.length && !has(b[b.length - 1].t)) b.pop();
    a.splice(i, n).forEach(function (x) { if (has(x.t)) b.push(x); });
    changed(from, "todo"); changed(to, "todo");
    paintTasks(box.querySelector(".dy-tasks"));
    tell(to, "로 옮겼어요.");
  }
  // 큰 할 일을 다른 날에 복제합니다. 원래 것은 그대로 두고, 작은 할 일도 체크 표시까지 모두 함께 갑니다.
  function copyTodo(from, to, i) {
    var a = rec(D, from).todo, b = rec(D, to).todo;
    while (b.length && !has(b[b.length - 1].t)) b.pop();
    [a[i]].concat(smallOf(a, i)).forEach(function (x) { b.push(copy(x)); });
    changed(to, "todo");
    paintTasks(box.querySelector(".dy-tasks"));
    tell(to, "에 복제했어요.");
  }
  function tell(to, text) {
    var note = box.querySelector(".dy-moved");
    note.textContent = "";
    note.hidden = false;
    note.appendChild(el("span", null, label(to) + text));
    note.appendChild(button("그날 보기", "btn ghost small", function () { go("day", to); }));
  }
  // 어느 날로 보낼지 묻는 줄을 after 바로 아래에 엽니다. 다시 누르면 닫힙니다.
  function askMove(after, date, verb, done) {
    var open = box.querySelector(".dy-ask"), again = open && open.previousSibling === after && open.dataset.verb === verb;
    if (open) open.remove();
    if (again) return;
    var ask = el(after.tagName === "LI" ? "li" : "div", "dy-ask"), pick = el("input", "att-pick");
    ask.dataset.verb = verb;
    pick.type = "date"; pick.value = shift(date, 1);
    pick.setAttribute("aria-label", verb + " 날짜");
    ask.appendChild(pick);
    ask.appendChild(button(verb, "btn small", function () {
      if (!pick.value || pick.value === date) { pick.focus(); return; }
      ask.remove(); done(pick.value);
    }));
    ask.appendChild(button("취소", "btn ghost small", function () { ask.remove(); }));
    after.after(ask);
  }
  function repaint(ul) {
    Array.prototype.forEach.call(ul.querySelectorAll(":scope > li:not(.dy-ask)"), function (li) { li.paint(); });
    growAll(ul);
  }
  // 제목 옆 단추: 그날의 작은 할 일을 한 번에 숨기거나 펼칩니다
  function parents(date) { return (peek(date).todo || []).filter(function (x, i, t) { return !x.in && smallOf(t, i).length; }); }
  function paintFold() {
    var b = box.querySelector(".dy-fold");
    if (!b) return;
    var list = parents(day);
    b.hidden = !list.length;
    b.textContent = list.some(function (x) { return !x.c; }) ? "모두 숨기기" : "모두 펼치기";
  }
  function foldAll() {
    var list = parents(day), hide = list.some(function (x) { return !x.c; });
    list.forEach(function (x) { if (hide) x.c = 1; else delete x.c; });
    changed(day, "todo"); paintFold(); repaint(box.querySelector(".dy-todo"));
  }
  // 할 일을 남은 일 → 빈칸 → 완료한 일 순서로 모읍니다. 작은 할 일은 큰 할 일을 따라다니고, 같은 묶음 안의 순서는 그대로입니다.
  function doneLast(todo) {
    var open = [], blank = [], done = [], to = open;
    (todo || []).forEach(function (x, i, t) {
      if (!x.in || !i) to = has(x.t) || (t[i + 1] && t[i + 1].in) ? (x.d ? done : open) : blank;
      to.push(x);
    });
    return { open: open, blank: blank, done: done, all: open.concat(blank, done) };
  }
  function todoLines(date) {
    var ul = el("ul", "dy-lines dy-todo");
    // 큰 할 일은 세 칸으로 시작하고, 그 뒤로는 '+ 할 일 추가'를 눌러야만 늘어납니다.
    (function () {
      var g = doneLast(peek(date).todo), n = g.all.filter(function (x) { return !x.in; }).length;
      for (; n < TODO_START; n++) g.blank.push({ t: "" });
      rec(D, date).todo = g.open.concat(g.blank, g.done);
    })();
    function rowsOf(u) { return u.querySelectorAll(":scope > li:not(.dy-ask)"); }
    function put(i) {
      var list = rec(D, date).todo;
      while (list.length <= i) list.push({ t: "" });
      return list[i];
    }
    function end(i) { var t = rec(D, date).todo, n = i + 1; while (t[n] && t[n].in) n++; return n; }   // 딸린 작은 할 일 다음 자리
    function big(i) { var t = rec(D, date).todo; while (i > 0 && t[i].in) i--; return i; }
    function touch() { changed(date, "todo"); paintTasks(box.querySelector(".dy-tasks")); paintFold(); }
    // at: 다시 그린 뒤 커서를 둘 줄 (순서가 바뀌어도 그 줄을 따라갑니다)
    function redraw(at) {
      var item = at === undefined ? null : rec(D, date).todo[at];
      var fresh = todoLines(date);
      ul.replaceWith(fresh); growAll(fresh);
      at = item ? rec(D, date).todo.indexOf(item) : -1;
      if (at < 0 || !fresh.children[at]) return;
      fresh.children[at].querySelector(".dy-in").focus({ preventScroll: true });
      fresh.children[at].scrollIntoView({ block: "nearest" });
    }
    // 체크가 바뀌면 완료한 일을 맨 아래로 보내고, 줄이 옮겨 가는 모습을 보여 줍니다
    ul.settle = function () {
      var was = new Map(), list = rec(D, date).todo;
      Array.prototype.forEach.call(rowsOf(ul), function (li, i) { if (list[i]) was.set(list[i], li.getBoundingClientRect().top); });
      redraw();
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      list = rec(D, date).todo;
      Array.prototype.forEach.call(rowsOf(box.querySelector(".dy-todo")), function (li, i) {
        var gap = (was.has(list[i]) ? was.get(list[i]) : 0) - li.getBoundingClientRect().top;
        if (was.has(list[i]) && gap && li.animate) li.animate([{ transform: "translateY(" + gap + "px)" }, { transform: "none" }], { duration: 280, easing: "ease-out" });
      });
    };
    function insertSmall(at) {
      var t = rec(D, date).todo;
      if (!(t[at] && t[at].in && !has(t[at].t))) t.splice(at, 0, { t: "", in: 1 });
      redraw(at);
    }
    // 처음 누르면 작은 할 일 칸이 세 개 생기고, 그다음부터는 누를 때마다 맨 아래에 하나씩 늘어납니다. 커서는 첫 빈칸에 둡니다.
    function split(i) {
      var me = put(i), t = rec(D, date).todo, first = -1;
      if (me.d) { me.d = false; touch(); }
      if (me.c) { delete me.c; touch(); }
      for (var n = i + 1; n < end(i); n++) if (first < 0 && !has(t[n].t)) first = n;
      var at = end(i), more = at === i + 1 ? SPLIT : 1;
      while (more--) t.splice(at, 0, { t: "", in: 1 });
      redraw(first < 0 ? at : first);
    }
    function add(i) {
      var it = (peek(date).todo || [])[i] || { t: "" }, small = !!it.in;
      var name = (i + 1) + "번째 줄 " + (small ? "작은 할 일" : "할 일");
      var li = el("li", small ? "small" : "");
      var cb = el("input", "dy-check"), prog = el("span", "dy-prog"), tri = iconButton("tri", "dy-tri", function () {
        var x = put(i);
        if (x.c) delete x.c; else x.c = 1;
        touch();
        repaint(ul);
      }, "", "");
      cb.type = "checkbox"; cb.disabled = !canEdit();
      cb.setAttribute("aria-label", name + " 완료");
      li.paint = function () {
        var x = (peek(date).todo || [])[i] || { t: "" };
        cb.checked = !!x.d;
        li.classList.toggle("done", !!x.d);
        li.classList.toggle("filled", has(x.t));
        var kids = small ? [] : smallOf(peek(date).todo || [], i);
        prog.textContent = kids.length ? kids.filter(function (k) { return k.d; }).length + "/" + kids.length : "";
        tri.classList.toggle("none", !kids.length);
        tri.disabled = !kids.length;
        tri.setAttribute("aria-expanded", String(!x.c));
        tri.setAttribute("aria-label", "작은 할 일 " + kids.length + "개 " + (x.c ? "펼치기" : "숨기기"));
        tri.title = x.c ? "작은 할 일 펼치기" : "작은 할 일 숨기기";
        if (small) li.hidden = !!rec(D, date).todo[big(i)].c;
      };
      cb.addEventListener("change", function () {
        put(i).d = cb.checked;
        var moved = !small;
        if (small) {   // 작은 할 일을 모두 끝내면 큰 할 일도 저절로 완료됩니다
          var b = big(i), t = rec(D, date).todo, all = smallOf(t, b).every(function (k) { return k.d; });
          moved = !!t[b].d !== all;
          t[b].d = all;
          rowsOf(ul)[b].paint();
        }
        touch(); li.paint();
        if (moved) ul.settle();
      });
      if (!small) li.appendChild(tri);
      li.appendChild(cb);
      li.appendChild(area(it.t, name, function (v) {
        put(i).t = v; touch(); li.paint();
        if (small) rowsOf(ul)[big(i)].paint();
      }, function () {   // Enter
        if (!small) return false;
        if (has(put(i).t)) insertSmall(i + 1);
        else {
          var t = rec(D, date).todo, n = 0;
          while (t[i + n] && t[i + n].in && !has(t[i + n].t)) n++;
          t.splice(i, n); touch(); redraw(i);
        }   // 빈 작은 할 일에서 Enter: 쪼개기를 마치고 다음 할 일로
        return true;
      }));
      li.appendChild(prog);
      if (canEdit()) {
        if (!small) li.appendChild(iconButton("right", "dy-split dy-move", function () {
          askMove(li, date, "이 날로 옮기기", function (to) { moveTodo(date, to, i, end(i) - i); redraw(); });
        }, "다른 날로 옮기기", name + " 다른 날로 옮기기"));
        if (!small) li.insertBefore(iconButton("copy", "dy-split dy-copy", function () {
          askMove(li, date, "이 날에 복제", function (to) { copyTodo(date, to, i); });
        }, "다른 날에 복제", name + " 다른 날에 복제"), li.lastChild);
        if (!small) li.insertBefore(iconButton("plus", "dy-split", function () { split(i); }, "작은 할 일 추가", name + "에 작은 할 일 추가"), li.querySelector(".dy-copy"));
        var x = button("×", "dy-x", function () {
          var n = small ? 1 : end(i) - i;
          if (!small && smallOf(rec(D, date).todo, i).length && !x.classList.contains("sure")) {
            x.classList.add("sure"); x.textContent = "모두 지우기";
            setTimeout(function () { x.classList.remove("sure"); x.textContent = "×"; }, 4000);
            return;
          }
          rec(D, date).todo.splice(i, n); touch(); redraw();
        }, name + " 지우기");
        li.appendChild(x);
        li.insertBefore(prog, x);   // 진행 표시는 그림 단추들 뒤, 지우기 앞
      }
      ul.appendChild(li);
      li.paint();
    }
    // '+ 할 일 추가': 남은 일 아래(완료한 일 위)에 한 칸을 더하고, 커서는 첫 빈칸에 둡니다
    ul.addTodo = function () {
      var list = rec(D, date).todo;
      list.push({ t: "" });
      redraw(list.indexOf(doneLast(list).blank[0]));
      paintFold();
    };
    var n = rec(D, date).todo.length;
    for (var i = 0; i < n; i++) add(i);
    return ul;
  }

  /* ---------- 화면 ---------- */
  function go(v, d) { flush(); view = v; if (d) day = d; closePop(); render(); }
  function render() {
    if (!D) return;
    closePop();
    box.textContent = "";
    box.hidden = false;
    var d = parse(day), y = d.getFullYear(), m = d.getMonth(), monthly = view === "month";

    var bar = el("div", "dy-bar");
    function step(n) { go(view, monthly ? toMonth(y, m + n) : shift(day, n)); }
    bar.appendChild(button("‹", "att-nav", function () { step(-1); }, monthly ? "지난달" : "전날"));
    bar.appendChild(button("›", "att-nav", function () { step(1); }, monthly ? "다음 달" : "다음 날"));
    bar.appendChild(el("h2", "dy-title", monthly ? y + "년 " + (m + 1) + "월" : label(day)));
    bar.appendChild(button("오늘", "btn ghost small", function () { go(view, today()); }));
    statusEl = el("span", "dy-status");
    statusEl.setAttribute("role", "status");
    bar.appendChild(statusEl);
    if (canEdit()) status(state[0], state[1]); else statusEl.textContent = "보기 전용입니다. 다시 로그인하면 적을 수 있어요.";
    var sw = el("div", "dy-switch");
    [["month", "월별"], ["day", "일별"]].forEach(function (x) {
      var b = button(x[1], "", function () { go(x[0]); });
      b.setAttribute("aria-pressed", String(view === x[0]));
      sw.appendChild(b);
    });
    bar.appendChild(sw);
    box.appendChild(bar);
    if (window.EZNOTIFY) box.appendChild(window.EZNOTIFY.mount(bar, sw));   // 할 일 알림 (notify.js)

    // 다이어리 옆면처럼 달마다 붙은 색인
    var book = el("div", "dy-book");
    var tabs = el("nav", "dy-tabs");
    tabs.setAttribute("aria-label", y + "년 달 고르기");
    for (var i = 0; i < 12; i++) (function (i) {
      var t = button("", "dy-tab", function () { go("month", toMonth(y, i)); }, (i + 1) + "월");
      t.appendChild(document.createTextNode(i + 1));
      t.appendChild(el("span", null, "월"));
      if (i === m) t.setAttribute("aria-current", "true");
      tabs.appendChild(t);
    })(i);
    paintNew();
    book.appendChild(tabs);
    book.appendChild(monthly ? monthPage(y, m) : dayPages());
    box.appendChild(book);
    fitBook(); growAll(book); paintFold();
    requestAnimationFrame(toDay);
  }

  /* 컴퓨터에서는 노트가 화면 아래 끝에 딱 맞게 들어옵니다. 내용이 더 길면 노트 안에서 넘겨 봅니다. */
  function wide() { return window.innerWidth > 900; }
  function fitBook() {
    var page = box.querySelector(".dy-spread, .dy-month");
    if (!page) return;
    var top = page.getBoundingClientRect().top + window.scrollY;
    page.style.height = wide() ? Math.max(440, window.innerHeight - top - 14) + "px" : "";
    if (view === "month") paintGrid();
  }
  window.addEventListener("resize", function () { if (D && !pop) fitBook(); });

  function monthPage(y, m) {
    var page = el("div", "dy-page dy-month"), cal = el("div", "dy-cal");
    page.appendChild(cal);
    var key0 = el("div", "dy-legend"), send = el("div", "dy-send");
    send.hidden = true;
    var sendBtn = button("아이폰 캘린더로 보내기", "btn ghost small", function () {
      send.hidden = !send.hidden;
      sendBtn.setAttribute("aria-expanded", String(!send.hidden));
      if (!send.hidden) paintSend(send, y + "-" + pad(m + 1), false);
      paintGrid();
    });
    sendBtn.setAttribute("aria-expanded", "false");
    key0.appendChild(sendBtn);
    key0.appendChild(el("span", "", "학교"));
    key0.appendChild(el("span", "me", "이지"));
    cal.appendChild(key0);
    cal.appendChild(send);
    var week = el("div", "dy-week");
    DAYS.forEach(function (n, i) { week.appendChild(el("span", i === 0 ? "sun" : i === 6 ? "sat" : "", n)); });
    cal.appendChild(week);
    gridEl = el("div", "dy-grid");
    cal.appendChild(gridEl);
    paintGrid();
    var key = y + "-" + pad(m + 1);
    var memo = el("div", "dy-memo");
    memo.appendChild(el("h3", null, "이달의 메모"));
    memo.appendChild(area(D.months[key], "이달의 메모", function (v) { D.months[key] = v; changed(key, "month"); }));
    page.appendChild(memo);
    return page;
  }
  function paintGrid() {
    if (!gridEl) return;
    gridEl.textContent = "";
    var d = parse(day), m = d.getMonth();
    var first = new Date(d.getFullYear(), m, 1);
    // 칸 높이에 들어가는 만큼만 보여 주고 나머지는 '+n개'로 줄입니다.
    var weeks = Math.ceil((first.getDay() + new Date(d.getFullYear(), m + 1, 0).getDate()) / 7);
    gridEl.style.gridTemplateRows = wide() ? "repeat(" + weeks + ", minmax(0, 1fr))" : "";
    cellMax = wide() && gridEl.isConnected ? Math.max(1, Math.floor((gridEl.clientHeight / weeks - 25) / 18)) : 6;
    var count = Math.ceil((first.getDay() + new Date(d.getFullYear(), m + 1, 0).getDate()) / 7) * 7;
    var cur = shift(iso(first), -first.getDay());
    for (var i = 0; i < count; i++, cur = shift(cur, 1)) gridEl.appendChild(cell(cur, parse(cur).getMonth() !== m));
  }
  function cell(date, out) {
    var d = parse(date), r = peek(date);
    var c = el("div", "dy-cell" + (out ? " out" : "") + (date === today() ? " today" : "") + (d.getDay() === 0 ? " sun" : d.getDay() === 6 ? " sat" : ""));
    c.dataset.date = date;
    var top = el("div", "dy-cell-top");
    top.appendChild(button(d.getDate(), "dy-num", function (e) { e.stopPropagation(); go("day", date); }, label(date) + " 하루 페이지 열기"));
    if (canEdit()) top.appendChild(button("+", "dy-plus", function (e) { e.stopPropagation(); openPop(date); }, label(date) + " 일정 적기"));
    c.appendChild(top);
    var list = [];
    sorted(r.ev).forEach(function (x) { list.push([x.k === "me" ? "ev me" : "ev", x.t]); });
    Object.keys(r.slots || {}).sort().forEach(function (s) { if (has(r.slots[s])) list.push(["time", r.slots[s], s]); });
    doneLast(r.todo).all.forEach(function (x, i, t) {
      if (x.in || !has(x.t)) return;
      var n = smallOf(t, i);
      list.push([x.d ? "todo done" : "todo", x.t + (n.length ? " " + n.filter(function (k) { return k.d; }).length + "/" + n.length : "")]);
    });
    if (has(r.memo)) list.push(["memo", r.memo.trim().split("\n")[0]]);
    var MAX = cellMax;
    list.slice(0, list.length > MAX ? Math.max(1, MAX - 1) : MAX).forEach(function (x) {
      var n = el("span", "dy-chip " + x[0]);
      if (x[2]) n.appendChild(el("b", null, x[2]));
      n.appendChild(document.createTextNode(x[1]));
      c.appendChild(n);
    });
    if (list.length > MAX) c.appendChild(el("span", "dy-more", "+" + (list.length - Math.max(1, MAX - 1)) + "개"));
    c.addEventListener("click", function () { if (canEdit()) openPop(date); else go("day", date); });
    return c;
  }

  /* 달력에서 날짜를 누르면 뜨는 작은 쪽지 */
  function openPop(date) {
    closePop();
    var at = gridEl.querySelector('[data-date="' + date + '"]');
    if (!at) return;
    var r = at.getBoundingClientRect();
    at.classList.add("picked");
    pop = el("div", "dy-pop");
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", label(date) + " 일정");
    var head = el("div", "dy-pop-head");
    head.appendChild(el("strong", null, label(date)));
    head.appendChild(button("×", "dy-close", function () { closePop(); }, "닫기"));
    pop.appendChild(head);
    pop.appendChild(lines("ev", date, 0, "일정", function () {
      paintGrid();
      var now = gridEl.querySelector('[data-date="' + date + '"]');
      if (now) now.classList.add("picked");
      setTimeout(fitPop, 0);
    }, "", true));
    var more = addButtons(pop);
    pop.appendChild(more);
    pop.appendChild(button("하루 페이지에 자세히 적기", "btn ghost small", function () { go("day", date); }));
    box.appendChild(pop);
    growAll(pop);
    if (window.innerWidth > 700) {   // 핸드폰에서는 화면 위쪽에 붙습니다
      var w = pop.offsetWidth, ph = pop.offsetHeight;
      var x = r.right + 8 + w < window.innerWidth ? r.right + 8 : r.left - w - 8;
      pop.style.left = Math.max(8, x) + "px";
      pop.style.top = Math.max(8, Math.min(r.top, window.innerHeight - ph - 8)) + "px";
    }
    var empty = Array.prototype.filter.call(pop.querySelectorAll(".dy-in"), function (a) { return !a.value; })[0];
    if (empty) empty.focus({ preventScroll: true });
  }
  // 줄이 늘어나도 쪽지가 화면 아래로 넘치지 않게 끌어 올립니다.
  function fitPop() {
    if (!pop || window.innerWidth <= 700) return;
    var top = Math.max(8, window.innerHeight - pop.offsetHeight - 8);
    if (pop.offsetTop > top) pop.style.top = top + "px";
  }
  function closePop() {
    if (!pop) return;
    var p = pop; pop = null; p.remove();
    var on = gridEl && gridEl.querySelector(".picked");
    if (on) on.classList.remove("picked");
    flush();
  }
  document.addEventListener("pointerdown", function (e) {
    if (pop && !pop.contains(e.target) && !(e.target.closest && e.target.closest(".dy-cell"))) closePop();
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !e.isComposing) closePop(); });

  /* ---------- 아이폰 캘린더로 보내기: 이달 일정을 캘린더 파일(.ics)로 만듭니다 ---------- */
  var IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  function monthEvents(month, kind, all) {
    var out = [];
    Object.keys(D.days).sort().forEach(function (date) {
      if (date.slice(0, 7) !== month) return;
      sorted(D.days[date].ev).forEach(function (x) {
        if ((x.s && !all) || (kind === "me" && x.k !== "me") || (kind === "school" && x.k === "me")) return;
        out.push({ date: date, x: x });
      });
    });
    return out;
  }
  function hash(t) { for (var h = 5381, i = 0; i < t.length; i++) h = (h * 33 ^ t.charCodeAt(i)) >>> 0; return h.toString(36); }
  // 캘린더 파일은 한 줄이 75바이트를 넘으면 접어 써야 합니다.
  function fold(line) {
    var out = "", n = 0, enc = new TextEncoder();
    Array.from(line).forEach(function (c) {
      var b = enc.encode(c).length;
      if (n + b > 73) { out += "\r\n "; n = 1; }
      out += c; n += b;
    });
    return out;
  }
  function calendarFile(list) {
    var stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, ""), seen = {};
    var L = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ezsci//diary//KO", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
    list.forEach(function (e) {
      var id = e.date + "-" + hash(e.x.t.trim());
      seen[id] = (seen[id] || 0) + 1;
      L.push("BEGIN:VEVENT", "UID:" + id + "-" + seen[id] + "@gimiijii.github.io", "DTSTAMP:" + stamp,
        "DTSTART;VALUE=DATE:" + e.date.replace(/-/g, ""), "DTEND;VALUE=DATE:" + shift(e.date, 1).replace(/-/g, ""),
        "SUMMARY:" + e.x.t.trim().replace(/\\/g, "\\\\").replace(/[;,]/g, "\\$&").replace(/\r?\n/g, "\\n"),
        "CATEGORIES:" + (e.x.k === "me" ? "이지" : "학교"), "TRANSP:TRANSPARENT", "END:VEVENT");
    });
    L.push("END:VCALENDAR");
    return L.map(fold).join("\r\n") + "\r\n";
  }
  function paintSend(send, month, all) {
    send.textContent = "";
    var row = el("div", "dy-send-row");
    [["all", "전부"], ["school", "학교만"], ["me", "이지만"]].forEach(function (k) {
      var list = monthEvents(month, k[0], all);
      var b = button(k[1] + " " + list.length + "개", "btn small" + (k[0] === "all" ? "" : " ghost"), function () {
        var url = URL.createObjectURL(new Blob([calendarFile(list)], { type: "text/calendar;charset=utf-8" }));
        var a = el("a");
        a.href = url;
        if (!IOS) a.download = "업무일지_" + month + ".ics";   // 아이폰에서는 내려받지 않고 바로 캘린더에 추가하는 창이 뜹니다
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
        if (IOS && canEdit()) list.forEach(function (e) { if (!e.x.s) { e.x.s = 1; changed(e.date, "ev"); } });
        paintSend(send, month, false);
      });
      b.disabled = !list.length;
      row.appendChild(b);
    });
    send.appendChild(row);
    var lab = el("label", "dy-send-all"), cb = el("input");
    cb.type = "checkbox"; cb.checked = all;
    cb.addEventListener("change", function () { paintSend(send, month, cb.checked); });
    lab.appendChild(cb);
    lab.appendChild(document.createTextNode("이미 보낸 일정도 다시 보내기"));
    send.appendChild(lab);
    send.appendChild(el("p", null, IOS ? "누르면 뜨는 창에서 '모두 추가'를 누르세요. 고치거나 지운 일정은 아이폰 캘린더에서 따로 지워야 해요."
      : "아이폰 사파리에서 누르면 캘린더에 바로 추가할 수 있어요. 컴퓨터에서는 캘린더 파일로 내려받습니다."));
  }

  /* 이달 일정을 날짜별로 모아 보기 (날짜를 누르면 그날로) */
  // 다시 그려도 넘겨 보던 자리를 지킵니다
  function keepScroll(node) { var y = node.scrollTop; requestAnimationFrame(function () { node.scrollTop = y; }); }
  // 모아보기를 고른 날짜(없으면 그 앞 날짜)가 보이는 자리로 넘깁니다
  function toDay() {
    if (!wide()) return;
    Array.prototype.forEach.call(box.querySelectorAll(".dy-plans, .dy-tasks"), function (root) {
      var at = Array.prototype.filter.call(root.querySelectorAll(".dy-days > li"), function (li) { return li.dataset.date <= day; }).pop();
      if (at) root.scrollTop += at.getBoundingClientRect().bottom - root.getBoundingClientRect().bottom + 6;
    });
  }
  function paintAgenda(left) {
    keepScroll(left);
    left.textContent = "";
    var month = day.slice(0, 7);
    left.appendChild(el("h3", null, Number(month.slice(5)) + "월 일정 모아보기"));
    var pick = el("div", "dy-only");
    [["all", "전부"], ["school", "학교"], ["me", "이지"]].forEach(function (k) {
      var b = button(k[1] + " " + monthEvents(month, k[0], true).length, k[0], function () { only = k[0]; paintAgenda(left); });
      b.setAttribute("aria-pressed", String(only === k[0]));
      pick.appendChild(b);
    });
    left.appendChild(pick);
    var list = monthEvents(month, only, true);
    if (!list.length) { left.appendChild(el("p", "dy-status", "모아 볼 일정이 아직 없어요.")); return; }
    var ul = el("ul", "dy-days"), last = null, items = null;
    list.forEach(function (e) {
      if (e.date !== last) { last = e.date; items = dayRow(ul, e.date); }
      items.appendChild(el("span", "dy-chip ev" + (e.x.k === "me" ? " me" : ""), e.x.t));
    });
    left.appendChild(ul);
  }

  // 모아보기의 하루 줄: 왼쪽에 날짜 단추, 오른쪽에 내용 칸
  function dayRow(ul, date) {
    var d = parse(date), li = el("li", (date === day ? "on" : "") + (date === today() ? " today" : ""));
    li.dataset.date = date;
    var b = button("", "dy-day", function () { go("day", date); }, label(date) + " 열기");
    b.appendChild(el("strong", d.getDay() === 0 ? "sun" : d.getDay() === 6 ? "sat" : "", d.getDate()));
    b.appendChild(el("span", null, DAYS[d.getDay()]));
    var items = el("div", "dy-day-items");
    li.appendChild(b); li.appendChild(items); ul.appendChild(li);
    return items;
  }
  /* 이달의 큰 할 일을 날짜별로 모아 보기 (여기서 바로 체크할 수 있습니다) */
  function paintTasks(root) {
    if (!root) return;
    keepScroll(root);
    root.textContent = "";
    var month = day.slice(0, 7), all = [];
    Object.keys(D.days).sort().forEach(function (date) {
      if (date.slice(0, 7) !== month) return;
      doneLast(D.days[date].todo).all.forEach(function (x, i, t) { if (!x.in && has(x.t)) all.push({ date: date, x: x, small: smallOf(t, i) }); });
    });
    var rest = all.filter(function (e) { return !e.x.d; });
    root.appendChild(el("h3", null, Number(month.slice(5)) + "월 큰 할 일 모아보기"));
    var pick = el("div", "dy-only");
    [[false, "전부 " + all.length], [true, "남은 일 " + rest.length]].forEach(function (k) {
      var b = button(k[1], "", function () { left = k[0]; paintTasks(root); });
      b.setAttribute("aria-pressed", String(left === k[0]));
      pick.appendChild(b);
    });
    root.appendChild(pick);
    var list = left ? rest : all;
    if (!list.length) { root.appendChild(el("p", "dy-status", all.length ? "남은 일이 없어요." : "모아 볼 할 일이 아직 없어요.")); return; }
    var ul = el("ul", "dy-days"), last = null, items = null;
    list.forEach(function (e) {
      if (e.date !== last) { last = e.date; items = dayRow(ul, e.date); }
      var row = el("label", "dy-task" + (e.x.d ? " done" : "")), cb = el("input", "dy-check");
      cb.type = "checkbox"; cb.checked = !!e.x.d; cb.disabled = !canEdit();
      cb.addEventListener("change", function () {
        e.x.d = cb.checked;
        changed(e.date, "todo");
        paintTasks(root);
        if (e.date === day) box.querySelector(".dy-todo").settle();
      });
      row.appendChild(cb);
      row.appendChild(el("span", "dy-task-text", e.x.t));
      if (e.small.length) row.appendChild(el("span", "dy-prog", e.small.filter(function (k) { return k.d; }).length + "/" + e.small.length));
      items.appendChild(row);
    });
    root.appendChild(ul);
  }

  function dayPages() {
    var date = day, r = peek(date);
    var spread = el("div", "dy-spread");
    var left = el("section", "dy-page"), right = el("section", "dy-page");
    left.classList.add("dy-agenda");
    var plans = el("div", "dy-plans"), tasks = el("div", "dy-tasks");
    left.appendChild(plans); left.appendChild(tasks);
    paintAgenda(plans); paintTasks(tasks);
    right.appendChild(el("h3", null, "일정"));
    right.appendChild(lines("ev", date, 0, "일정", function () { paintAgenda(plans); }, "", true));
    if (canEdit()) right.appendChild(addButtons(right));
    // 예전에 시간 칸에 적어 둔 글이 있는 날에만 그 줄을 보여 줍니다.
    var old = Object.keys(r.slots || {}).filter(function (s) { return has(r.slots[s]); }).sort();
    if (old.length) {
      right.appendChild(el("h3", null, "시간별로 적어 둔 기록"));
      var ul = el("ul", "dy-lines dy-slots");
      old.forEach(function (s) {
        var li = el("li");
        li.appendChild(el("span", "dy-time", s));
        li.appendChild(area(r.slots[s], s + " 기록", function (v) { rec(D, date).slots[s] = v; changed(date, "slots", s); }, true));
        ul.appendChild(li);
      });
      right.appendChild(ul);
    }
    var th = el("div", "dy-todo-head");
    th.appendChild(el("h3", null, "할 일"));
    th.appendChild(button("", "btn ghost small dy-fold", foldAll));
    if (canEdit()) th.appendChild(button("모두 옮기기", "btn ghost small", function () {
      if (!(peek(date).todo || []).some(function (x) { return has(x.t); })) return;
      askMove(th, date, "이 날로 옮기기", function (to) {
        moveTodo(date, to, 0, rec(D, date).todo.length);
        var fresh = todoLines(date);
        box.querySelector(".dy-todo").replaceWith(fresh); growAll(fresh); paintFold();
      });
    }));
    right.appendChild(th);
    var note = el("div", "dy-moved");
    note.hidden = true; note.setAttribute("role", "status");
    right.appendChild(note);
    if (D.days[date]) rec(D, date).todo = tidy(D.days[date].todo);
    right.appendChild(todoLines(date));
    if (canEdit()) {
      var plus = el("div", "dy-add"), pb = button("+ 할 일 추가", "dy-add-btn", function () { box.querySelector(".dy-todo").addTodo(); });
      plus.addEventListener("mousedown", function (e) { e.preventDefault(); });
      plus.appendChild(pb);
      right.appendChild(plus);
    }
    var memo = el("div", "dy-memo");
    memo.appendChild(el("h3", null, "메모"));
    memo.appendChild(area(r.memo, "메모", function (v) { rec(D, date).memo = v; changed(date, "memo"); }));
    right.appendChild(memo);
    spread.appendChild(left);
    var rings = el("div", "dy-rings");
    rings.setAttribute("aria-hidden", "true");
    spread.appendChild(rings);
    spread.appendChild(right);
    return spread;
  }

  // 이 화면에는 폴더가 없으므로, 끌어다 놓은 파일이 보이지 않는 폴더로 올라가지 않게 막습니다.
  ["dragover", "drop"].forEach(function (n) {
    document.addEventListener(n, function (e) {
      if (!e.dataTransfer || Array.prototype.indexOf.call(e.dataTransfer.types, "Files") < 0) return;
      e.preventDefault(); e.stopImmediatePropagation(); e.dataTransfer.dropEffect = "none";
    }, true);
  });

  /* ---------- 열고 닫기 ---------- */
  async function open() {
    if (!window.EZSPACE || !window.EZSPACE.opened()) return;
    space.hidden = true;
    box.hidden = false;
    box.textContent = "";
    box.appendChild(el("p", "dy-status", "업무 일지를 불러오는 중입니다…"));
    try {
      var f = await window.EZSPACE.readSealed(PATH);
      sha = f ? f.sha : null;
      D = normalize(f && f.data);
      last = copy(packed()); layers = [];
      render();
    } catch (e) {
      box.textContent = "";
      box.appendChild(el("p", "dy-status error", "업무 일지를 불러오지 못했어요. 인터넷을 확인하고 새로고침해 주세요."));
    }
  }
  /* 새 버전이 올라오면 알려 주는 단추 (화면을 다시 볼 때와 1분마다 확인) */
  var MINE = "1230105733", fresh = false;   // 이 파일의 버전 (올릴 때마다 sw.js와 함께 바뀝니다)
  var sw = navigator.serviceWorker, hadOld = !!(sw && sw.controller);
  function idle() {
    return !Object.keys(dirty).length && !saving && !pop && !writing() && !box.querySelector(".dy-ask")
      && !Array.prototype.some.call(document.querySelectorAll("input[type=password], input[type=text]"), function (i) { return i.value; });
  }
  // 새 파일을 모두 받아 두었을 때 불립니다. 쓰는 중이 아니면 바로 새 화면으로 바꾸고, 쓰는 중이면 단추로 알립니다.
  if (sw) sw.addEventListener("controllerchange", function () {
    if (!hadOld) { hadOld = true; return; }
    // 받아 둔 파일에 내 버전이 그대로 있으면 이미 최신 화면입니다
    caches.match("diary.js?v=" + MINE).then(function (hit) { if (!hit) { fresh = true; swap(""); } }).catch(function () {});
  });
  // 버전마다 한 번만 저절로 바꾸고, 그 밖에는 단추로 알립니다
  function swap(v) {
    var done = null;
    try { done = sessionStorage.getItem("dy-swap"); } catch (e) {}
    if (idle() && !(v && done === v)) {
      try { sessionStorage.setItem("dy-swap", v); } catch (e) {}
      location.reload();
    } else paintNew();
  }
  async function lookForNew() {
    if (document.hidden || fresh || !MINE) return;
    try {
      var t = await (await fetch("sw.js", { cache: "no-store" })).text();
      var v = (t.match(/var V = "(\d+)"/) || [])[1];
      if (!v || Number(v) <= Number(MINE)) return;
      fresh = true;
      // 새 파일이 이미 다 받아져 있으면 바로 바꿉니다
      if (window.caches && await caches.match("diary.js?v=" + v)) { swap(v); return; }
      paintNew();
      if (sw) sw.getRegistration().then(function (g) { if (g) g.update(); }).catch(function () {});
    } catch (e) {}
  }
  function paintNew() {
    var bar = box.querySelector(".dy-bar");
    if (!fresh || !bar || bar.querySelector(".dy-new")) return;
    bar.insertBefore(button("새 버전이 나왔어요 · 새로고침", "btn small dy-new", async function () { flush(); while (saving) await new Promise(function (r) { setTimeout(r, 100); }); location.reload(); }), statusEl);
  }
  setTimeout(lookForNew, 3000);
  setInterval(lookForNew, 60000);
  document.addEventListener("visibilitychange", lookForNew);

  document.addEventListener("ezspace:open", open);
  document.addEventListener("ezspace:lock", function () {
    clearTimeout(timer);
    D = null; sha = null; last = null; layers = []; dirty = {}; late = false; state = ["", ""]; pop = null;
    box.textContent = ""; box.hidden = true; space.hidden = false;
  });
})();
