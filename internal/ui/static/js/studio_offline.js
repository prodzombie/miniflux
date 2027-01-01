// SPDX-License-Identifier: Apache-2.0
(() => {
    "use strict";
    const S = globalThis.Studio;
    const stores = ["account", "entries", "documents", "outbox"];
    const t = S?.t || ((english, italian) => navigator.language.startsWith("it") ? italian : english);
    const uuid = () => S ? S.uuid() : crypto.randomUUID();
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
        S.prefer("offlineSync", 0);
        notify();
    }

    const pending = () => transaction(false, tables => request(tables.outbox.count()));

    function exclusive(run) {
        return navigator.locks ? navigator.locks.request(db.name, run) : run();
    }

    async function logout(form) {
        try {
            await ready;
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

    async function snapshot() {
        return transaction(false, tables => Promise.all([
            request(tables.entries.getAll()),
            request(tables.documents.getAll()),
            request(tables.outbox.getAll()),
        ]));
    }

    function operation(action, body, previous, token = uuid()) {
        const data = {token, ...body};
        if (body.kind === "note") {
            data.expected_note_updated ??= previous?.updated || "";
            data.conflict_key ??= data.token;
        }
        return {action, body: data};
    }

    function checkSize(body) {
        if (body.kind === "note" && new TextEncoder().encode(JSON.stringify(body)).length > 2 * 1024 * 1024 - 1024) {
            throw Error(t("Shorten the note before saving", "Riduci la nota prima di salvarla"));
        }
    }

    async function save(action, body, response) {
        if (!response) checkSize(body);
        await transaction(true, tables => {
            tables.account.put(uuid(), "revision");
            if (action === "state") {
                const entry = tables.entries.get(body.id);
                entry.onsuccess = () => {
                    if (entry.result) {
                        const value = entry.result;
                        if (body.status) value.status = body.status;
                        if (body.starred != null) value.starred = body.starred;
                        tables.entries.put(value);
                    }
                    if (!response) tables.outbox.add(operation(action, body));
                };
            } else {
                const key = String(body.key);
                const previous = tables.documents.get([body.kind, key]);
                previous.onsuccess = () => {
                    const op = operation(action, {...body, key}, previous.result?.value);
                    if (!response) tables.outbox.add(op);
                    if (response?.stale) return;
                    if (response?.conflict) {
                        if (action === "put") tables.documents.put({kind: body.kind, key: body.conflict_key, value: body.value});
                        return;
                    }
                    if (action === "remove") tables.documents.delete([body.kind, key]);
                    else tables.documents.put({kind: body.kind, key, value: body.value});
                };
            }
        });
    }

    const enqueue = (action, body) => save(action, body);

    function redirectEdit(op, conflict, version) {
        const next = op.body;
        if (next.kind !== "note" || next.key !== conflict.key || next.expected_note_updated !== version) return false;
        next.key = conflict.conflict_key;
        return true;
    }

    function acknowledge(tables, item, response) {
        const {action, body} = item.value;
        const current = tables.outbox.get(item.key);
        current.onsuccess = () => {
            if (current.result?.body.token !== body.token) return;
            tables.outbox.delete(item.key);
            if (!response?.conflict || body.kind !== "note" || action !== "put") return;
            const rest = tables.outbox.openCursor();
            let version = body.value.updated;
            rest.onsuccess = () => {
                const cursor = rest.result;
                if (cursor) {
                    const op = cursor.value;
                    if (redirectEdit(op, body, version)) {
                        version = op.body.value?.updated;
                        cursor.update(op);
                    }
                    cursor.continue();
                    return;
                }
                const local = tables.documents.get(["note", body.key]);
                local.onsuccess = () => {
                    if (local.result && local.result.value.updated === version) {
                        tables.documents.delete(["note", body.key]);
                        tables.documents.put({...local.result, key: body.conflict_key});
                    }
                };
            };
        };
    }

    async function replay() {
        for (;;) {
            const item = await transaction(false, tables => request(tables.outbox.openCursor()).then(cursor =>
                cursor && {key: cursor.key, value: cursor.value}));
            if (!item) return;
            const {action, body} = item.value;
            const response = await S.api(action, body);
            S.invalidate();
            await transaction(true, tables => acknowledge(tables, item, response));
        }
    }

    async function cachedDocuments(ids, api) {
        const documents = {note: {}, progress: {}};
        for (let i = 0; i < ids.length; i += 100) {
            const batch = await api("docs?entries=" + ids.slice(i, i + 100).join(","));
            for (const kind of ["note", "progress"]) {
                documents[kind] = {...documents[kind], ...batch[kind]};
            }
        }
        return documents;
    }

    async function downloadDocuments() {
        const revision = await transaction(false, tables => request(tables.account.get("revision")));
        const ids = await transaction(false, tables => request(tables.entries.getAllKeys()));
        const documents = await cachedDocuments(ids, S.api);
        let written = false;
        await transaction(true, tables => {
            const current = tables.account.get("revision");
            current.onsuccess = () => {
                if (current.result !== revision) return;
                const count = tables.outbox.count();
                count.onsuccess = () => {
                    if (count.result) return;
                    written = true;
                    for (const kind of ["note", "progress"]) {
                        tables.documents.delete(IDBKeyRange.bound([kind], [kind, []]));
                        for (const [key, value] of Object.entries(documents[kind] || {})) {
                            tables.documents.put({kind, key, value});
                        }
                    }
                };
            };
        });
        return written;
    }

    async function refreshDocuments(download, send) {
        if (await download()) return true;
        await send();
        return download();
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

    async function prepare(entry) {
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
                    if (images >= 5 || url.username || url.password) return;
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
        await Promise.all(tasks);
        return output.innerHTML;
    }

    async function cacheEntry(id, metadata, pin) {
        const cached = await transaction(false, tables => request(tables.entries.get(id)));
        let entry;
        if (!pin && cached && metadata?.revision && cached.revision === metadata.revision) {
            entry = {...cached, title: metadata.title, status: metadata.status, starred: metadata.starred};
        } else {
            entry = await S.api("content?id=" + id);
            if (!entry || entry.id !== id || entry.content.length > 2 * 1024 * 1024) throw new Error("Unavailable article");
            entry.content = await prepare(entry);
        }
        await transaction(true, tables => {
            const current = tables.entries.get(id);
            const queue = tables.outbox.getAll();
            queue.onsuccess = () => {
                const previous = current.result;
                for (const field of ["status", "starred"]) {
                    if (previous && previous[field] !== cached?.[field]) entry[field] = previous[field];
                }
                for (const {action, body} of queue.result) {
                    if (action !== "state" || body.id !== id) continue;
                    if (body.status) entry.status = body.status;
                    if (body.starred != null) entry.starred = body.starred;
                }
                tables.entries.put({...entry, pinned: pin || previous?.pinned || false,
                    feed: metadata?.feed || previous?.feed || "", revision: metadata?.revision || "",
                    published: metadata?.published || previous?.published || new Date().toISOString()});
            };
        });
    }

    async function preload() {
        const entries = (await S.api("latest")).slice(0, 50);
        const ids = new Set(entries.map(entry => entry.id));
        await transaction(true, tables => {
            const session = tables.documents.get(["session", "active"]);
            const cursor = tables.entries.openCursor();
            cursor.onsuccess = () => {
                const row = cursor.result;
                if (!row) return;
                if (!row.value.pinned && !ids.has(row.value.id) && !session.result?.value.includes(row.value.id)) row.delete();
                row.continue();
            };
        });
        let index = 0;
        let complete = true;
        async function worker() {
            while (index < entries.length) {
                const entry = entries[index++];
                try {
                    await cacheEntry(entry.id, entry, false);
                } catch {
                    complete = false;
                }
            }
        }
        await Promise.all([worker(), worker(), worker()]);
        return complete;
    }

    async function sync(force = false) {
        await exclusive(async () => {
            if (!force && !(await pending()) && Date.now() - S.pref("offlineSync", 0) < 300000) return;
            await replay();
            const complete = await preload();
            const saved = await refreshDocuments(downloadDocuments, replay);
            if (complete && saved) S.prefer("offlineSync", Date.now());
            else {
                S.prefer("offlineSync", 0);
                S.toast(t("Some articles could not be saved", "Alcuni articoli non sono stati salvati"));
            }
        });
    }

    const title = t("Offline library", "Archivio offline");
    const sessionTitle = t("Reading session", "Sessione di lettura");
    const saved = () => S.toast(t("Saved offline", "Salvato offline"));
    const unavailable = () => S.toast(t("Offline storage unavailable", "Archivio offline non disponibile"));
    let ready;
    async function online() {
        await open(S.base || "/");
        await account(S.uid);
        window.addEventListener("online", () => sync(true).catch(unavailable));
        sync().catch(() => {});
    }

    function install() {
        S.offline = async (ids, session = false) => {
            await ready;
            const downloaded = [];
            let synced = false;
            const unique = [...new Set(ids)];
            await exclusive(async () => {
                for (const id of unique) {
                    try {
                        await cacheEntry(id, S.entries?.find(entry => entry.id === id), !session);
                        downloaded.push(id);
                    } catch {
                        continue;
                    }
                }
                if (session && downloaded.length) {
                    await transaction(true, tables => tables.documents.put({kind: "session", key: "active", value: downloaded}));
                }
                if (downloaded.length) synced = await refreshDocuments(downloadDocuments, replay);
            });
            if (downloaded.length !== unique.length || !synced) {
                S.prefer("offlineSync", 0);
                S.toast(t("Some articles could not be saved", "Alcuni articoli non sono stati salvati"));
            } else saved();
        };
        S.offlineEdition = async (key, edition) => {
            await ready;
            const items = await S.api("edition?key=" + encodeURIComponent(key));
            if (!items.length || items.length !== edition.ids.length) throw new Error(t("Edition unavailable", "Edizione non disponibile"));
            for (const item of items) {
                if (item.content.length > 2 * 1024 * 1024) throw new Error(t("Article too large", "Articolo troppo grande"));
                item.content = await prepare(item);
            }
            const value = {title: edition.title, items};
            await transaction(true, tables => tables.documents.put({kind: "edition", key, value}));
            saved();
        };
        S.record = async (action, body, response) => {
            try {
                await ready;
                await save(action, body, response);
            } catch {
                unavailable();
            }
        };
        S.enqueue = async (action, body) => {
            await ready;
            await enqueue(action, body);
        };
        S.register("offline", title, async () => {
            await ready;
            const [entries, documents, queue] = await snapshot();
            const row = S.el("div", {}, S.button(t("Sync now", "Sincronizza"), async () => {
                await sync(true);
                S.open("offline");
            }), S.button(t("Open offline reader", "Apri lettore offline"), () => location.assign(base + "/offline")));
            const collections = documents.filter(doc => doc.kind === "edition" || doc.kind === "session");
            S.showPage("offline", S.el("p", {}, entries.length + " · " + queue.length + " " + t("pending changes", "modifiche in attesa")), row,
                ...collections.map(doc => S.el("div", {}, S.button(doc.value.title || sessionTitle, () => {
                    location.assign(base + "/offline?" + doc.kind + "=" + encodeURIComponent(doc.key));
                }), S.button(t("Remove download", "Rimuovi download"), async () => {
                    await transaction(true, tables => tables.documents.delete([doc.kind, doc.key]));
                    if (doc.kind === "session") await sync(true);
                    S.open("offline");
                }))),
                ...entries.map(entry => S.el("div", {}, S.button(entry.title, () => location.assign(base + "/offline?entry=" + entry.id)),
                    S.button(entry.pinned ? t("Unpin", "Rimuovi dai preferiti offline") : t("Keep offline", "Conserva offline"), async () => {
                        await transaction(true, tables => {
                            const current = tables.entries.get(entry.id);
                            current.onsuccess = () => {
                                if (current.result) tables.entries.put({...current.result, pinned: !entry.pinned});
                            };
                        });
                        S.open("offline");
                    }))));
        });
        S.ready(() => {
            ready = online();
            document.addEventListener("submit", event => {
                if (new URL(event.target.action).pathname !== base + "/logout") return;
                event.preventDefault();
                event.stopPropagation();
                const form = event.target;
                ready.then(() => logout(form), () => {
                    if (confirm(t("Offline storage could not be cleared. Log out anyway?",
                        "Impossibile cancellare i dati offline. Uscire comunque?"))) HTMLFormElement.prototype.submit.call(form);
                });
            }, true);
            ready.catch(unavailable);
            if (S.id) S.tools.append(S.button(t("Keep offline", "Conserva offline"), () => S.offline([S.id])));
        });
    }

    const el = (tag, ...children) => {
        const node = document.createElement(tag);
        node.append(...children);
        return node;
    };
    const btn = (label, action) => {
        const node = el("button", label);
        node.addEventListener("click", async () => {
            node.disabled = true;
            try {
                await action();
            } catch {
                alert(t("Could not save this change", "Modifica non salvata"));
            } finally {
                node.disabled = false;
            }
        });
        return node;
    };

    let policy;
    function articleContent(entry) {
        const article = el("article");
        policy ??= globalThis.trustedTypes?.createPolicy("html", {createHTML: x => x});
        article.innerHTML = policy ? policy.createHTML(entry.content) : entry.content;
        return article;
    }

    function showPage(main, ...children) {
        main.replaceChildren(...children);
        const heading = main.querySelector("h1");
        heading.tabIndex = -1;
        heading.focus({preventScroll: true});
        scrollTo(0, 0);
    }

    let reconnectPending = false;

    async function reconnect() {
        try {
            const response = await fetch(base + "/healthcheck", {cache: "no-store", credentials: "omit", redirect: "error"});
            if (!response.ok || (await response.text()).trim() !== "OK" || !navigator.onLine) return;
        } catch {
            return;
        }
        if (document.querySelector("main textarea")) {
            reconnectPending = true;
            document.querySelector("main [role=status]").textContent = t(
                "Back online. Save or cancel this note to sync.",
                "Connessione ripristinata. Salva o annulla la nota per sincronizzare."
            );
            return;
        }
        location.assign(base + "/unread");
    }

    function locatePassage(text, note) {
        const {quote, prefix = "", suffix = "", start = 0} = note;
        if (!quote) return -1;
        let best = -1;
        let score = -Infinity;
        for (let index = text.indexOf(quote); index !== -1; index = text.indexOf(quote, index + 1)) {
            const end = index + quote.length;
            const before = !!prefix && text.slice(Math.max(0, index - prefix.length), index) === prefix;
            const after = !!suffix && text.slice(end, end + suffix.length) === suffix;
            const candidate = Number(before) + Number(after) - Math.abs(index - start) / (text.length + 1);
            if (candidate > score) {
                best = index;
                score = candidate;
            }
        }
        return best;
    }

    function paintHighlights(article, notes) {
        const marks = article.querySelectorAll("mark[data-offline-note]");
        for (const mark of marks) mark.replaceWith(...mark.childNodes);
        if (marks.length) article.normalize();
        const missing = new Set();
        if (!notes.length) return missing;
        const text = article.textContent;
        for (const {key, value} of notes) {
            const start = locatePassage(text, value);
            if (start < 0) {
                missing.add(key);
                continue;
            }
            const end = start + value.quote.length;
            const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
            const nodes = [];
            while (walker.nextNode()) nodes.push(walker.currentNode);
            let offset = 0;
            for (const node of nodes) {
                if (offset >= end) break;
                const next = offset + node.length;
                if (next > start) {
                    const range = document.createRange();
                    range.setStart(node, Math.max(0, start - offset));
                    range.setEnd(node, Math.min(node.length, end - offset));
                    const mark = el("mark");
                    mark.dataset.offlineNote = key;
                    range.surroundContents(mark);
                }
                offset = next;
            }
        }
        return missing;
    }

    function shellReader(entry, documents, main, back) {
        const article = articleContent(entry);
        const notes = documents.filter(doc => doc.kind === "note" && doc.value.entry_id === entry.id);
        const progress = documents.find(doc => doc.kind === "progress" && doc.key === String(entry.id))?.value;
        const status = btn("", () => change({status: entry.status === "read" ? "unread" : "read"}));
        const star = btn("", () => change({starred: !entry.starred}));
        function labels() {
            status.textContent = entry.status === "read" ? t("Mark unread", "Segna come non letto") : t("Mark read", "Segna come letto");
            star.textContent = entry.starred ? t("Remove star", "Rimuovi stella") : t("Star", "Aggiungi stella");
        }
        async function change(values) {
            await enqueue("state", {id: entry.id, ...values});
            Object.assign(entry, values);
            labels();
        }
        labels();

        const editor = el("section");
        editor.hidden = true;
        const list = el("div");
        const feedback = el("div");
        feedback.setAttribute("role", "status");

        function guardDraft(event) {
            if (editor.hidden) return;
            const field = editor.querySelector("textarea");
            const tags = editor.querySelector("input");
            if (field.readOnly || field.value !== field.defaultValue || tags.value !== tags.defaultValue) {
                event.preventDefault();
                event.returnValue = true;
            }
        }

        function closeEditor() {
            window.removeEventListener("beforeunload", guardDraft);
            editor.replaceChildren();
            editor.hidden = true;
            list.inert = false;
            if (reconnectPending && navigator.onLine) reconnect();
            else feedback.textContent = "";
        }

        async function saveNote(key, note, body = "", tags = []) {
            const updated = new Date(Math.max(Date.now(), (Date.parse(note.updated) || 0) + 1)).toISOString();
            const value = {...note, body, tags, updated};
            await enqueue("put", {kind: "note", key, value, expected_note_updated: note.updated || ""});
            const previous = notes.find(doc => doc.key === key);
            if (previous) previous.value = value;
            else notes.push({key, value});
            showNotes();
        }

        function edit(key, note) {
            if (!editor.hidden) return;
            list.inert = true;
            const field = el("textarea");
            field.rows = 5;
            field.defaultValue = note.body || "";
            const tags = el("input");
            tags.defaultValue = (note.tags || []).join(", ");
            const save = btn(t("Save note", "Salva nota"), async () => {
                cancel.disabled = field.readOnly = tags.readOnly = true;
                try {
                    await saveNote(key, note, field.value, [...new Set(tags.value.split(",").map(tag => tag.trim().replace(/^#+/, "")).filter(Boolean))]);
                    closeEditor();
                    list.querySelectorAll("button")[2 * notes.findIndex(doc => doc.key === key)]?.focus();
                } finally {
                    cancel.disabled = field.readOnly = tags.readOnly = false;
                }
            });
            const cancel = btn(t("Cancel", "Annulla"), () => {
                closeEditor();
                article.focus({preventScroll: true});
            });
            window.addEventListener("beforeunload", guardDraft);
            editor.hidden = false;
            feedback.textContent = "";
            editor.replaceChildren(el("blockquote", note.quote), el("label", "Markdown", field), el("label", "Tag", tags), save, cancel);
            editor.scrollIntoView();
            field.focus();
        }

        function showNotes() {
            const missing = paintHighlights(article, notes);
            list.replaceChildren(...notes.map(({key, value}) => {
                const item = el("section", el("blockquote", value.quote), el("p", value.body), el("small", value.tags.join(", ")));
                if (missing.has(key)) item.append(el("p", t("Passage missing from current article", "Passaggio assente nell’articolo attuale")));
                item.append(btn(t("Edit", "Modifica"), () => edit(key, value)), btn(t("Delete", "Elimina"), async () => {
                    if (!confirm(t("Delete this note?", "Eliminare questa nota?"))) return;
                    await enqueue("remove", {kind: "note", key, expected_note_updated: value.updated || ""});
                    notes.splice(notes.findIndex(doc => doc.key === key), 1);
                    showNotes();
                    (list.querySelector("button") || article).focus();
                }));
                return item;
            }));
        }
        article.tabIndex = -1;
        showNotes();

        let selected;
        function takeSelection() {
            const note = selected;
            selected = undefined;
            actions.hidden = true;
            getSelection()?.removeAllRanges();
            return note;
        }

        const actions = el("div", btn(t("Highlight", "Evidenzia"), async () => {
            const note = takeSelection();
            if (!note) return;
            await saveNote(uuid(), note);
            feedback.textContent = t("Highlight saved", "Evidenziazione salvata");
            article.focus({preventScroll: true});
        }), btn(t("Add note", "Aggiungi nota"), () => {
            const note = takeSelection();
            if (note) edit(uuid(), note);
        }));
        actions.className = "highlight";
        actions.hidden = true;
        actions.addEventListener("pointerdown", event => event.preventDefault());
        function select() {
            selected = undefined;
            actions.hidden = true;
            const selection = getSelection();
            if (!selection?.rangeCount || selection.isCollapsed || !selection.toString().trim() || !editor.hidden) return;
            const range = selection.getRangeAt(0);
            if (!article.contains(range.commonAncestorContainer)) return;
            const before = document.createRange();
            before.selectNodeContents(article);
            before.setEnd(range.startContainer, range.startOffset);
            const start = before.toString().length;
            const quote = range.toString();
            const text = article.textContent;
            const end = start + quote.length;
            selected = {entry_id: entry.id, title: entry.title, url: entry.url, start, quote,
                prefix: text.slice(Math.max(0, start - 64), start), suffix: text.slice(end, end + 64), body: "", tags: []};
            actions.hidden = false;
        }
        document.addEventListener("selectionchange", select);
        const paragraphs = Array.from(article.querySelectorAll("p"));
        let timer;
        const saveProgress = () => {
            const bounds = article.getBoundingClientRect();
            const paragraph = paragraphs.findLastIndex(p => p.getBoundingClientRect().top <= innerHeight / 3);
            const percent = bounds.bottom <= innerHeight ? 100 : Math.max(0, Math.min(99, Math.round(100 * (innerHeight / 3 - bounds.top) / Math.max(1, bounds.height))));
            const value = {paragraph, percent, excerpt: paragraphs[paragraph]?.textContent.trim().slice(0, 100), updated: new Date().toISOString()};
            return enqueue("put", {kind: "progress", key: String(entry.id), value});
        };
        function scroll() {
            clearTimeout(timer);
            timer = setTimeout(() => saveProgress().catch(() => {}), 1000);
        }
        function clean() {
            window.removeEventListener("pagehide", leave);
            window.removeEventListener("beforeunload", guardDraft);
            document.removeEventListener("selectionchange", select);
            window.removeEventListener("scroll", scroll);
            clearTimeout(timer);
        }
        showPage(main, btn(title, async () => {
            if (!editor.hidden) {
                editor.querySelector("textarea").focus();
                return;
            }
            clean();
            await saveProgress();
            await back();
        }), el("h1", entry.title), status, star, article, actions, feedback, editor, list);
        if (progress?.percent > 0 && progress.percent < 100) {
            const p = paragraphs[progress.paragraph];
            if (p && p.textContent.trim().startsWith(progress.excerpt)) p.scrollIntoView();
            else scrollBy(0, article.getBoundingClientRect().top + article.offsetHeight * progress.percent / 100 - innerHeight / 3);
        }
        window.addEventListener("scroll", scroll, {passive: true});
        function leave() {
            clean();
            saveProgress().catch(() => {});
        }
        window.addEventListener("pagehide", leave, {once: true});
        return clean;
    }

    async function shell() {
        await open(document.body.dataset.offlineBase);
        owner = await transaction(false, (_, current) => current, true);
        if (!owner) return;
        const uid = document.body.dataset.offlineUser;
        if (uid != null && Number(uid) !== owner.uid) return;
        const main = document.querySelector("main");
        const refresh = main.querySelector("a");
        const params = new URLSearchParams(location.search);
        const target = params.get("entry") || location.pathname.match(/\/entry\/(\d+)$/)?.[1];
        let cleanup;
        async function home(initial = false, collection = null) {
            cleanup?.();
            const [entries, documents, queue] = await snapshot();
            const requested = entries.find(entry => entry.id === Number(target));
            if (initial && requested) {
                cleanup = shellReader(requested, documents, main, home);
                return;
            }
            function read(entry, back = home) {
                return btn(entry.title, () => {
                    cleanup = shellReader(entry, documents, main, back);
                });
            }
            const groups = documents.filter(doc => doc.kind === "edition" || doc.kind === "session");
            const collections = groups.map(doc => {
                const label = doc.value.title || sessionTitle;
                function contents() {
                    const rows = doc.kind === "edition" ? doc.value.items.map(entry =>
                        btn(entry.title, () => showPage(main, btn(label, contents), el("h1", entry.title), articleContent(entry)))) :
                        doc.value.map(id => entries.find(entry => entry.id === id)).filter(Boolean).map(entry => read(entry, () => home(false,doc)));
                    showPage(main, btn(title, home), el("h1", label), ...rows.map(row => el("section", row)));
                }
                if ((initial && params.get(doc.kind) === doc.key) || (collection?.kind === doc.kind && collection.key === doc.key)) {
                    contents();
                    return null;
                }
                return el("section", btn(label, contents));
            });
            if (collections.includes(null)) return;
            const rows = entries.sort((a, b) => Date.parse(b.published) - Date.parse(a.published) || b.id - a.id).map(entry => {
                const labels = [entry.feed, entry.starred ? t("Starred", "Preferito") : "", entry.status === "read" ? t("Read", "Letto") : t("Unread", "Non letto")];
                const progress = documents.find(doc => doc.kind === "progress" && doc.key === String(entry.id));
                if (progress) labels.push(progress.value.percent + "%");
                return el("section", read(entry), el("div", el("small", labels.filter(Boolean).join(" · "))));
            });
            showPage(main, el("h1", title), refresh, el("p", queue.length + " " + t("pending changes", "modifiche in attesa")), ...collections, ...rows);
        }
        await home(true);
        window.addEventListener("online", reconnect);
    }

    if (S) {
        S.offlineHelpers = {operation, redirectEdit, checkSize, cachedDocuments, refreshDocuments};
        if (S.uid) install();
    } else if (document.body.hasAttribute("data-offline-base")) {
        shell().catch(() => {});
    }
})();
