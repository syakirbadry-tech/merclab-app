// Every Print button calls mlPrint().
// On some iOS 27 versions window.print() does nothing, with no error, when the
// DMS is opened from the Home Screen icon. It works in Safari. So there we check
// that printing really started, and if it did not, offer to open the page in Safari.
(function () {
  "use strict";
  // iPads say they are a Mac, so look for a touch screen instead of the name.
  var homeScreenApp = function () { return navigator.standalone === true && navigator.maxTouchPoints > 1; };
  var closePanel = null;

  function showPanel() {
    if (closePanel) closePanel();
    var url = location.href;
    var isDoc = location.pathname.indexOf("/d/") === 0;
    var prev = document.activeElement;
    var el = document.createElement("div");
    el.id = "mlPrintHelp";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-labelledby", "mlPrintTitle");
    el.innerHTML = '<style>@media print{#mlPrintHelp{display:none!important}}' +
      '#mlPrintHelp{position:fixed;inset:0;z-index:300;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,0,0,.5);padding:12px 12px calc(12px + env(safe-area-inset-bottom));box-sizing:border-box}' +
      '#mlPrintHelp .b{width:100%;max-width:440px;box-sizing:border-box;background:#fff;color:#111;border-radius:14px;padding:20px;font:16px/1.45 Arial,Arimo,sans-serif}' +
      '#mlPrintHelp h2{margin:0 0 6px;font:700 19px/1.3 Arial,Arimo,sans-serif;color:#111}#mlPrintHelp p{margin:0 0 14px;color:#333}' +
      '#mlPrintHelp a,#mlPrintHelp button{display:flex;align-items:center;justify-content:center;width:100%;min-height:52px;box-sizing:border-box;margin:8px 0 0;padding:0 14px;border:1px solid #767676;border-radius:10px;background:#fff;color:#111;font:700 16px Arial,Arimo,sans-serif;text-decoration:none;cursor:pointer}' +
      '#mlPrintHelp a{background:#111;color:#fff;border-color:#111}#mlPrintHelp :focus-visible{outline:3px solid #1d4ed8;outline-offset:2px}' +
      '#mlPrintHelp input{width:100%;box-sizing:border-box;margin:8px 0 0;padding:12px;border:1px solid #767676;border-radius:10px;background:#fff;color:#111;font:16px Arial,Arimo,sans-serif}</style>' +
      '<div class="b"><h2 id="mlPrintTitle">Print from Safari</h2><p></p>' +
      '<a>Open in Safari</a><button type="button" data-copy>Copy link</button>' +
      '<input readonly hidden aria-label="Link to this page"><button type="button" data-close>Close</button></div>';
    el.querySelector("p").textContent = "This iPhone or iPad does not print from the Home Screen app. Open the page in Safari and tap the print button there." +
      (isDoc ? "" : " Safari will ask you to sign in first.");
    var open = el.querySelector("a"), copy = el.querySelector("[data-copy]"), box = el.querySelector("input");
    open.href = "x-safari-" + url; // Opens Safari itself. Not documented by Apple, so Copy link stays as the second way.
    box.value = url;
    copy.onclick = function () {
      var byHand = function () { box.hidden = false; box.focus(); box.select(); copy.textContent = "Copy the link below"; };
      if (!navigator.clipboard) return byHand();
      navigator.clipboard.writeText(url).then(function () { copy.textContent = "Copied. Paste it in Safari"; }, byHand);
    };
    var onKey = function (e) { if (e.key === "Escape") closePanel(); };
    closePanel = function () {
      closePanel = null;
      el.remove();
      document.removeEventListener("keydown", onKey);
      if (prev && prev.focus) prev.focus();
    };
    el.querySelector("[data-close]").onclick = function () { closePanel(); };
    el.onclick = function (e) { if (e.target === el) closePanel(); };
    document.addEventListener("keydown", onKey);
    document.body.appendChild(el);
    open.focus();
  }

  // If printing starts after all (even late), the help is not needed.
  var started = false;
  window.addEventListener("beforeprint", function () { started = true; if (closePanel) closePanel(); });

  window.mlPrint = function () {
    if (!homeScreenApp()) return window.print();
    started = false;
    window.print();
    setTimeout(function () { if (!started) showPanel(); }, 700);
  };
})();
