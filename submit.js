(function () {
  "use strict";

  // 저장소 주소는 config.js 에서 가져옵니다. 비어 있으면 제출 화면이 '준비 중'으로 표시됩니다.
  var SCRIPT_URL = (window.SITE_CONFIG && window.SITE_CONFIG.scriptUrl) || "";
  var MAX_BYTES = 15 * 1024 * 1024;

  var form = document.getElementById("submit-form");
  var idInput = document.getElementById("student-id");
  var fileInput = document.getElementById("file");
  var sendBtn = document.getElementById("send");
  var result = document.getElementById("result");

  function show(text, kind) {
    result.hidden = false;
    result.textContent = text;
    result.className = "notice" + (kind ? " " + kind : "");
  }

  if (!SCRIPT_URL) {
    document.getElementById("setup-note").hidden = false;
    idInput.disabled = true;
    fileInput.disabled = true;
    sendBtn.disabled = true;
    return;
  }

  idInput.addEventListener("input", function () {
    idInput.value = idInput.value.replace(/\D/g, "").slice(0, 5);
  });

  function toBase64(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var s = String(reader.result);
        resolve(s.slice(s.indexOf(",") + 1));
      };
      reader.onerror = function () { reject(new Error("read")); };
      reader.readAsDataURL(file);
    });
  }

  form.addEventListener("submit", async function (ev) {
    ev.preventDefault();
    var id = idInput.value.trim();
    var file = fileInput.files && fileInput.files[0];

    if (!/^\d{4,5}$/.test(id)) { show("학번을 숫자 4~5자리로 입력해 주세요.", "error"); idInput.focus(); return; }
    if (!file) { show("제출할 파일을 골라 주세요.", "error"); return; }
    if (file.size > MAX_BYTES) { show("파일이 15MB보다 큽니다. 용량을 줄여서 다시 올려 주세요.", "error"); return; }

    sendBtn.disabled = true;
    show("제출하는 중입니다. 창을 닫지 마세요.");
    try {
      var data = await toBase64(file);
      // text/plain 으로 보내야 브라우저의 사전 요청 없이 Apps Script가 받습니다.
      var res = await fetch(SCRIPT_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "submit", studentId: id, filename: file.name, mimeType: file.type, data: data })
      });
      var json = await res.json();
      if (json && json.ok) {
        show("제출 완료. " + json.name + " 으로 저장했습니다.", "ok");
        fileInput.value = "";
      } else {
        show("제출하지 못했습니다. 학번과 파일을 확인하고 다시 시도해 주세요.", "error");
      }
    } catch (e) {
      show("제출하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.", "error");
    }
    sendBtn.disabled = false;
  });
})();
