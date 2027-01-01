// SPDX-License-Identifier: Apache-2.0
(() => {
    "use strict";
    const S = globalThis.Studio;
    if (!S || (!S.uid && !S.shell)) return;
    const {t, uuid} = S;
    const stores = ["account", "entries", "documents", "outbox"];
    let db;
    let owner;
    let base;
    let channel;

    function request(operation) {
        return new Promise((resolve, reject) => {
            operation.onsuccess = () => resolve(operation.result);
            operation.onerror = () => reject(operation.error);
        });
    }

    async function open(path) {
        base = new URL(path, location.href).pathname.replace(/\/$/, "");
        const operation = indexedDB.open("miniflux-reader:" + base, 1);
        operation.onupgradeneeded = () => {
            const database = operation.result;
            database.createObjectStore("account");
            database.createObjectStore("entries", {keyPath: "id"});
            database.createObjectStore("documents", {keyPath: ["kind", "key"]});
            database.createObjectStore("outbox", {autoIncrement: true});
        };
        db = await request(operation);
        db.onversionchange = () => db.close();
        if (globalThis.BroadcastChannel) {
            channel = new BroadcastChannel(db.name);
            channel.onmessage = event => {
                if (owner && event.data !== owner.session) expire(event.data);
            };
        }
        window.addEventListener("storage", event => {
            if (owner && event.key === db.name && event.newValue !== owner.session) expire(event.newValue);
        });
        window.addEventListener("pagehide", event => {
            if (event.persisted) document.body.hidden = true;
        });
        window.addEventListener("pageshow", async event => {
            if (!event.persisted) return;
            try {
                await transaction(false, () => {});
                document.body.hidden = false;
            } catch {
                expire();
            }
        });
    }

    function expire(session) {
        owner = undefined;
        const refresh = document.createElement("a");
        refresh.href = base + "/unread";
        refresh.textContent = t("Sign in again", "Accedi di nuovo");
        document.body.replaceChildren(refresh);
        document.body.hidden = false;
        if (session) location.replace(refresh.href);
    }

    function notify() {
        const session = owner?.session || "";
        channel?.postMessage(session);
        try {
            localStorage.setItem(db.name, session);
        } catch {
            return;
        }
    }

    function transaction(write, execute, changeAccount = false) {
        const tx = db.transaction(stores, write ? "readwrite" : "readonly");
        const tables = Object.fromEntries(stores.map(name => [name, tx.objectStore(name)]));
        return new Promise((resolve, reject) => {
            let result;
            tx.oncomplete = () => resolve(result);
            tx.onabort = () => reject(tx.error || new Error("Offline account changed"));
            const current = tables.account.get("uid");
            current.onsuccess = () => {
                const stored = current.result;
                const account = typeof stored === "number" ? {uid: stored} : stored;
                if (!changeAccount && (!owner || account?.uid !== owner.uid || account?.session !== owner.session)) {
                    tx.abort();
                    return;
                }
                result = execute(tables, account);
            };
        });
    }

    async function account(id) {
        owner = await transaction(false, (_, current) => current, true);
        if (owner?.uid === id && owner.session) return;
        if (owner?.uid !== id) await S.api("identity");
        const session = {uid: id, session: uuid()};
        owner = await transaction(true, (tables, current) => {
            if (current?.uid === id && current.session) return current;
            if (current?.uid !== owner?.uid || current?.session !== owner?.session) {
                tables.account.transaction.abort();
                return;
            }
            if (owner?.uid !== id) {
                tables.entries.clear();
                tables.documents.clear();
                if (owner) {
                    const queue = tables.outbox.getAll();
                    queue.onsuccess = () => {
                        if (queue.result.length) tables.account.put(queue.result, "pending:" + owner.uid);
                    };
                }
                tables.outbox.clear();
                const key = "pending:" + id;
                const saved = tables.account.get(key);
                saved.onsuccess = () => {
                    for (const op of saved.result || []) tables.outbox.add(op);
                    tables.account.delete(key);
                };
            }
            tables.account.put(session, "uid");
            tables.account.put(uuid(), "revision");
            return session;
        }, true);
        if (owner !== session) return;
        S.prefer("lastDownload", 0);
        notify();
    }

    const pending = () => transaction(false, tables => request(tables.outbox.count()));

    function exclusive(run) {
        return navigator.locks ? navigator.locks.request(db.name, run) : run();
    }

    async function logout(form) {
        try {
            await S.ready;
            if (await pending()) await exclusive(replay).catch(() => {});
            await transaction(true, tables => {
                const count = tables.outbox.count();
                const held = tables.account.count(IDBKeyRange.bound("pending:", "pending:\uffff"));
                held.onsuccess = () => {
                    if ((count.result || held.result) && !confirm(t(
                        "Unsynced changes will be lost. Log out anyway?",
                        "Le modifiche non sincronizzate andranno perse. Uscire comunque?"
                    ))) {
                        tables.outbox.transaction.abort();
                        return;
                    }
                    for (const table of Object.values(tables)) table.clear();
                };
            });
            owner = undefined;
            notify();
            HTMLFormElement.prototype.submit.call(form);
        } catch {
            S.toast(t("Sync your changes before logging out", "Sincronizza le modifiche prima di uscire"));
        }
    }

    async function image(url) {
        const response = await fetch(url, {credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal: AbortSignal.timeout(8000)});
        const type = response.headers.get("content-type")?.split(";")[0];
        if (!response.ok || !response.body || !/^image\/(png|gif|webp|jpeg|avif)$/.test(type)) return "";
        const stream = response.body.getReader();
        const chunks = [];
        let size = 0;
        for (;;) {
            const {done, value} = await stream.read();
            if (done) break;
            size += value.byteLength;
            if (size > 512 * 1024) {
                await stream.cancel();
                return "";
            }
            chunks.push(value);
        }
        return new Promise(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => resolve("");
            reader.readAsDataURL(new Blob(chunks, {type}));
        });
    }

    const allowed = new Set("p div span h1 h2 h3 h4 h5 h6 strong em b i s sub sup code pre ul ol li dl dt dd a blockquote q figure figcaption img table thead tbody tr th td hr br".split(" "));

    async function prepare(entry, media = false) {
        const source = document.createElement("template");
        S.render(source, entry.content);
        const output = document.createElement("div");
        let images = 0;
        const tasks = [];
        function copy(parent, node) {
            if (node.nodeType === Node.TEXT_NODE) {
                parent.append(node.data);
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) return;
            const tag = node.localName;
            if (["style", "script", "iframe", "object", "form", "svg"].includes(tag)) return;
            const result = allowed.has(tag) ? document.createElement(tag) : parent;
            if (tag === "img" || tag === "a") {
                let url;
                try {
                    const raw = node.getAttribute(tag === "a" ? "href" : "src");
                    if (raw) url = new URL(raw, location.href);
                } catch {
                    return;
                }
                if (!url || !["http:", "https:"].includes(url.protocol)) {
                    if (tag === "a") parent.append(node.textContent);
                    return;
                }
                if (tag === "a") {
                    result.href = url.href;
                    result.rel = "noreferrer";
                } else {
                    if (!media || images >= 5 || url.username || url.password) return;
                    images++;
                    result.alt = node.getAttribute("alt") || "";
                    tasks.push(image(url.href).then(data => {
                        if (data) result.src = data;
                        else result.remove();
                    }).catch(() => result.remove()));
                }
            }
            if (tag === "code") {
                const lang = node.className.match(/(?:language|lang)-[\w-]+/i)?.[0];
                if (lang) result.className = lang;
            }
            if (result !== parent) parent.append(result);
            for (const child of node.childNodes) copy(result, child);
        }
        for (const child of source.content.childNodes) copy(output, child);
        if (tasks.length) await Promise.all(tasks);
        return output.innerHTML;
    }

    S.cached = new Set();
    const getEntry = id => transaction(false, tables => request(tables.entries.get(id)));
    const documents = () => transaction(false, tables => request(tables.documents.getAll()));
    const indexRow = entry => ({kind:"index", key:String(entry.id), value:entry});
    const changed = () => window.dispatchEvent(new Event("readerchange"));

    async function identify() {
        const profile = await S.api("identity");
        if (profile.id !== owner?.uid) throw Error(t("Sign in again","Accedi di nuovo"));
        S.csrf = profile.csrf;
        await transaction(true, tables => {
            if (profile.purged) {
                tables.documents.delete(IDBKeyRange.bound(["note"],["note",[]]));
                tables.documents.delete(IDBKeyRange.bound(["legacyNote"],["legacyNote",[]]));
            }
            const rows = tables.outbox.openCursor();
            rows.onsuccess = () => {
                const cursor = rows.result;
                if (!cursor) return;
                if (cursor.value.body.kind === "note") {
                    if (!profile.purged) tables.documents.put({kind:"legacyNote",key:cursor.value.body.token,value:cursor.value});
                    cursor.delete();
                }
                cursor.continue();
            };
        });
    }

    const running = new Set();
    async function expand(id) {
        if (running.has(id)) return;
        running.add(id);
        try {
            const response = await fetch(base+"/entry/download/"+id+"?saved",{
                method:"POST",redirect:"error",headers:{"X-Csrf-Token":S.csrf,"X-Studio-User":String(S.uid)}
            });
            if (response.ok && response.status!==204) await cache({id});
            await transaction(true,tables => tables.documents.delete(["expand",String(id)]));
        } finally {
            running.delete(id);
        }
    }

    async function replay() {
        if (!navigator.onLine || document.hidden) return;
        if (!S.csrf) await identify();
        for (;;) {
            const item = await transaction(false, tables => request(tables.outbox.openCursor()).then(c =>
                c && {key:c.key, ...c.value}));
            if (!item) {
                const jobs = await transaction(false,tables => request(tables.documents.getAll(IDBKeyRange.bound(["expand"],["expand",[]]))));
                for (const job of jobs) expand(Number(job.key)).catch(() => {});
                return;
            }
            const {action,body} = item;
            if (body.kind === "note") { await identify(); continue; }
            const result = await S.api(action,body);
            await transaction(true, tables => {
                const current = tables.outbox.get(item.key);
                current.onsuccess = () => {
                    if (current.result?.body.token === body.token) tables.outbox.delete(item.key);
                };
            });
            if (result.missing) S.toast(t("Article no longer available","Articolo non più disponibile"));
        }
    }

    function retry() {
        S.csrf = "";
        if (!document.hidden && navigator.onLine) S.toast(t("Changes pending","Modifiche in attesa"),t("Retry","Riprova"),sync);
    }

    async function write(action, data, metadata) {
        await S.ready;
        const body = {...data,token:uuid()};
        if (!owner) return S.api(action,body);
        await transaction(true, tables => {
            tables.account.put(uuid(),"revision");
            tables.outbox.add({action,body});
            if (action === "activity") return;
            if (action === "state") {
                if (body.starred) tables.documents.put({kind:"expand",key:String(body.id),value:true});
                else if (body.starred === false) tables.documents.delete(["expand",String(body.id)]);
                const current = tables.documents.get(["index",String(body.id)]);
                current.onsuccess = () => {
                    const entry = current.result?.value || metadata || {id:body.id};
                    tables.documents.put(indexRow({...entry,...data}));
                };
            } else if (action === "remove") tables.documents.delete([body.kind,body.key]);
            else {
                tables.documents.put({kind:body.kind,key:body.key,value:body.value});
                if (metadata) {
                    const row = indexRow(metadata);
                    const current = tables.documents.get([row.kind,row.key]);
                    current.onsuccess = () => {
                        if (!current.result) tables.documents.put(row);
                    };
                }
            }
        });
        if (action !== "activity") changed();
        if (!document.hidden && navigator.onLine) exclusive(replay).catch(retry);
    }

    async function putEntry(entry, important) {
        try {
            await transaction(true, tables => tables.entries.put(entry));
        } catch (error) {
            if (error.name !== "QuotaExceededError") throw error;
            const docs = await documents();
            const protectedIds = new Set(docs.flatMap(({kind,key,value}) => {
                if (kind === "bookmark") return [value.entry_id];
                if (kind === "progress" && value.percent > 0 && value.percent < 100) return [Number(key)];
                if (kind === "index" && value.starred) return [value.id];
                return [];
            }));
            await transaction(true, tables => {
                const rows = tables.entries.openCursor();
                rows.onsuccess = () => {
                    const c = rows.result;
                    if (!c) return;
                    const cached = c.value;
                    if (cached.content.includes("data:image/")) {
                        cached.content = cached.content.replace(/<img\b[^>]*src="data:image\/[^>]*>/gi,"");
                        c.update(cached);
                    } else if (important && !cached.pinned && !protectedIds.has(c.key) && c.key !== entry.id) c.delete();
                    c.continue();
                };
            });
            await transaction(true, tables => tables.entries.put(entry));
        }
    }

    async function cache(entry, important = true) {
        const old = await getEntry(entry.id);
        if (entry.revision && old?.revision === entry.revision) return;
        const raw = entry.content == null ? await S.api("content?id=" + entry.id) : entry;
        if (raw.id !== entry.id || typeof raw.content !== "string") throw Error("Invalid article");
        const saved = {...old,...entry,...raw,content:await prepare(raw),pinned:Boolean(old?.pinned)};
        await putEntry(saved,important);
        S.cached.add(entry.id);
        if (!raw.content.includes("<img")) return;
        const content = await prepare(raw,true);
        if (content !== saved.content) {
            await transaction(true, tables => {
                const current = tables.entries.get(entry.id);
                current.onsuccess = () => {
                    if (current.result?.revision === saved.revision) tables.entries.put({...saved,content});
                };
            }).catch(() => {});
        }
    }

    async function download() {
        const revision = await transaction(false, tables => request(tables.account.get("revision")));
        const entries = new Map();
        let after = 0;
        for (;;) {
            const page = await S.api("library?after=" + after);
            for (const entry of page) entries.set(entry.id,entry);
            if (page.length < 100) break;
            after = page.at(-1).id;
        }
        const data = await S.api("docs");
        let applied = false;
        await transaction(true, tables => {
            const current = tables.account.get("revision");
            const count = tables.outbox.count();
            count.onsuccess = () => {
                if (current.result !== revision || count.result) return;
                applied = true;
                for (const kind of ["progress","bookmark","index"]) {
                    tables.documents.delete(IDBKeyRange.bound([kind],[kind,[]]));
                    for (const [key,value] of Object.entries(data[kind] || {})) tables.documents.put({kind,key,value});
                }
                for (const entry of entries.values()) tables.documents.put(indexRow(entry));
                const rows = tables.entries.openCursor();
                rows.onsuccess = () => {
                    const c = rows.result;
                    if (!c) return;
                    if (!entries.has(c.key) && !c.value.pinned && c.key !== S.currentID) c.delete();
                    c.continue();
                };
            };
        });
        if (!applied) return false;
        S.cached = new Set(await transaction(false,tables => request(tables.entries.getAllKeys())));
        changed();
        const marked = new Set(Object.values(data.bookmark || {}).map(b => b.entry_id));
        const important = e => Boolean(e.starred || marked.has(e.id) || data.progress?.[e.id]?.percent < 100);
        const queue = [...entries.values()].sort((a,b) => important(b)-important(a) || b.published.localeCompare(a.published));
        let failed = false;
        async function worker() {
            while (queue.length) {
                const entry = queue.shift();
                try { await cache(entry,important(entry)); }
                catch { failed = true; }
            }
        }
        await Promise.all([worker(),worker(),worker()]);
        changed();
        if (failed) S.toast(t("Some articles are unavailable offline","Alcuni articoli non sono disponibili offline"),t("Retry","Riprova"),sync);
        else S.prefer("lastDownload",Date.now());
        return true;
    }

    let syncing;
    function sync(force = true) {
        if (!owner || document.hidden || !navigator.onLine) return;
        syncing ??= (async () => {
            await identify();
            await exclusive(replay);
            if (force || Date.now()-S.pref("lastDownload",0)>300000) {
                if (!await download()) {
                    await exclusive(replay);
                    await download();
                }
            }
        })().catch(retry).finally(() => { syncing = null; });
        return syncing;
    }

    async function start() {
        await open(S.base || "/");
        if (S.shell) {
            owner = await transaction(false, (_, current) => current, true);
            const uid = document.body.dataset.offlineUser;
            if (!owner?.session || (uid != null && Number(uid) !== owner.uid)) {
                owner = undefined;
                return false;
            }
            S.uid = owner.uid;
            S.language(S.pref("language",navigator.language));
        } else {
            await account(S.uid);
            S.prefer("language",document.documentElement.lang);
            S.prefer("autoRead",document.body.dataset.readEnd === "true");
            S.prefer("waitMedia",document.body.dataset.waitMedia === "true");
            S.prefer("external",document.body.dataset.external === "true");
        }
        S.cached = new Set(await transaction(false,tables => request(tables.entries.getAllKeys())));
        window.addEventListener("online", () => sync());
        document.addEventListener("visibilitychange", () => {
            if (!document.hidden) sync();
        });
        window.addEventListener("pageshow", e => { if (e.persisted) sync(); });
        sync(S.shell || location.pathname.endsWith("/unread"));
        return true;
    }
    Object.assign(S,{write,documents,getEntry,cache,sync,prepare});
    S.ready = start().catch(() => {
        S.toast(t("Offline storage unavailable","Archivio offline non disponibile"));
        return false;
    });
    document.addEventListener("submit", event => {
        if (new URL(event.target.action).pathname !== base + "/logout" || !owner) return;
        event.preventDefault();
        event.stopPropagation();
        logout(event.target);
    },true);
})();
