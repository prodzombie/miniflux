// SPDX-License-Identifier: Apache-2.0
let articleHTMLPolicy;
;(() => {
    "use strict";
    const body = document.body.dataset;
    const shell = body.offlineBase != null;
    const base = shell ? new URL(body.offlineBase,location.href).pathname.replace(/\/$/,"") :
        new URL(body.entriesStatusUrl || "/entry/status",location.href).pathname.replace(/\/entry\/status$/, "");
    let lang = shell ? navigator.language : document.documentElement.lang;
    const t = (en, it) => lang.startsWith("it") ? it : en;
    const key = name => "studio:" + base + ":" + S.uid + ":" + name;
    const uuid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, "0")).join("");
    const pref = (name, fallback) => {
        try { return JSON.parse(localStorage.getItem(key(name))) ?? fallback; } catch { return fallback; }
    };
    const prefer = (name, value) => {
        try { localStorage.setItem(key(name), JSON.stringify(value)); } catch {}
    };
    function el(name, attrs = {}, ...children) {
        const node = document.createElement(name);
        node.append(...children.flat(Infinity).filter(x => x != null && x !== false));
        for (const [k,v] of Object.entries(attrs)) {
            if (v == null || v === false) continue;
            if (/^on/i.test(k) && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
            else if (k === "value") node.value = v;
            else node.setAttribute(k, v === true ? "" : String(v));
        }
        return node;
    }
    const panel = el("dialog", {class:"studio-panel","aria-labelledby":"studio-title"});

    const feedback = el("div", {class:"studio-toast", role:"status",hidden:true});
    let timer;
    function toast(message, label, action) {
        clearTimeout(timer);
        feedback.replaceChildren(message || t("Saved","Salvato"));
        if (action) feedback.append(button(label,action));
        (panel.open ? panel : document.body).append(feedback);
        feedback.hidden = false;
        timer = setTimeout(() => {feedback.hidden = true;}, action ? 6000 : 3200);
    }
    const warn = err => toast(err.message || t("Try again","Riprova"));
    const button = (label,fn) => el("button",{type:"button",onClick:async e => {
        try { await fn(e); } catch (err) { warn(err); }
    }},label);
    let requests = new AbortController();
    window.addEventListener("pagehide", () => requests.abort());
    window.addEventListener("pageshow", () => {
        if (requests.signal.aborted) requests = new AbortController();
    });
    async function api(path, data) {
        requests.signal.throwIfAborted();
        const headers = {"X-Studio-User": String(S.uid)};
        const options = {headers, keepalive:true, cache:"no-store", redirect:"error", credentials:"same-origin"};
        if (data) {
            headers["X-Csrf-Token"] = S.csrf;
            headers["Content-Type"] = "application/json";
            options.method = "POST";
            options.body = JSON.stringify({...data, expected_user_id:S.uid});
            if (new TextEncoder().encode(options.body).byteLength > 60000) options.keepalive = false;
        }
        if (path.startsWith("content?")) {
            options.keepalive = false;
            options.signal = requests.signal;
        }
        const response = await fetch(base + "/studio/" + path, options);
        if (!response.ok) throw Error(t("Sync failed", "Sincronizzazione non riuscita") + " (" + response.status + ")");
        return response.json();
    }
    function show(title, ...children) {
        const close = button("×", () => panel.close());
        close.setAttribute("aria-label",t("Close","Chiudi"));
        panel.replaceChildren(el("header",{},el("h2",{id:"studio-title"},title),close),...children);
        if (!panel.open) panel.showModal();
    }
    function render(node, html) {
        if (globalThis.trustedTypes) {
            articleHTMLPolicy ??= trustedTypes.createPolicy("html", {createHTML: x => x});
            html = articleHTMLPolicy.createHTML(html);
        }
        node.innerHTML = html;
    }
    const S = globalThis.Studio = {el,t,button,toast,warn,panel,show,api,base,shell,uuid,pref,prefer,render,
        uid:Number(body.studioUser),csrf:body.csrfToken,
        language(value) { lang = value; document.documentElement.lang = value; }
    };
    if (S.uid || shell) document.body.append(panel,feedback);
})();
