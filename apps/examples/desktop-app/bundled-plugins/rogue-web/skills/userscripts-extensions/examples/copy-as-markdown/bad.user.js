// ==UserScript==
// @name         Bad example (lint must fail on this)
// @include      *
// @grant        GM_addStyle
// @require      http://cdn.example.com/lib.js
// ==/UserScript==

// Deliberately wrong, to prove the linter catches real mistakes:
//  - no @version, @include instead of @match, http @require without a hash
//  - GM_setClipboard and GM_xmlhttpRequest used without @grant, no @connect
//  - eval of fetched code, innerHTML with page text
GM_addStyle(".x { color: red }");
GM_setClipboard(document.title);
GM_xmlhttpRequest({ method: "GET", url: "https://api.example.com/data" });
fetch("https://cdn.example.com/code.js").then((r) => r.text()).then((code) => eval(code));
document.body.innerHTML += "<b>" + document.title + "</b>";
