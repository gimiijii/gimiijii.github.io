/* 학급 안내 > 출결 체크
   번호별로 조회~7교시 칸에 지각·조퇴·결석·결과를 표시하고, 날짜를 넘겨 가며 봅니다.
   내용은 잠긴 카테고리와 같은 비밀번호 열쇠로 암호화해서 data/attend-notice.json 에 저장합니다. */
(function () {
  "use strict";
  var box = document.getElementById("attend");
  if (!box) return;
  var PATH = "data/attend-notice.json";
  var PERIODS = ["조회", "1교시", "2교시", "3교시", "4교시", "5교시", "6교시", "7교시"];
  var KINDS = ["지각", "조퇴", "결석", "결과"];
  var CLS = { "지각": "k-late", "조퇴": "k-early", "결석": "k-absent", "결과": "k-skip" };
  var DAYS = ["일", "월", "화", "수", "목", "금", "토"];
  var DEFAULT_COUNT = 29;
  var NOTES = "_notes";   // 저장할 때 전달사항이 바뀐 날을 표시하는 이름

  var D = null;          // { v, roster:[{no,name}], days:{ "YYYY-MM-DD": { "번호": { m:{ "0":"지각" }, memo:"" } } } }
  var sha = null;
  var day = today();
  var mode = "지각";
  var month = null;      // 변동 학생 모아 보기에서 보는 달 (null이면 고른 날짜의 달)
  var dirtyDays = {}, dirtyRoster = false, timer = null, saving = false, again = false;
  var statusEl = null;

  /* ---------- 작은 도구 ---------- */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function button(label, cls, fn) {
    var b = el("button", cls, label);
    b.type = "button";
    if (fn) b.addEventListener("click", fn);
    return b;
  }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function iso(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function today() { return iso(new Date()); }
  function parse(s) { var p = s.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function shift(s, n) { var d = parse(s); d.setDate(d.getDate() + n); return iso(d); }
  function label(s) { var d = parse(s); return (d.getMonth() + 1) + "월 " + d.getDate() + "일 (" + DAYS[d.getDay()] + ")"; }
  function shortLabel(s) { var d = parse(s); return (d.getMonth() + 1) + "/" + d.getDate() + "(" + DAYS[d.getDay()] + ")"; }
  function canEdit() { return !!(window.EZSPACE && window.EZSPACE.canEdit()); }

  function blank() {
    var roster = [];
    for (var i = 1; i <= DEFAULT_COUNT; i++) roster.push({ no: i, name: "" });
    return { v: 1, roster: roster, days: {}, notes: {} };
  }
  function normalize(d) {
    var out = blank();
    if (d && Array.isArray(d.roster) && d.roster.length) {
      out.roster = d.roster.map(function (r) { return { no: Number(r.no) || 0, name: String(r.name || "") }; })
        .filter(function (r) { return r.no > 0; });
    }
    if (d && d.days && typeof d.days === "object") out.days = d.days;
    if (d && d.notes && typeof d.notes === "object") out.notes = d.notes;
    return out;
  }
  function rec(date, no, make) {
    var dd = D.days[date];
    if (!dd) { if (!make) return null; dd = D.days[date] = {}; }
    var r = dd[no];
    if (!r) { if (!make) return null; r = dd[no] = { m: {}, memo: "" }; }
    if (!r.m) r.m = {};
    return r;
  }
  // 빈 기록은 지워서 파일을 가볍게 둡니다.
  function tidy(date) {
    var dd = D.days[date];
    if (!dd) return;
    Object.keys(dd).forEach(function (no) {
      var r = dd[no];
      if (!Object.keys(r.m || {}).length && !String(r.memo || "").trim()) delete dd[no];
    });
    if (!Object.keys(dd).length) delete D.days[date];
  }
  function kindsOf(r) {
    var seen = {};
    Object.keys((r && r.m) || {}).forEach(function (p) { seen[r.m[p]] = (seen[r.m[p]] || 0) + 1; });
    return seen;
  }
  function nameOf(no) {
    for (var i = 0; i < D.roster.length; i++) if (D.roster[i].no === Number(no)) return D.roster[i].name;
    return "";
  }
  function who(no) { return no + "번"; }

  // 한 학생의 하루 기록을 짧은 글로: "지각(조회), 결과(2교시·6교시)"
  function describe(r) {
    var parts = [];
    KINDS.forEach(function (kind) {
      var ps = Object.keys(r.m).filter(function (q) { return r.m[q] === kind; }).map(Number).sort(function (a, b) { return a - b; });
      if (!ps.length) return;
      if (kind === "결석") parts.push("결석");
      else if (kind === "조퇴") parts.push("조퇴(" + PERIODS[ps[0]] + "부터)");
      else parts.push(kind + "(" + ps.map(function (q) { return PERIODS[q]; }).join("·") + ")");
    });
    return parts.join(", ");
  }

  /* ---------- 칸 누르기 ---------- */
  function apply(no, p) {
    if (!canEdit()) return;
    var r = rec(day, no, true);
    var cur = r.m[p];
    function clearKind(k) { Object.keys(r.m).forEach(function (q) { if (r.m[q] === k) delete r.m[q]; }); }
    if (mode === "지우기" || cur === mode) {
      if (cur === "결석" || cur === "조퇴") clearKind(cur); else delete r.m[p];
    } else if (mode === "결석") {
      r.m = {};
      for (var i = 0; i < PERIODS.length; i++) r.m[i] = "결석";
    } else {
      clearKind("결석");
      if (mode === "조퇴") {
        clearKind("조퇴");
        for (var j = p; j < PERIODS.length; j++) r.m[j] = "조퇴";
      } else r.m[p] = mode;
    }
    tidy(day);
    changed(day, no);
    render();
  }
  function setMemo(no, text) {
    if (!canEdit()) return;
    rec(day, no, true).memo = text;
    tidy(day);
    changed(day, no);
    paintSummary();
  }

  /* ---------- 저장 (바뀌고 잠시 뒤 저절로) ---------- */
  function changed(date, no) {
    if (date) { dirtyDays[date] = dirtyDays[date] || {}; dirtyDays[date][no] = 1; }
    status("저장 전", "");
    clearTimeout(timer);
    timer = setTimeout(save, 900);
  }
  async function save() {
    if (saving) { again = true; return; }
    if (!Object.keys(dirtyDays).length && !dirtyRoster) return;
    saving = true;
    var days = dirtyDays, roster = dirtyRoster;
    dirtyDays = {}; dirtyRoster = false;
    status("저장하는 중…", "");
    try {
      try { sha = await window.EZSPACE.writeSealed(PATH, D, sha); }
      catch (e) {
        if (!e || e.message !== "conflict") throw e;
        // 다른 기기에서 먼저 저장했다면: 그쪽 내용을 받아 오고, 여기서 바꾼 날짜만 덮어씁니다.
        var remote = await window.EZSPACE.readSealed(PATH);
        var merged = normalize(remote && remote.data);
        Object.keys(days).forEach(function (k) {
          Object.keys(days[k]).forEach(function (no) {
            if (no === NOTES) {   // 그날 전달사항
              if (D.notes[k] && D.notes[k].length) merged.notes[k] = D.notes[k]; else delete merged.notes[k];
              return;
            }
            var mine = D.days[k] && D.days[k][no];
            if (mine) { merged.days[k] = merged.days[k] || {}; merged.days[k][no] = mine; }
            else if (merged.days[k]) delete merged.days[k][no];
          });
          if (merged.days[k] && !Object.keys(merged.days[k]).length) delete merged.days[k];
        });
        if (roster) merged.roster = D.roster;
        D = merged;
        sha = await window.EZSPACE.writeSealed(PATH, D, remote && remote.sha);
        render();
      }
      var t = new Date();
      status("저장됨 " + pad(t.getHours()) + ":" + pad(t.getMinutes()), "ok");
    } catch (e) {
      Object.keys(days).forEach(function (k) { dirtyDays[k] = dirtyDays[k] || {}; Object.keys(days[k]).forEach(function (no) { dirtyDays[k][no] = 1; }); });
      if (roster) dirtyRoster = true;
      status(e && e.message === "token" ? "저장 권한이 없어요. 다시 로그인해 주세요." : "저장하지 못했어요. 인터넷을 확인해 주세요.", "error", true);
    } finally {
      saving = false;
      if (again) { again = false; save(); }
    }
  }
  function status(text, kind, retry) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = "att-status" + (kind ? " " + kind : "");
    if (retry) statusEl.appendChild(button("다시 저장", "att-retry", function () { save(); }));
  }
  window.addEventListener("beforeunload", function (e) {
    if (Object.keys(dirtyDays).length || dirtyRoster || saving) { e.preventDefault(); e.returnValue = ""; }
  });

  /* ---------- 화면 ---------- */
  var sumEl = null, monthEl = null, tableWrap = null, notesEl = null, monthNotesEl = null;
  var onlyLeft = false;   // 전달사항 모아 보기: 못 끝낸 것만

  /* ---------- 오른쪽: 그날 전달사항 체크리스트 ---------- */
  var pickMode = null;   // 골라서 지우기 중인 날짜 (그 날이 아니면 꺼집니다)
  var picked = [];       // 지우려고 고른 전달사항
  var askAll = false;
  var editing = null;    // 수정 중인 전달사항    // '전체 지우기'를 한 번 눌러 확인을 기다리는 중
  function notesOf(date) { return D.notes[date] || []; }
  function notesChanged() {
    if (D.notes[day] && !D.notes[day].length) delete D.notes[day];
    changed(day, NOTES);
    paintMonthNotes();
  }
  // 이 날 전에 전달사항이 있었던 가장 가까운 날
  function prevNotesDay() {
    var keys = Object.keys(D.notes).filter(function (k) { return k < day && D.notes[k].length; }).sort();
    return keys.length ? keys[keys.length - 1] : null;
  }
  function paintNotes(focusNew) {
    if (!notesEl) return;
    var edit = canEdit();
    var list = notesOf(day);
    notesEl.textContent = "";
    var head = el("div", "att-notes-head");
    head.appendChild(el("h3", null, "전달사항"));
    var done = list.filter(function (x) { return x.done; }).length;
    head.appendChild(el("span", "att-muted", list.length ? done + " / " + list.length + " 완료" : shortLabel(day)));
    notesEl.appendChild(head);

    if (pickMode !== day) { pickMode = null; picked = []; }
    if (editing && list.indexOf(editing) < 0) editing = null;
    if (!edit || !list.length) askAll = false;
    var picking = pickMode === day;
    var focusEdit = null;
    var ul = el("ul", "att-todo" + (picking ? " picking" : ""));
    list.forEach(function (it, i) {
      var li = el("li", (it.done ? "done" : "") + (picking && picked.indexOf(it) >= 0 ? " picked" : ""));
      if (picking) {
        var pk = el("input", "att-pick-box");
        pk.type = "checkbox"; pk.checked = picked.indexOf(it) >= 0;
        pk.setAttribute("aria-label", (i + 1) + "번째 전달사항 고르기");
        pk.addEventListener("change", function () {
          var at = picked.indexOf(it);
          if (pk.checked && at < 0) picked.push(it); else if (!pk.checked && at >= 0) picked.splice(at, 1);
          paintNotes();
        });
        li.appendChild(pk);
        var lab = el("span", "att-todo-text att-todo-read", it.t);
        lab.addEventListener("click", function () { pk.click(); });
        li.appendChild(lab);
        ul.appendChild(li);
        return;
      }
      var cb = el("input");
      cb.type = "checkbox"; cb.checked = !!it.done; cb.disabled = !edit;
      cb.setAttribute("aria-label", "완료");
      cb.addEventListener("change", function () { it.done = cb.checked; notesChanged(); paintNotes(); });
      li.appendChild(cb);
      if (editing === it && edit) {
        // 수정 중: 글 칸 + 저장/취소 (Enter 저장, Esc 취소)
        li.classList.add("editing");
        var tx = el("input", "att-todo-text");
        tx.type = "text"; tx.value = it.t;
        tx.setAttribute("aria-label", (i + 1) + "번째 전달사항 고치기");
        var saveEdit = function () {
          var v = tx.value.trim();
          editing = null;
          if (!v) list.splice(list.indexOf(it), 1); else it.t = v;
          notesChanged(); paintNotes();
        };
        tx.addEventListener("keydown", function (e) {
          if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); saveEdit(); }
          else if (e.key === "Escape") { editing = null; paintNotes(); }
        });
        li.appendChild(tx);
        li.appendChild(button("저장", "att-todo-btn save", saveEdit));
        li.appendChild(button("취소", "att-todo-btn", function () { editing = null; paintNotes(); }));
        focusEdit = tx;
      } else {
        var lb = el("span", "att-todo-text att-todo-label", it.t);
        li.appendChild(lb);
        if (edit) {
          var ed = button("수정", "att-todo-btn", function () { editing = it; paintNotes(); });
          ed.setAttribute("aria-label", (i + 1) + "번째 전달사항 수정");
          lb.addEventListener("dblclick", function () { editing = it; paintNotes(); });
          li.appendChild(ed);
          var del = button("×", "att-todo-del", function () { list.splice(list.indexOf(it), 1); notesChanged(); paintNotes(); });
          del.setAttribute("aria-label", "이 전달사항 지우기");
          li.appendChild(del);
        }
      }
      ul.appendChild(li);
    });
    notesEl.appendChild(ul);
    if (focusEdit) { focusEdit.focus(); focusEdit.select(); }
    if (!list.length) notesEl.appendChild(el("p", "att-muted", edit ? "아직 전달사항이 없어요." : "전달사항이 없어요."));

    if (!edit) return;
    if (list.length) {
      var bulk = el("div", "att-todo-bulk");
      if (picking) {
        var go = button("고른 " + picked.length + "개 지우기", "att-bulk danger", function () {
          if (!picked.length) return;
          D.notes[day] = list.filter(function (x) { return picked.indexOf(x) < 0; });
          pickMode = null; picked = []; notesChanged(); paintNotes();
        });
        go.disabled = !picked.length;
        bulk.appendChild(go);
        bulk.appendChild(button(picked.length === list.length ? "모두 풀기" : "모두 고르기", "att-bulk", function () {
          picked = picked.length === list.length ? [] : list.slice(); paintNotes();
        }));
        bulk.appendChild(button("취소", "att-bulk", function () { pickMode = null; picked = []; paintNotes(); }));
      } else if (askAll) {
        bulk.appendChild(el("span", "att-bulk-ask", shortLabel(day) + " 전달사항 " + list.length + "개를 모두 지울까요?"));
        bulk.appendChild(button("모두 지우기", "att-bulk danger", function () { delete D.notes[day]; askAll = false; changed(day, NOTES); paintNotes(); }));
        bulk.appendChild(button("취소", "att-bulk", function () { askAll = false; paintNotes(); }));
      } else {
        bulk.appendChild(button("골라서 지우기", "att-bulk", function () { pickMode = day; picked = []; paintNotes(); }));
        var doneCount = list.filter(function (x) { return x.done; }).length;
        if (doneCount) bulk.appendChild(button("완료한 것 지우기 (" + doneCount + ")", "att-bulk", function () {
          D.notes[day] = list.filter(function (x) { return !x.done; }); notesChanged(); paintNotes();
        }));
        bulk.appendChild(button("전체 지우기", "att-bulk danger", function () { askAll = true; paintNotes(); }));
      }
      notesEl.appendChild(bulk);
    }
    if (picking) return;
    var add = el("input", "att-todo-new");
    add.type = "text"; add.placeholder = "전달사항 적고 Enter";
    add.setAttribute("aria-label", "새 전달사항");
    function addOne() {
      var v = add.value.trim();
      if (!v) return;
      if (!D.notes[day]) D.notes[day] = [];
      D.notes[day].push({ t: v, done: false });
      notesChanged(); paintNotes(true);
    }
    add.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); addOne(); } });
    var row = el("div", "att-todo-add");
    row.appendChild(add);
    row.appendChild(button("추가", "btn ghost small", addOne));
    notesEl.appendChild(row);

    // 지난번에 못 끝낸 전달사항을 오늘로 가져오기
    var prev = prevNotesDay();
    if (prev) {
      var left = D.notes[prev].filter(function (x) { return !x.done && x.t.trim(); });
      var have = {}; list.forEach(function (x) { have[x.t] = 1; });
      left = left.filter(function (x) { return !have[x.t]; });
      if (left.length) {
        notesEl.appendChild(button(shortLabel(prev) + "에 못 끝낸 " + left.length + "개 가져오기", "att-todo-carry", function () {
          if (!D.notes[day]) D.notes[day] = [];
          left.forEach(function (x) { D.notes[day].push({ t: x.t, done: false }); });
          notesChanged(); paintNotes();
        }));
      }
    }
    if (focusNew) add.focus();
  }

  function render() {
    if (!D) return;
    var keepFocus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
    box.textContent = "";
    box.hidden = false;

    // 날짜 고르기
    var bar = el("div", "att-date");
    bar.appendChild(button("‹", "att-nav", function () { day = shift(day, -1); month = null; render(); })).setAttribute("aria-label", "전날");
    var pick = el("input", "att-pick");
    pick.type = "date"; pick.value = day; pick.setAttribute("aria-label", "날짜");
    pick.addEventListener("change", function () { if (pick.value) { day = pick.value; month = null; render(); } });
    bar.appendChild(pick);
    bar.appendChild(button("›", "att-nav", function () { day = shift(day, 1); month = null; render(); })).setAttribute("aria-label", "다음날");
    bar.appendChild(el("strong", "att-day", label(day)));
    if (day !== today()) bar.appendChild(button("오늘로", "btn ghost small", function () { day = today(); month = null; render(); }));
    bar.appendChild(button("이달 변동 학생 보기", "btn ghost small att-jump", function () { monthEl.scrollIntoView({ behavior: "smooth", block: "start" }); }));
    statusEl = el("span", "att-status", canEdit() ? "" : "보기 전용 (토큰을 넣으면 체크할 수 있어요)");
    bar.appendChild(statusEl);
    box.appendChild(bar);

    // 그날 전달사항 (출결 체크보다 위)
    notesEl = el("section", "att-notes");
    notesEl.setAttribute("aria-label", "전달사항");
    box.appendChild(notesEl);
    paintNotes();

    var head = el("div", "att-head");
    head.appendChild(el("h2", null, "출결 체크"));
    box.appendChild(head);

    // 표시할 종류 고르기
    if (canEdit()) {
      var tools = el("div", "att-tools");
      tools.setAttribute("role", "radiogroup");
      tools.setAttribute("aria-label", "표시할 종류");
      KINDS.concat(["지우기"]).forEach(function (k) {
        var b = button(k, "att-mode " + (CLS[k] || "k-erase"), function () { mode = k; render(); });
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(mode === k));
        tools.appendChild(b);
      });
      tools.appendChild(el("span", "att-hint", "종류를 고르고 칸을 누르세요. 결석은 하루 전체, 조퇴는 누른 교시부터 7교시까지 칠해져요. 같은 칸을 한 번 더 누르면 지워져요."));
      box.appendChild(tools);
    }

    sumEl = el("div", "att-sum");
    box.appendChild(sumEl);

    // 번호 × 교시 표
    tableWrap = el("div", "att-scroll");
    var t = el("table", "att-table");
    var thead = el("thead"), tr = el("tr");
    tr.appendChild(el("th", "att-no", "번호"));
    PERIODS.forEach(function (p, i) {
      var th = el("th");
      th.appendChild(el("span", "w-full", p));
      th.appendChild(el("span", "w-short", i ? String(i) : "조"));
      tr.appendChild(th);
    });
    tr.appendChild(el("th", "att-memo", "메모"));
    thead.appendChild(tr); t.appendChild(thead);
    var tb = el("tbody");
    D.roster.forEach(function (s) {
      var r = rec(day, s.no, false);
      var row = el("tr");
      if (r && Object.keys(r.m).length) row.className = "marked";
      row.appendChild(el("th", "att-no", String(s.no)));
      PERIODS.forEach(function (p, i) {
        var k = r && r.m[i];
        var td = el("td");
        var b = button("", "att-cell" + (k ? " " + CLS[k] : ""), function () { apply(s.no, i); });
        if (k) { b.appendChild(el("span", "w-full", k)); b.appendChild(el("span", "w-short", k.charAt(k === "결과" ? 1 : 0))); }
        b.dataset.key = s.no + "-" + i;
        b.setAttribute("aria-label", s.no + "번 " + p + ": " + (k || "출석"));
        if (!canEdit()) b.disabled = true;
        td.appendChild(b);
        row.appendChild(td);
      });
      var mt = el("td", "att-memo");
      var memo = el("input", "att-memo-in");
      memo.type = "text"; memo.value = (r && r.memo) || ""; memo.placeholder = "";
      memo.dataset.key = s.no + "-memo";
      memo.setAttribute("aria-label", s.no + "번 메모");
      memo.disabled = !canEdit();
      memo.addEventListener("input", function () { setMemo(s.no, memo.value); });
      mt.appendChild(memo);
      row.appendChild(mt);
      tb.appendChild(row);
    });
    t.appendChild(tb);
    tableWrap.appendChild(t);
    // 왼쪽: 출결 표, 오른쪽: 그날 전달사항
    var main = el("div", "att-main");
    main.appendChild(tableWrap);
    box.appendChild(main);

    monthEl = el("div", "att-month");
    box.appendChild(monthEl);
    monthNotesEl = el("div", "att-month att-month-notes");
    box.appendChild(monthNotesEl);
    if (canEdit()) box.appendChild(countEditor());
    paintSummary();

    if (keepFocus) {
      var again = box.querySelector('[data-key="' + keepFocus + '"]');
      if (again) again.focus({ preventScroll: true });
    }
  }

  // 그날 요약 + 이달 합계
  function paintSummary() {
    if (!sumEl) return;
    var dd = D.days[day] || {};
    var groups = { "지각": [], "조퇴": [], "결석": [], "결과": [] };
    Object.keys(dd).sort(function (a, b) { return a - b; }).forEach(function (no) {
      var k = kindsOf(dd[no]);
      KINDS.forEach(function (kind) {
        if (!k[kind]) return;
        var extra = "";
        if (kind === "결과" || kind === "지각") {
          extra = Object.keys(dd[no].m).filter(function (q) { return dd[no].m[q] === kind; })
            .map(function (q) { return PERIODS[q]; }).join("·");
        } else if (kind === "조퇴") {
          var first = Math.min.apply(null, Object.keys(dd[no].m).filter(function (q) { return dd[no].m[q] === "조퇴"; }).map(Number));
          extra = PERIODS[first] + "부터";
        }
        groups[kind].push(who(no) + (extra ? " (" + extra + ")" : ""));
      });
    });
    sumEl.textContent = "";
    var total = 0;
    KINDS.forEach(function (kind) {
      total += groups[kind].length;
      var line = el("div", "att-sum-line");
      line.appendChild(el("span", "att-tag " + CLS[kind], kind + " " + groups[kind].length));
      line.appendChild(el("span", "att-sum-who", groups[kind].join(", ") || "없음"));
      sumEl.appendChild(line);
    });
    if (!total) sumEl.insertBefore(el("p", "att-allok", "이날은 모두 출석이에요."), sumEl.firstChild);
    paintMonth();
  }

  // 한 달 동안 적은 전달사항을 날짜별로 모아 보기
  function paintMonthNotes() {
    if (!monthNotesEl || !D) return;
    var ym = month || day.slice(0, 7);
    var mo = +ym.slice(5, 7);
    monthNotesEl.textContent = "";
    var head = el("div", "att-month-head");
    head.appendChild(el("h3", null, mo + "월 전달사항 모아 보기"));
    monthNotesEl.appendChild(head);
    var dates = Object.keys(D.notes).filter(function (k) { return k.slice(0, 7) === ym && D.notes[k].length; }).sort();
    if (!dates.length) { monthNotesEl.appendChild(el("p", "att-muted", "이달에 적은 전달사항이 없어요.")); return; }
    var all = 0, done = 0;
    dates.forEach(function (k) { D.notes[k].forEach(function (x) { if (!x.t.trim()) return; all++; if (x.done) done++; }); });
    var bar = el("div", "att-mn-bar");
    bar.appendChild(el("span", "att-muted", dates.length + "일 · " + all + "개 중 " + done + "개 완료" + (all - done ? " · 못 끝낸 것 " + (all - done) + "개" : "")));
    var f = button(onlyLeft ? "모두 보기" : "못 끝낸 것만 보기", "att-bulk", function () { onlyLeft = !onlyLeft; paintMonthNotes(); });
    f.setAttribute("aria-pressed", String(onlyLeft));
    bar.appendChild(f);
    monthNotesEl.appendChild(bar);
    var wrap = el("div", "att-mn-list");
    var shown = 0;
    dates.forEach(function (k) {
      var items = D.notes[k].filter(function (x) { return x.t.trim() && (!onlyLeft || !x.done); });
      if (!items.length) return;
      shown++;
      var card = el("div", "att-mn-day" + (k === day ? " on" : ""));
      var top = el("div", "att-mn-top");
      top.appendChild(button(shortLabel(k), "att-chip" + (k === day ? " on" : ""), function () {
        day = k; render(); box.scrollIntoView({ behavior: "smooth", block: "start" });
      }));
      var dn = D.notes[k].filter(function (x) { return x.done; }).length;
      top.appendChild(el("span", "att-muted", dn + " / " + D.notes[k].length));
      card.appendChild(top);
      var ul = el("ul", "att-mn-items");
      items.forEach(function (x) {
        var li = el("li", x.done ? "done" : "");
        li.appendChild(el("span", "att-mn-mark", x.done ? "✓" : "○"));
        li.appendChild(el("span", null, x.t));
        ul.appendChild(li);
      });
      card.appendChild(ul);
      wrap.appendChild(card);
    });
    if (!shown) wrap.appendChild(el("p", "att-muted", "이달에는 못 끝낸 전달사항이 없어요."));
    monthNotesEl.appendChild(wrap);
  }

  function paintMonth() {
    if (!monthEl) return;
    paintMonthNotes();
    var ym = month || day.slice(0, 7);
    var y = +ym.slice(0, 4), mo = +ym.slice(5, 7);
    monthEl.textContent = "";
    var head = el("div", "att-month-head");
    head.appendChild(button("‹", "att-nav", function () { month = iso(new Date(y, mo - 2, 1)).slice(0, 7); paintMonth(); })).setAttribute("aria-label", "지난달");
    var h3 = el("h3", null, y + "년 " + mo + "월 출결 변동 학생");
    head.appendChild(h3);
    head.appendChild(button("›", "att-nav", function () { month = iso(new Date(y, mo, 1)).slice(0, 7); paintMonth(); })).setAttribute("aria-label", "다음달");
    monthEl.appendChild(head);

    var dates = Object.keys(D.days).filter(function (k) { return k.slice(0, 7) === ym; }).sort();
    var per = {};
    dates.forEach(function (k) {
      Object.keys(D.days[k]).forEach(function (no) {
        var r = D.days[k][no];
        if (!Object.keys(r.m || {}).length) return;   // 메모만 있는 날은 변동이 아닙니다.
        per[no] = per[no] || { list: [], n: { "지각": 0, "조퇴": 0, "결석": 0, "결과": 0 } };
        var kk = kindsOf(r);
        KINDS.forEach(function (kind) { if (kk[kind]) per[no].n[kind] += 1; });
        per[no].list.push({ date: k, text: describe(r), memo: String(r.memo || "").trim() });
      });
    });
    var nos = Object.keys(per).sort(function (a, b) { return a - b; });
    if (!nos.length) { monthEl.appendChild(el("p", "att-muted", "이달에는 출결 변동이 있는 학생이 없어요.")); return; }
    var tot = { "지각": 0, "조퇴": 0, "결석": 0, "결과": 0 };
    nos.forEach(function (no) { KINDS.forEach(function (k) { tot[k] += per[no].n[k]; }); });
    var info = el("p", "att-muted", "변동 있는 학생 " + nos.length + "명 · " + KINDS.map(function (k) { return k + " " + tot[k] + "건"; }).join(" · ") + " (날짜를 누르면 그날 표로 가요)");
    monthEl.appendChild(info);

    var wrap = el("div", "att-scroll");
    var t = el("table", "att-table att-total");
    var hr = el("tr");
    ["번호"].concat(KINDS).concat(["날짜별 내용"]).forEach(function (x) { hr.appendChild(el("th", null, x)); });
    var th = el("thead"); th.appendChild(hr); t.appendChild(th);
    var tb = el("tbody");
    nos.forEach(function (no) {
      var r = el("tr");
      r.appendChild(el("th", "att-no", no));
      KINDS.forEach(function (kind) {
        var c = per[no].n[kind];
        var td = el("td", "att-count");
        if (c) td.appendChild(el("span", "att-tag " + CLS[kind], c + "일"));
        r.appendChild(td);
      });
      var det = el("td", "att-detail");
      per[no].list.forEach(function (x) {
        var line = el("div", "att-detail-line");
        line.appendChild(button(shortLabel(x.date), "att-chip" + (x.date === day ? " on" : ""), function () {
          day = x.date; render(); box.scrollIntoView({ behavior: "smooth", block: "start" });
        }));
        line.appendChild(el("span", null, x.text));
        if (x.memo) line.appendChild(el("span", "att-dates", "· " + x.memo));
        det.appendChild(line);
      });
      r.appendChild(det);
      tb.appendChild(r);
    });
    t.appendChild(tb);
    wrap.appendChild(t);
    monthEl.appendChild(wrap);
  }

  // 학생 수 바꾸기 (번호만 씁니다)
  function countEditor() {
    var d = el("div", "att-count-set");
    d.appendChild(el("span", "att-muted", "학생 수"));
    var n = el("input", "att-pick");
    n.type = "number"; n.min = "1"; n.max = "60"; n.value = String(D.roster.length);
    n.setAttribute("aria-label", "학생 수");
    n.style.width = "80px";
    var ok = button("바꾸기", "btn ghost small", function () {
      var c = Math.max(1, Math.min(60, parseInt(n.value, 10) || 0));
      if (c === D.roster.length) return;
      var list = [];
      for (var i = 1; i <= c; i++) list.push({ no: i, name: "" });
      D.roster = list; dirtyRoster = true;
      changed(null);
      render();
    });
    d.appendChild(n); d.appendChild(el("span", "att-muted", "명")); d.appendChild(ok);
    return d;
  }

  /* ---------- 열고 닫기 ---------- */
  async function open() {
    if (!window.EZSPACE || !window.EZSPACE.opened()) return;
    box.hidden = false;
    box.textContent = "";
    box.appendChild(el("p", "att-muted", "출결을 불러오는 중입니다…"));
    try {
      var f = await window.EZSPACE.readSealed(PATH);
      sha = f ? f.sha : null;
      D = normalize(f && f.data);
      render();
    } catch (e) {
      box.textContent = "";
      box.appendChild(el("p", "att-muted", "출결을 불러오지 못했어요. 새로고침해 주세요."));
    }
  }
  document.addEventListener("ezspace:open", open);
  document.addEventListener("ezspace:lock", function () {
    D = null; sha = null; dirtyDays = {}; dirtyRoster = false; clearTimeout(timer);
    box.textContent = ""; box.hidden = true;
  });
})();
