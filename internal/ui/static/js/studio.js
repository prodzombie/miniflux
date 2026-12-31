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
    const originalTitle = document.title;
    let origin, opener, position;
    const route = () => location.hash.match(/^#studio\/([a-z]+)$/)?.[1];
    function close() {
        panel.close();
        if (!document.body.classList.contains("studio-view")) return;
        document.body.classList.remove("studio-view");
        document.title = originalTitle;
        if (route()) history.replaceState(null,"",origin);
        window.scrollTo(0,position);
        opener?.focus({preventScroll:true});
    }
    function show(title,...nodes) {
        const exit = button(t("Close","Chiudi"), close);
        const home = button("Studio",()=>S.open("library"));
        const heading = el("h2",{id:"studio-title",tabindex:-1},title);
        const page = !!route();
        const header = el("header",{},home,heading,exit);
        if (page && route()==="library") home.hidden = true;
        panel.replaceChildren(header,...nodes.flat().filter(x => x != null && x !== false));
        if (page) {
            if (panel.matches(":modal")) panel.close();
            document.body.classList.add("studio-view");
            document.title = title + " · Miniflux";
            if (!panel.open) panel.show();
            window.scrollTo(0,0);
        } else if (!panel.open) panel.showModal();
        panel.scrollTop = 0;
        heading.focus({preventScroll:true});
    }
    async function open(id, restore=false) {
        if (id!=="library" && !pages.has(id)) return;
        if (!document.body.classList.contains("studio-view")) {
            origin = location.pathname + location.search + (route() ? "" : location.hash);
            opener = document.activeElement;
            position = window.scrollY;
        }
        if (!restore && route()!==id) {
            const method = route() ? "replaceState" : "pushState";
            history[method](null, "", "#studio/" + id);
        }
        if (id==="library") return launcher();
        const page = pages.get(id);
        show(page.title,el("p",{role:"status"},t("Loading…","Caricamento…")));
        try {
            await page.run();
        } catch (err) {
            if (route()===id) show(page.title,el("p",{role:"alert"},err.message),button(t("Retry","Riprova"),()=>S.open(id)));
        }
    }
    function launcher() {
        const sections = [
            [t("Read","Leggi"),"session mixer continue surprise offline"],
            [t("Organize","Organizza"),"folders snooze quiet autopilot collections duplicates"],
            [t("Explore","Esplora"),"notes series editions rabbit diff past"],
            [t("Activity","Attività"),"health heatmap wrapped"]
        ];
        const item = id => pages.has(id) && button(pages.get(id).title, () => S.open(id));
        show(t("Library","Biblioteca"),...sections.map(([title,ids],index) =>
            el("details",{class:"studio-section",open:index===0},el("summary",{},title),el("div",{},ids.split(" ").map(item)))),
            item("reading"));
    }
    async function api(path, data) {
        if (!uid) throw Error(t("Sign in again","Accedi di nuovo"));
        const options = {headers:{"X-Studio-User":String(uid)},cache:"no-store",redirect:"error",credentials:"same-origin"};
        if (data) Object.assign(options,{method:"POST",headers:{...options.headers,"X-Csrf-Token":body.csrfToken,"Content-Type":"application/json"},
            body:JSON.stringify({...data,expected_user_id:uid}),keepalive:path==="activity"||data.kind==="progress"});
        const response = await fetch(base + "/studio/" + path,options);
        if (!response.ok) throw Object.assign(Error(t("Could not complete the request","Operazione non riuscita") + " (" + response.status + ")"), {status:response.status});
        return path === "epub" ? response.blob() : response.json();
    }
    async function syncChange(action,data) {
        try {
            const result = await api(action,data);
            if (!result.stale && !result.missing && (action === "state" || ["progress","note"].includes(data.kind))) {
                await S.record?.(action,data,result);
            }
            return result;
        } catch (error) {
            if (!(error instanceof TypeError) || !S.enqueue || !(action === "state" || ["progress","note"].includes(data.kind))) throw error;
            await S.enqueue(action,data);
            toast(t("Saved on this device","Salvato su questo dispositivo"));
            return {};
        }
    }
    const documents = new Map();
    let metadata;
    function all(kind, id=0) {
        const name = kind + ":" + id;
        if (!documents.has(name)) {
            const pending = api("docs?kind="+encodeURIComponent(kind)+"&id="+id)
                .then(data => data[kind] || {})
                .catch(err => {
                    if (documents.get(name) === pending) documents.delete(name);
                    throw err;
                });
            documents.set(name,pending);
        }
        return documents.get(name);
    }
    const get = async (kind,id) => (await all(kind,kind==="progress" ? id : 0))[id] ?? null;
    async function change(kind,id,value,previous) {
        const target = documents.has(kind+":0") || (["note","session"].includes(kind) && previous===undefined) ? await all(kind) : {};
        const command = {kind,key:String(id),value,token:uuid()};
        const updated = (previous === undefined ? target[id] : previous)?.updated || "";
        if (kind === "note") Object.assign(command,{expected_note_updated:updated,conflict_key:uuid()});
        if (kind === "session") command.expected_session_updated = updated;
        const result = await syncChange(value == null ? "remove" : "put",command);
        if (result.stale) {
            S.invalidate();
            return;
        }
        if (result.conflict) {
            S.invalidate();
            if (kind === "session") throw Error(t("Session changed on another device. Reopen it.","Sessione modificata su un altro dispositivo. Riaprila."));
            throw Error(t("This note changed on another device. Reopen notes.","Nota modificata su un altro dispositivo. Riapri le note."));
        }
        if (value == null) delete target[id];
        else target[id] = value;
        if (kind === "note" || kind === "progress") documents.delete(kind+":"+S.id);
    }
    async function query(options) {
        const entries = await api("query",{query:options});
        S.entries = entries;
        return entries;
    }
    const load = () => metadata ??= Promise.all([all("quiet").then(data=>{S.quiet=data;}),api("feeds").then(list=>{ S.feeds=list; })])
        .catch(err => {metadata=null;throw err;});
    function read(id,hash="",status) {
        const section = (status ?? S.entries.find(e => e.id === Number(id))?.status) === "read" ? "/history" : "/unread";
        location.assign(base + section + "/entry/" + Number(id) + hash);
    }
    function download(name,blob) {
        const href = URL.createObjectURL(blob);
        el("a",{href,download:name}).click();
        setTimeout(() => URL.revokeObjectURL(href),30000);
    }
    const S = window.Studio = {el,t,button,toast,pages,tools,panel,uid,base,uuid,pref,prefer,api,load,all,get,read,download,show,query,warn,
        refresh:()=>{S.invalidate();return load();},
        id:Number(document.querySelector(".entry[data-id]")?.dataset.id || 0),
        article:document.querySelector(".entry-content"),timezone:body.studioZone || "UTC",entries:[],feeds:[],
        ready:fn=>callbacks.push(fn),register:(id,title,run)=>pages.set(id,{title,run}),
        open,close,
        render:(node,html)=>{
            articleHTMLPolicy ??= trustedTypes.createPolicy("html",{createHTML: x=>x});
            node.innerHTML = articleHTMLPolicy.createHTML(html);
        },
        put:change,remove:(kind,id,previous)=>change(kind,id,null,previous),
        activity:(id,seconds,completed,at=new Date().toISOString())=>api("activity",{id,seconds,completed,token:uuid(),at}),
        set:async (id,values)=>{
            const result = await syncChange("state",{id,...values,token:uuid()});
            if (result.missing) throw Error(t("Article no longer available","Articolo non più disponibile"));
            const entry = S.entries.find(e=>e.id===id);
            if (entry) Object.assign(entry,values);
        },
        epub:async (title,ids,key="")=>download("Miniflux.epub",await api("epub",{title,ids,key})),
        invalidate:()=>{documents.clear();metadata=null;}
    };
    if (!uid) return;
    queueMicrotask(() => {
        document.body.append(panel,feedback);
        tools.append(button("Studio",()=>S.open("library")));
        if (!S.id) for (const id of ["session","mixer"]) tools.append(button(pages.get(id).title,()=>S.open(id)));
        else tools.append(button(t("Snooze","Rimanda"),()=>S.snooze(S.id)));
        document.querySelector(".topbar")?.after(tools);
        panel.addEventListener("keydown",event=>{
            event.stopPropagation();
            if (event.key==="Escape" && route()) close();
        });
        window.addEventListener("popstate",()=>route() ? open(route(),true) : close());
        for (const fn of callbacks) Promise.resolve().then(fn).catch(warn);
        if (route()) queueMicrotask(()=>open(route(),true));
        api("alerts").then(items=>{
            const notice=items.find(x=>!pref("notice-"+x.id,false));
            if (notice) {
                tools.append(button("● "+t("Alerts","Avvisi"),()=>{
                    for (const item of items) prefer("notice-"+item.id,true);
                    show(t("Alerts","Avvisi"),...items
                        .map(x=>button(x.message+" · "+x.title,()=>read(x.entry_id))));
                }));
            }
        }).catch(()=>{});
    });
})();
