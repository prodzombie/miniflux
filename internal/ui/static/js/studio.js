// SPDX-License-Identifier: Apache-2.0
;(() => {
    "use strict";
    const body = document.body.dataset;
    const uid = Number(body.studioUser);
    const base = new URL(body.entriesStatusUrl || "/entry/status",location.href).pathname.replace(/\/entry\/status$/, "");
    const lang = document.documentElement.lang;
    const t = (en, it) => lang.startsWith("it") ? it : en;
    const pages = new Map(), callbacks = [];
    const key = name => "studio:" + base + ":" + uid + ":" + name;
    const uuid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, "0")).join("");
    const pref = (name, fallback) => {
        try { return JSON.parse(localStorage.getItem(key(name))) ?? fallback; } catch { return fallback; }
    };
    const prefer = (name, value) => {
        try { localStorage.setItem(key(name), JSON.stringify(value)); } catch { /* private mode */ }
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
    const tools = el("div", {class:"studio-tools"});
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
    function show(title,...nodes) {
        const exit = button(t("Close","Chiudi"), () => panel.close());
        const home = button("Studio",launcher);
        panel.replaceChildren(el("header",{},home,el("h2",{id:"studio-title"},title),exit),...nodes.flat().filter(x => x != null && x !== false));
        if (!panel.open) panel.showModal();
        panel.scrollTop = 0;
    }
    function launcher() {
        const sections = [
            [t("Read","Leggi"),"session mixer continue surprise offline"],
            [t("Organize","Organizza"),"folders snooze quiet autopilot collections duplicates"],
            [t("Explore","Esplora"),"notes series editions rabbit diff past"],
            [t("Your library","La tua biblioteca"),"health heatmap wrapped reading"]
        ];
        const seen = new Set();
        const item = id => {
            if (!pages.has(id)) return null;
            seen.add(id);
            return button(pages.get(id).title, () => S.open(id));
        };
        show(t("Library","Biblioteca"),...sections.map(([title,ids]) =>
            el("section",{class:"studio-section"},el("h3",{},title),el("div",{},ids.split(" ").map(item)))),
            el("div",{},[...pages.keys()].filter(id=>!seen.has(id)).map(item)));
    }
    async function api(path, data) {
        if (!uid) throw Error(t("Sign in again","Accedi di nuovo"));
        const options = {headers:{"X-Studio-User":String(uid)},cache:"no-store",redirect:"error",credentials:"same-origin"};
        if (data) Object.assign(options,{method:"POST",headers:{...options.headers,"X-Csrf-Token":body.csrfToken,"Content-Type":"application/json"},
            body:JSON.stringify({...data,expected_user_id:uid}),keepalive:path==="activity"||data.kind==="progress"});
        const response = await fetch(base + "/studio/" + path,options);
        if (!response.ok) throw Error(t("Could not complete the request","Operazione non riuscita") + " (" + response.status + ")");
        return path === "epub" ? response.blob() : response.json();
    }
    async function syncChange(action,data) {
        try {
            return await api(action,data);
        } catch (error) {
            if (!(error instanceof TypeError) || !S.enqueue || !(action === "state" || ["progress","note"].includes(data.kind))) throw error;
            await S.enqueue(action,data);
            toast(t("Saved on this device","Salvato su questo dispositivo"));
            return {};
        }
    }
    let documents, metadata;
    const docs = () => documents ??= api("docs").then(data => {
        S.progress = data.progress ??= {};
        S.snoozes = data.snooze ??= {};
        S.quiet = data.quiet ??= {};
        return data;
    }).catch(err => {documents = null; throw err;});
    const all = async kind => (await docs())[kind] ??= {};
    const get = async (kind,id) => (await all(kind))[id] ?? null;
    async function change(kind,id,value) {
        const target = await all(kind);
        const command = {kind,key:String(id),value,token:uuid()};
        if (kind === "note") Object.assign(command,{expected_note_updated:target[id]?.updated || "",conflict_key:uuid()});
        const result = await syncChange(value == null ? "remove" : "put",command);
        if (result.conflict) {
            documents = null;
            throw Error(t("This note changed on another device. Reopen notes.","Nota modificata su un altro dispositivo. Riapri le note."));
        }
        if (value == null) delete target[id];
        else target[id] = value;
    }
    async function collect() {
        const entries = [];
        let batch;
        do {
            batch = await api("entries?before=" + (entries.at(-1)?.id || 0));
            entries.push(...batch);
        } while (batch.length === 500);
        S.entries = entries.sort((a,b) => Date.parse(b.published)-Date.parse(a.published) || b.id-a.id);
    }
    const load = () => metadata ??= Promise.all([docs(),collect(),api("feeds").then(list=>{ S.feeds=list; })])
        .catch(err => {metadata=null;throw err;});
    function read(id,hash="") {
        const section = S.entries.find(e => e.id === Number(id))?.status === "read" ? "/history" : "/unread";
        location.assign(base + section + "/entry/" + Number(id) + hash);
    }
    function download(name,blob) {
        const href = URL.createObjectURL(blob);
        el("a",{href,download:name}).click();
        setTimeout(() => URL.revokeObjectURL(href),30000);
    }
    const S = window.Studio = {el,t,button,toast,pages,tools,panel,uid,base,uuid,pref,prefer,api,load,all,get,read,download,show,
        id:Number(document.querySelector(".entry[data-id]")?.dataset.id || 0),
        article:document.querySelector(".entry-content"),timezone:body.studioZone || "UTC",entries:[],feeds:[],
        ready:fn=>callbacks.push(fn),register:(id,title,run)=>pages.set(id,{title,run}),
        open:async id=>{try {await pages.get(id).run();} catch(err) {warn(err);}},
        close:()=>panel.close(),content:async id=>(await api("content?id="+Number(id))).content,
        render:(node,html)=>{
            articleHTMLPolicy ??= trustedTypes.createPolicy("html",{createHTML: x=>x});
            node.innerHTML = articleHTMLPolicy.createHTML(html);
        },
        put:change,remove:(kind,id)=>change(kind,id,null),
        activity:(id,seconds,completed)=>api("activity",{id,seconds,completed,token:uuid(),at:new Date().toISOString()}),
        set:async (id,values)=>{
            await syncChange("state",{id,...values,token:uuid()});
            const entry = S.entries.find(e=>e.id===id);
            if (entry) Object.assign(entry,values);
        },
        epub:async (title,ids,key="")=>download("Miniflux.epub",await api("epub",{title,ids,key})),
        invalidate:()=>{documents=null;metadata=null;}
    };
    if (!uid) return;
    queueMicrotask(() => {
        document.body.append(panel,feedback);
        tools.append(button("Studio",launcher));
        if (!S.id) for (const id of ["session","mixer"]) tools.append(button(pages.get(id).title,()=>S.open(id)));
        else tools.append(button(t("Snooze","Rimanda"),()=>S.snooze(S.id)));
        document.querySelector(".topbar")?.after(tools);
        panel.addEventListener("keydown",event=>event.stopPropagation());
        for (const fn of callbacks) Promise.resolve().then(fn).catch(warn);
        api("log").then(items=>{
            const notice=items.find(x=>x.action==="notify"&&!x.undone&&x.id>pref("lastNotice",0));
            if (notice) {
                tools.append(button("● "+t("Alerts","Avvisi"),()=>{
                    prefer("lastNotice",notice.id);
                    show(t("Alerts","Avvisi"),...items.filter(x=>x.action==="notify"&&!x.undone)
                        .map(x=>button(x.message+" · "+x.title,()=>read(x.entry_id))));
                }));
            }
        }).catch(()=>{});
    });
})();
