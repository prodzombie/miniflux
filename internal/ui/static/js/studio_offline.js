// Shared by the authenticated application and the public offline shell.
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
                if (owner && event.data !== owner) {
                    document.body.replaceChildren();
                    location.replace(base + "/unread");
                }
            };
        }
    }

    // Reading the account in the same transaction prevents stale tabs from
    // writing into a newly signed-in user's library.
    function transaction(write, execute, changeAccount = false) {
        const tx = db.transaction(stores, write ? "readwrite" : "readonly");
        const tables = Object.fromEntries(stores.map(name => [name, tx.objectStore(name)]));
        return new Promise((resolve, reject) => {
            let result;
            tx.oncomplete = () => resolve(result);
            tx.onabort = () => reject(tx.error || new Error("Offline account changed"));
            const current = tables.account.get("uid");
            current.onsuccess = () => {
                if (!changeAccount && current.result !== owner) {
                    tx.abort();
                    return;
                }
                result = execute(tables, current.result);
            };
        });
    }

    async function account(id) {
        const switched = await transaction(true, (tables, previous) => {
            if (previous !== id) {
                for (const table of Object.values(tables)) table.clear();
                if (id) tables.account.put(id, "uid");
                return true;
            }
        }, true);
        owner = id;
        if (switched && id) S.prefer("offlineSync", 0);
        channel?.postMessage(id);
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

    async function enqueue(action, body) {
        await transaction(true, tables => {
            if (action === "state") {
                const entry = tables.entries.get(body.id);
                entry.onsuccess = () => {
                    if (entry.result) tables.entries.put({...entry.result, ...body});
                    tables.outbox.add(operation(action, body));
                };
            } else {
                const key = String(body.key);
                const previous = tables.documents.get([body.kind, key]);
                previous.onsuccess = () => {
                    const op = operation(action, {...body, key}, previous.result?.value);
                    if (action === "remove") tables.documents.delete([body.kind, key]);
                    else tables.documents.put({kind: body.kind, key, value: body.value});
                    tables.outbox.add(op);
                };
            }
        });
    }

    async function replay() {
        for (;;) {
            const item = await transaction(false, tables => request(tables.outbox.openCursor()).then(cursor =>
                cursor && {key: cursor.key, value: cursor.value}));
            if (!item) return;
            const {action, body} = item.value;
            const response = await S.api(action, body);
            S.invalidate();
            await transaction(true, tables => {
                tables.outbox.delete(item.key);
                if (response?.conflict && body.kind === "note" && action === "put") {
                    // Subsequent offline edits to the same note belong to its
                    // conflict copy, not the other device's original.
                    const rest = tables.outbox.openCursor();
                    rest.onsuccess = () => {
                        const cursor = rest.result;
                        if (!cursor) return;
                        const pending = cursor.value;
                        if (pending.body.kind === "note" && pending.body.key === body.key) {
                            pending.body.key = body.conflict_key;
                            cursor.update(pending);
                        }
                        cursor.continue();
                    };
                }
            });
        }
    }

    async function downloadDocuments() {
        const documents = await S.api("docs");
        await transaction(true, tables => {
            const count = tables.outbox.count();
            count.onsuccess = () => {
                if (count.result) return;
                tables.documents.clear();
                for (const kind of ["note", "progress"]) {
                    for (const [key, value] of Object.entries(documents[kind] || {})) {
                        tables.documents.put({kind, key, value});
                    }
                }
            };
        });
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
        if (!pin && cached && metadata?.digest && cached.digest === metadata.digest) {
            await transaction(true, tables => tables.entries.put({...cached, status: metadata.status, starred: metadata.starred}));
            return;
        }
        const entry = await S.api("content?id=" + id);
        if (!entry || entry.id !== id || entry.content.length > 2 * 1024 * 1024) throw new Error("Unavailable article");
        const content = await prepare(entry);
        await transaction(true, tables => {
            const current = tables.entries.get(id);
            current.onsuccess = () => {
                const previous = current.result;
                tables.entries.put({...entry, content, pinned: pin || previous?.pinned || false,
                    feed: metadata?.feed || previous?.feed || "", digest: metadata?.digest || "",
                    published: metadata?.published || previous?.published || new Date().toISOString()});
            };
        });
    }

    async function preload() {
        const entries = await S.api("latest");
        const ids = new Set(entries.map(entry => entry.id));
        await transaction(true, tables => {
            const cursor = tables.entries.openCursor();
            cursor.onsuccess = () => {
                const row = cursor.result;
                if (!row) return;
                if (!row.value.pinned && !ids.has(row.value.id)) row.delete();
                row.continue();
            };
        });
        let index = 0;
        async function worker() {
            while (index < entries.length) {
                const entry = entries[index++];
                try {
                    await cacheEntry(entry.id, entry, false);
                } catch {
                    // A missing article or blocked image must not stop other downloads.
                }
            }
        }
        await Promise.all([worker(), worker(), worker()]);
    }

    let running;
    async function sync(force = false) {
        if (running) return running;
        running = (async () => {
            const pending = await transaction(false, tables => request(tables.outbox.count()));
            if (!force && !pending && Date.now() - S.pref("offlineSync", 0) < 300000) return;
            await replay();
            await downloadDocuments();
            await preload();
            S.prefer("offlineSync", Date.now());
        })().finally(() => { running = undefined; });
        return running;
    }

    const title = t("Offline library", "Archivio offline");
    const unavailable = () => S.toast(t("Offline storage unavailable", "Archivio offline non disponibile"));
    let ready;
    async function online() {
        await open(S.base || "/");
        await account(S.uid);
        window.addEventListener("online", () => sync(true).catch(unavailable));
        document.addEventListener("submit", event => {
            if (new URL(event.target.action).pathname !== base + "/logout") return;
            event.preventDefault();
            account(undefined).finally(() => HTMLFormElement.prototype.submit.call(event.target));
        }, true);
        sync().catch(() => {});
    }

    function install() {
        S.offline = async ids => {
            await ready;
            const failures = [];
            for (const id of new Set(ids)) {
                try {
                    await cacheEntry(id, S.entries?.find(entry => entry.id === id), true);
                } catch {
                    failures.push(id);
                }
            }
            if (failures.length) S.toast(t("Some articles could not be saved", "Alcuni articoli non sono stati salvati"));
            else S.toast(t("Saved offline", "Salvato offline"));
        };
        S.enqueue = async (action, body) => {
            await ready;
            await enqueue(action, body);
        };
        S.register("offline", title, async () => {
            await ready;
            const [entries, , queue] = await snapshot();
            const row = S.el("div", {}, S.button(t("Sync now", "Sincronizza"), async () => {
                await sync(true);
                S.open("offline");
            }), S.button(t("Open offline reader", "Apri lettore offline"), () => location.assign(base + "/offline")));
            S.show(title, S.el("p", {}, entries.length + " · " + queue.length + " " + t("pending changes", "modifiche in attesa")), row,
                ...entries.map(entry => S.el("div", {}, S.button(entry.title, () => S.read(entry.id)),
                    S.button(entry.pinned ? t("Unpin", "Rimuovi dai preferiti offline") : t("Keep offline", "Conserva offline"), async () => {
                        await transaction(true, tables => tables.entries.put({...entry, pinned: !entry.pinned}));
                        S.open("offline");
                    }))));
        });
        S.ready(() => {
            ready = online();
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
    function shellReader(entry, documents, main, back) {
        const article = el("article");
        policy ??= globalThis.trustedTypes?.createPolicy("html", {createHTML: x => x});
        article.innerHTML = policy ? policy.createHTML(entry.content) : entry.content;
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
        const list = el("div");
        function edit(key, note) {
            const field = el("textarea");
            field.rows = 5;
            field.value = note.body;
            const tags = el("input");
            tags.value = note.tags.join(", ");
            const save = btn(t("Save note", "Salva nota"), async () => {
                const value = {...note, body: field.value, tags: tags.value.split(",").map(tag => tag.trim()).filter(Boolean), updated: new Date().toISOString()};
                await enqueue("put", {kind: "note", key, value});
                const index = notes.findIndex(doc => doc.key === key);
                if (index < 0) notes.push({key, value});
                else notes[index].value = value;
                editor.replaceChildren();
                showNotes();
            });
            editor.replaceChildren(el("blockquote", note.quote), el("label", "Markdown", field), el("label", "Tag", tags), save);
            editor.scrollIntoView();
            field.focus();
        }
        function showNotes() {
            list.replaceChildren(...notes.map(({key, value}) => el("section", el("blockquote", value.quote), el("p", value.body),
                el("small", value.tags.join(", ")), btn(t("Edit", "Modifica"), () => edit(key, value)),
                btn(t("Delete", "Elimina"), async () => {
                    if (!confirm(t("Delete this note?", "Eliminare questa nota?"))) return;
                    await enqueue("remove", {kind: "note", key});
                    notes.splice(notes.findIndex(doc => doc.key === key), 1);
                    showNotes();
                }))));
        }
        showNotes();
        const add = btn(t("Highlight", "Evidenzia"), () => {
            const selection = getSelection();
            if (!selection?.rangeCount || !article.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
            const range = selection.getRangeAt(0);
            const before = document.createRange();
            before.selectNodeContents(article);
            before.setEnd(range.startContainer, range.startOffset);
            const start = before.toString().length;
            const quote = range.toString();
            const text = article.textContent;
            const end = start + quote.length;
            edit(uuid(), {entry_id: entry.id, title: entry.title, url: entry.url, start, quote,
                prefix: text.slice(Math.max(0, start - 64), start), suffix: text.slice(end, end + 64), body: "", tags: []});
            selection.removeAllRanges();
        });
        add.hidden = true;
        const select = () => {
            const selection = getSelection();
            add.hidden = !selection?.rangeCount || selection.isCollapsed || !article.contains(selection.getRangeAt(0).commonAncestorContainer);
            if (!add.hidden) {
                add.style.position = "fixed";
                add.style.bottom = "1rem";
                add.style.backgroundColor = "Canvas";
            }
        };
        document.addEventListener("selectionchange", select);
        add.addEventListener("pointerdown", event => event.preventDefault());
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
            document.removeEventListener("selectionchange", select);
            window.removeEventListener("scroll", scroll);
            clearTimeout(timer);
        }
        main.replaceChildren(btn(title, async () => {
            clean();
            await saveProgress();
            await back();
        }), el("h1", entry.title), status, star, add, article, editor, list);
        if (progress?.percent > 0 && progress.percent < 100) {
            const p = paragraphs[progress.paragraph];
            if (p && p.textContent.trim().startsWith(progress.excerpt)) p.scrollIntoView();
            else scrollBy(0, article.getBoundingClientRect().top + article.offsetHeight * progress.percent / 100 - innerHeight / 3);
        } else scrollTo(0, 0);
        window.addEventListener("scroll", scroll, {passive: true});
        function leave() {
            clean();
            saveProgress().catch(() => {});
        }
        window.addEventListener("pagehide", leave, {once: true});
        return () => {
            clean();
            window.removeEventListener("pagehide", leave);
        };
    }

    async function shell() {
        await open(document.body.dataset.offlineBase);
        owner = await transaction(false, (_, uid) => uid, true);
        if (!owner) return;
        const main = document.querySelector("main");
        const refresh = main.querySelector("a");
        const target = location.pathname.match(/\/entry\/(\d+)$/)?.[1];
        const [entries, documents] = await snapshot();
        const requested = entries.find(entry => entry.id === Number(target));
        let cleanup;
        async function home() {
            cleanup?.();
            const [entries, documents, queue] = await snapshot();
            const rows = entries.sort((a, b) => b.published.localeCompare(a.published)).map(entry => {
                const read = btn(entry.title, () => {
                    cleanup = shellReader(entry, documents, main, home);
                });
                const labels = [entry.feed, entry.starred ? "★" : "", entry.status === "read" ? t("Read", "Letto") : t("Unread", "Non letto")];
                const progress = documents.find(doc => doc.kind === "progress" && doc.key === String(entry.id));
                if (progress) labels.push(progress.value.percent + "%");
                return el("section", read, el("div", el("small", labels.filter(Boolean).join(" · "))));
            });
            main.replaceChildren(el("h1", title), refresh, el("p", queue.length + " " + t("pending changes", "modifiche in attesa")), ...rows);
            scrollTo(0, 0);
        }
        if (requested) cleanup = shellReader(requested, documents, main, home);
        else await home();
        window.addEventListener("online", () => location.assign(base + "/unread"));
    }

    if (S) {
        S.offlineHelpers = {operation};
        if (S.uid) install();
    } else if (document.body.hasAttribute("data-offline-base")) {
        shell().catch(() => {});
    }
})();
