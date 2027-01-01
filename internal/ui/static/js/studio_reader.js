// SPDX-License-Identifier: Apache-2.0
(() => {
    "use strict";

    const keywords = {
        go: "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
        js: "as async await break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield",
        ts: "abstract any boolean declare enum implements interface keyof namespace never number private protected public readonly string symbol type unknown",
        python: "and as assert async await break class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield",
        bash: "case do done elif else esac export fi for function if in local readonly select then until while",
        sql: "add all alter and as asc begin between by case check column commit constraint create database default delete desc distinct drop else end exists foreign from group having if in index inner insert into is join key left like limit not offset on or order outer primary references returning right rollback select set table then transaction union unique update values view when where with",
        zig: "align allowzero and anyframe anytype asm async await break catch comptime const continue defer else enum errdefer error export extern fn for if inline noalias nosuspend opaque or packed pub resume return linksection struct suspend switch test threadlocal try union unreachable usingnamespace var volatile while",
        rust: "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while",
        json: "",
        yaml: "",
    };
    keywords.ts += " " + keywords.js;

    function language(element) {
        const name = element.dataset.language || element.dataset.lang ||
            element.className.match(/(?:language|lang)-([\w]+)/i)?.[1] ||
            element.className.split(/\s+/).find(key => Object.hasOwn(keywords, key)) || "";
        const aliases = {javascript: "js", typescript: "ts", py: "python", sh: "bash", shell: "bash", zsh: "bash", rs: "rust", golang: "go", yml: "yaml", jsx: "js", tsx: "ts"};
        const key = name.toLowerCase();
        return Object.hasOwn(aliases, key) ? aliases[key] : key;
    }

    function tokenize(source, lang) {
        if (!Object.hasOwn(keywords, lang) || source.length > 250000) return [["", source]];
        const words = new Set(keywords[lang].split(" "));
        const comments = {
            python: /#[^\n]*/,
            bash: /#[^\n]*/,
            yaml: /#[^\n]*/,
            sql: /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/,
            json: /(?!)/
        };
        const comment = comments[lang] || /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/;
        const string = /"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`/;
        const number = /\b(?:0x[\da-f]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/;
        const pattern = new RegExp("(" + comment.source + ")|(" + string.source + ")|(" + number.source + ")|[a-z_$][\\w$]*", "gi");
        const tokens = [];
        let start = 0;
        for (const match of source.matchAll(pattern)) {
            const value = match[0];
            const key = lang === "sql" ? value.toLowerCase() : value;
            let type = "";
            if (match[1]) {
                type = "comment";
            } else if (match[2]) {
                type = "string";
            } else if (match[3] || /^(true|false|null|none|nil|undefined)$/i.test(key)) {
                type = "number";
            } else if (words.has(key)) {
                type = "keyword";
            } else if (source[match.index + value.length] === "(" || (lang === "yaml" && source[match.index + value.length] === ":")) {
                type = "function";
            }
            if (!type) continue;
            if (start < match.index) tokens.push(["", source.slice(start, match.index)]);
            tokens.push([type, value]);
            start = match.index + value.length;
        }
        if (start < source.length) tokens.push(["", source.slice(start)]);
        return tokens;
    }

    function locateQuote(text, anchor) {
        if (!anchor.quote) return -1;
        const prefix = anchor.prefix || "";
        const suffix = anchor.suffix || "";
        let best = -1;
        let score = -Infinity;
        for (let index = text.indexOf(anchor.quote); index !== -1; index = text.indexOf(anchor.quote, index + 1)) {
            const end = index + anchor.quote.length;
            let before = 0;
            let after = 0;
            while (before < prefix.length && text[index - 1 - before] === prefix[prefix.length - 1 - before]) before++;
            while (after < suffix.length && text[end + after] === suffix[after]) after++;
            const candidate = before + after - Math.min(1, Math.abs(index - (anchor.start || 0)) / (text.length + 1));
            if (candidate > score) {
                score = candidate;
                best = index;
            }
        }
        return best;
    }

    const S = globalThis.Studio;
    if (!S) return;
    S.readerHelpers = {tokenize, locateQuote, language, markdown, record, flushActivity};
    const {t, el, button} = S;
    const zenTitle = t("Zen mode", "Modalità Zen");
    const notesTitle = t("Highlights & notes", "Evidenziazioni e note");
    const settingsTitle = t("Reading settings", "Preferenze di lettura");
    const continueTitle = t("Continue reading", "Riprendi la lettura");
    const articleActions = t("Article actions", "Azioni articolo");
    const error = () => S.toast(t("Could not save. Try again.", "Salvataggio non riuscito. Riprova."));
    const row = (...nodes) => el("div", {class: "sr-actions"}, ...nodes);
    const empty = () => el("p", {}, t("No results", "Nessun risultato"));
    const actions = {
        status: t("Toggle read", "Letto / non letto"),
        star: t("Toggle star", "Aggiungi / rimuovi stella"),
        save: t("Save", "Salva"),
        snooze: t("Snooze", "Posticipa"),
        undo: t("Undo", "Annulla"),
        previous: t("Previous", "Precedente"),
        next: t("Next", "Successivo"),
        off: t("Disabled", "Disattivato"),
    };
    const swipeKey = (article, left) => (article ? "reader" : "list") + (left ? "Left" : "Right");
    function swipeAction(article, left) {
        return S.pref(swipeKey(article, left), article ? (left ? "next" : "previous") : "status");
    }

    let lastSwipe;
    let unreadRefresh;
    async function undoSwipe() {
        const undo = lastSwipe;
        if (!undo) return S.toast(t("Nothing to undo", "Nessuna azione da annullare"));
        lastSwipe = undefined;
        try {
            await undo();
        } catch (err) {
            lastSwipe ??= undo;
            throw err;
        }
    }

    async function act(element, action, swipe = false) {
        if (action === "undo") return undoSwipe();
        const id = Number(element?.dataset.id || S.id);
        if (action === "previous" || action === "next") return goToPage(action);
        if (action === "off" || !id) return;
        if (action === "snooze") return S.snooze(id);
        if (action === "save") {
            const save = element.querySelector("[data-save-entry]");
            if (save) save.click();
            else S.toast(t("Saving unavailable", "Salvataggio non disponibile"));
            return;
        }
        const control = element.querySelector(action === "status" ? "[data-toggle-status]" : "[data-toggle-starred]");
        if (!control || control.disabled) return;
        const status = control.dataset.value;
        const starred = status === "star";
        control.disabled = true;
        try {
            if (action === "status") {
                const next = status === "read" ? "unread" : "read";
                clearTimeout(unreadRefresh);
                await S.set(id, {status: next});
                setReadStatusButtonState(control, next);
                element.classList.replace("item-status-" + status, "item-status-" + next);
                element.classList.toggle("pending-read", swipe && next === "read" && unreadListNeedsRefresh());
                const delta = next === "read" ? -1 : 1;
                updateUnreadCounterValue(delta, delta);
            } else {
                await S.set(id, {starred: !starred});
                setStarredButtonState(control, starred ? "unstar" : "star");
            }
            const message = control.dataset[action === "status" ? (status === "read" ? "toastUnread" : "toastRead") : (starred ? "toastUnstar" : "toastStar")]
                || control.dataset[action === "status" ? (status === "read" ? "labelUnread" : "labelRead") : (starred ? "labelUnstar" : "labelStar")];
            if (swipe) {
                const applied = control.dataset.value;
                lastSwipe = () => {
                    if (!control.isConnected || control.dataset.value !== applied || control.disabled) {
                        return S.toast(t("Entry has changed", "Articolo modificato"));
                    }
                    return act(element, action);
                };
                S.toast(message, actions.undo, undoSwipe);
            } else {
                S.toast(message);
            }
        } finally {
            control.disabled = false;
            if (action === "status" && unreadListNeedsRefresh()) {
                unreadRefresh = setTimeout(() => {
                    if (navigator.onLine && unreadListNeedsRefresh()) window.location.reload();
                }, swipe ? S.undoDuration : 0);
            }
        }
    }

    S.swipe = (element, distance, article = false) => act(element, swipeAction(article, distance < 0), true).catch(error);
    let hint;
    S.swipeHint = (distance, article = false) => {
        if (!distance) {
            hint?.remove();
            return;
        }
        if (!hint) hint = el("div", {class: "sr-swipe-hint", "aria-hidden": "true"});
        const action = swipeAction(article, distance < 0);
        hint.textContent = (distance < 0 ? "← " : "→ ") + actions[action];
        hint.classList.toggle("sr-swipe-ready", Math.abs(distance) > 75 && action !== "off");
        if (!hint.isConnected) document.body.append(hint);
    };

    function palette() {
        const input = el("input", {type: "search", placeholder: t("Search commands, feeds or categories", "Cerca comandi, feed o categorie")});
        const list = el("div", {class: "sr-palette"});
        const commands = [];
        const current = S.article?.closest(".entry") || document.querySelector(".current-item, .entry-item");
        if (current) {
            for (const key of ["status", "star", "save", "snooze", "undo"]) {
                if (key === "save" && !current.querySelector("[data-save-entry]")) continue;
                commands.push([actions[key], () => {
                    S.close();
                    act(current, key).catch(error);
                }, articleActions]);
            }
        }
        if (S.article) commands.push([zenTitle, () => { S.close(); zen(); }]);
        for (const [key, page] of S.pages) commands.push([page.title, () => S.open(key)]);
        for (const link of document.querySelectorAll("a[data-page]")) {
            if (link.href && link.textContent.trim()) commands.push([link.textContent.trim(), () => link.click()]);
        }
        let selected = 0;
        function select(index) {
            if (!list.children.length) return;
            selected = (list.children.length + index) % list.children.length;
            for (const [i, node] of Array.from(list.children).entries()) node.setAttribute("aria-current", String(i === selected));
            list.children[selected].scrollIntoView({block: "nearest"});
        }
        function render() {
            const query = input.value.toLocaleLowerCase().trim();
            const matches = commands.filter(([name, , group]) => [name, group].join(" ").toLocaleLowerCase().includes(query));
            list.replaceChildren(...matches.map(([name, run, group]) => {
                const item = button(name, run);
                if (group) item.append(el("small", {}, group));
                return item;
            }));
            if (!matches.length) list.append(empty());
            else select(0);
        }
        input.addEventListener("input", render);
        input.addEventListener("keydown", event => {
            if (event.isComposing || !list.querySelector("button")) return;
            if (event.key === "ArrowUp") select(selected - 1);
            else if (event.key === "ArrowDown") select(selected + 1);
            else if (event.key === "Enter") list.children[selected].click();
            else return;
            event.preventDefault();
        });
        S.show(t("Commands", "Comandi"), input, list);
        input.setAttribute("aria-label", input.placeholder);
        input.focus();
        render();
        S.load().then(() => {
            const categories = new Map(S.feeds.map(feed => [feed.category_id, feed.category]));
            const base = S.base;
            for (const [id, name] of categories) {
                commands.push([name, () => location.assign(base + "/category/" + id + "/entries/all"), t("Category", "Categoria")]);
            }
            for (const feed of S.feeds) {
                commands.push([feed.title, () => location.assign(base + "/feed/" + feed.id + "/entries/all"), "Feed"]);
            }
            if (input.isConnected) render();
        }).catch(error);
    }

    let zenButton;
    function zen(enabled = !document.body.classList.contains("sr-zen")) {
        document.body.classList.toggle("sr-zen", enabled);
        zenButton.textContent = enabled ? t("Exit Zen", "Esci da Zen") : zenTitle;
        zenButton.setAttribute("aria-pressed", String(enabled));
        S.prefer("zen", enabled);
    }

    const layout = [
        ["readerSize", t("Text size", "Dimensione testo"), 14, 32, 1, 18, "px"],
        ["readerLine", t("Line height", "Interlinea"), 1.2, 2.4, 0.05, 1.75, ""],
        ["readerWidth", t("Column width", "Larghezza colonna"), 420, 1100, 10, 680, "px"],
    ];
    function applyLayout() {
        for (const [key, , , , , initial, unit] of layout) {
            document.body.style.setProperty("--" + key, S.pref(key, initial) + unit);
        }
    }

    function settings() {
        const controls = layout.map(([key, title, min, max, step, initial, unit]) => {
            const input = el("input", {type: "range", min, max, step, value: S.pref(key, initial)});
            const output = el("output", {}, input.value + unit);
            input.addEventListener("input", () => {
                output.textContent = input.value + unit;
                S.prefer(key, Number(input.value));
                applyLayout();
            });
            return el("label", {class: "sr-slider"}, title, output, input);
        });
        const swipeControls = [false, true].map(article => {
            const fields = [true, false].map(left => {
                const keys = ["status", "star", "save", "snooze", "undo", "off"];
                if (article) keys.unshift("previous", "next");
                const select = el("select", {}, keys.map(key => el("option", {value: key}, actions[key])));
                select.value = swipeAction(article, left);
                select.addEventListener("change", () => S.prefer(swipeKey(article, left), select.value));
                return el("label", {}, left ? t("Swipe left", "Scorri a sinistra") : t("Swipe right", "Scorri a destra"), select);
            });
            return el("fieldset", {}, el("legend", {}, article ? t("Article", "Articolo") : t("List", "Elenco")), row(...fields));
        });
        const track = el("input", {type: "checkbox", checked: tracking()});
        track.addEventListener("change", () => { track.checked = S.toggleTracking(track.checked); });
        S.showPage("reading", ...controls,
            el("label", {}, track, " ", t("Record active reading time and completions for statistics", "Registra tempo di lettura attiva e completamenti per le statistiche")),
            ...swipeControls);
    }

    function setupCode() {
        for (const pre of S.article.querySelectorAll("pre")) {
            if (pre.closest(".sr-code")) continue;
            const code = pre.querySelector("code") || el("code");
            const source = pre.textContent;
            const lang = language(code) || language(pre);
            const fragment = document.createDocumentFragment();
            for (const [type, text] of tokenize(source, lang)) {
                fragment.append(type ? el("span", {class: "sr-" + type}, text) : text);
            }
            code.replaceChildren(fragment);
            pre.replaceChildren(code);
            const copy = button(t("Copy", "Copia"), async () => {
                try {
                    await navigator.clipboard.writeText(source);
                    S.toast(t("Copied", "Copiato"));
                } catch {
                    S.toast(t("Cannot access clipboard", "Appunti non disponibili"));
                }
            });
            const fold = button(t("Fold", "Comprimi"), () => {
                pre.hidden = !pre.hidden;
                fold.textContent = pre.hidden ? t("Expand", "Espandi") : t("Fold", "Comprimi");
            });
            const numbers = el("span", {class: "sr-numbers", "aria-hidden": "true"});
            const lines = source.split("\n").length;
            numbers.dataset.lines = Array.from({length: lines}, (_, i) => i + 1).join("\n");
            const toggle = button(t("Line numbers", "Numeri di riga"), () => {
                numbers.hidden = !numbers.hidden;
                toggle.setAttribute("aria-pressed", String(!numbers.hidden));
                S.prefer("lineNumbers", !numbers.hidden);
            });
            numbers.hidden = !S.pref("lineNumbers", false);
            toggle.setAttribute("aria-pressed", String(!numbers.hidden));
            const wrap = el("div", {class: "sr-code"});
            const bar = row(el("span", {}, Object.hasOwn(keywords, lang) ? lang.toUpperCase() : t("Code", "Codice")), toggle, copy, fold);
            pre.before(wrap);
            wrap.append(bar, pre);
            pre.prepend(numbers);
        }
    }

    let notes = {};
    let notesRequest = 0;
    let selectedQuote;
    let highlight;
    const orphaned = new Set();

    function textNodes() {
        const walker = document.createTreeWalker(S.article, NodeFilter.SHOW_TEXT);
        const nodes = [];
        let text = "";
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (node.parentElement.closest(".sr-code > .sr-actions, .media-controls")) continue;
            nodes.push({node, offset: text.length});
            text += node.data;
        }
        return {nodes, text};
    }

    function paint() {
        const marks = S.article.querySelectorAll("mark[data-sr-note]");
        for (const mark of marks) mark.replaceWith(...mark.childNodes);
        if (marks.length) S.article.normalize();
        orphaned.clear();
        const current = Object.entries(notes).filter(([, note]) => note.entry_id === S.id);
        if (!current.length) return;
        const {text} = textNodes();
        for (const [key, note] of current) {
            const start = locateQuote(text, note);
            if (start < 0) {
                orphaned.add(key);
                continue;
            }
            const end = start + note.quote.length;
            for (const {node, offset} of textNodes().nodes) {
                if (offset >= end) break;
                if (offset + node.length <= start) continue;
                const range = document.createRange();
                range.setStart(node, Math.max(0, start - offset));
                range.setEnd(node, Math.min(node.length, end - offset));
                const mark = el("mark", {"data-sr-note": key, "data-annotated": !!note.body, tabindex: 0, role: "button", title: t("Edit note", "Modifica nota")});
                range.surroundContents(mark);
            }
        }
    }

    function selectionChanged() {
        highlight.hidden = true;
        const selection = getSelection();
        if (!selection?.rangeCount || selection.isCollapsed || S.panel.open || document.querySelector(".sr-editor[open]")) return;
        const range = selection.getRangeAt(0);
        if (!S.article.contains(range.commonAncestorContainer) || !selection.toString().trim()) return;
        const {nodes, text} = textNodes();
        const selected = nodes.filter(({node}) => range.intersectsNode(node));
        if (!selected.length) return;
        const first = selected[0];
        const last = selected.at(-1);
        const start = first.offset + (range.startContainer === first.node ? range.startOffset : 0);
        const end = last.offset + (range.endContainer === last.node ? range.endOffset : last.node.length);
        if (start >= end) return;
        const title = document.querySelector(".entry-header h1 a");
        if (!title) return;
        selectedQuote = {
            entry_id: S.id, title: title.textContent.trim(), url: title.href,
            quote: text.slice(start, end), start, prefix: text.slice(Math.max(0, start - 64), start), suffix: text.slice(end, end + 64),
            tags: [], body: "",
        };
        highlight.hidden = false;
        const bounds = highlight.getBoundingClientRect();
        const rect = range.getBoundingClientRect();
        const left = rect.left + (rect.width - bounds.width) / 2;
        highlight.style.left = Math.max(8, Math.min(left, innerWidth - bounds.width - 8)) + "px";
        const top = rect.top > bounds.height + 16 ? rect.top - bounds.height - 8 : rect.bottom + 8;
        highlight.style.top = Math.max(8, Math.min(top, innerHeight - bounds.height - 8)) + "px";
    }

    function reveal(key) {
        const mark = S.article.querySelector('[data-sr-note="' + CSS.escape(key) + '"]');
        if (!mark) return S.toast(t("Passage missing from current article", "Passaggio assente nell’articolo attuale"));
        mark.focus({preventScroll: true});
        mark.scrollIntoView({block: "center"});
    }

    async function persist(key, value, previous) {
        const result = value ? await S.put("note", key, value, previous) : await S.remove("note", key, previous);
        if (result?.conflict) {
            await S.open("notes");
            S.toast(t("Both versions saved. Review the two notes.", "Entrambe le versioni salvate. Confronta le due note."));
            return;
        }
        if (value) notes[key] = value;
        else delete notes[key];
        if (S.article) paint();
    }

    function selectionTools() {
        const mark = button(t("Highlight", "Evidenzia"), () => capture(false));
        const add = button(t("Add note", "Aggiungi nota"), () => capture(true));
        const menu = el("div", {class: "sr-highlight", hidden: true, role: "group", "aria-label": notesTitle}, mark, add);
        menu.addEventListener("pointerdown", event => event.preventDefault());
        async function capture(withNote) {
            const quote = selectedQuote;
            if (!quote || menu.hidden) return;
            menu.hidden = true;
            getSelection()?.removeAllRanges();
            const match = Object.keys(notes).find(key => {
                const note = notes[key];
                return note.entry_id === S.id && note.quote === quote.quote && note.prefix === quote.prefix && note.suffix === quote.suffix;
            });
            if (match) return editNote(match);
            const key = S.uuid();
            if (withNote) return editNote(key, quote);
            const value = {...quote, updated: new Date().toISOString()};
            try {
                await persist(key, value, null);
                S.toast(t("Highlighted", "Evidenziato"), t("Undo", "Annulla"), async event => {
                    event.currentTarget.disabled = true;
                    await persist(key, null, value);
                    S.toast(t("Highlight removed", "Evidenziazione rimossa"));
                });
            } catch (err) {
                editNote(key, quote);
                throw err;
            }
        }
        return menu;
    }

    function editNote(key, note = notes[key], onSave) {
        const previous = notes[key] || null;
        const body = el("textarea", {rows: 4, placeholder: t("Write a note…", "Scrivi una nota…"), autofocus: true});
        body.value = note.body || "";
        const originalTags = (note.tags || []).join(", ");
        const tags = el("input", {value: originalTags, placeholder: t("Separate with commas", "Separa con virgole")});
        const problem = el("p", {role: "alert", hidden: true});
        const dirty = () => body.value !== (note.body || "") || tags.value !== originalTags;
        const guard = event => {
            if (dirty() || save.disabled) {
                event.preventDefault();
                event.returnValue = true;
            }
        };
        function cancelEdit() {
            if (!save.disabled && (!dirty() || confirm(t("Discard unsaved changes?", "Scartare le modifiche non salvate?")))) editor.close();
        }
        const cancel = button(t("Cancel", "Annulla"), cancelEdit);
        const save = button(t("Save", "Salva"), () => submit(false));
        save.className = "sr-save";
        const remove = button(t("Delete", "Elimina"), () => submit(true));
        remove.className = "sr-delete";
        const editor = el("dialog", {class: "sr-editor", "aria-labelledby": "sr-editor-title"},
            el("header", {}, cancel, el("h2", {id: "sr-editor-title"}, previous ? t("Edit note", "Modifica nota") : t("Add note", "Aggiungi nota")), save),
            el("blockquote", {dir:"auto"}, note.quote),
            el("label", {}, t("Note · Markdown", "Nota · Markdown"), body),
            el("label", {}, "Tag", tags), problem, previous ? remove : null);
        async function submit(deleting) {
            if (save.disabled || deleting && !confirm(t("Delete this highlight and its note?", "Eliminare l’evidenziazione e la nota?"))) return;
            const updated = new Date(Math.max(Date.now(), (Date.parse(note.updated) || 0) + 1)).toISOString();
            const value = deleting ? null : {...note, body: body.value, updated,
                tags: [...new Set(tags.value.split(",").map(tag => tag.trim().replace(/^#+/, "")).filter(Boolean))]};
            save.disabled = remove.disabled = cancel.disabled = body.readOnly = tags.readOnly = true;
            try {
                await persist(key, value, previous);
            } catch (err) {
                save.disabled = remove.disabled = cancel.disabled = body.readOnly = tags.readOnly = false;
                problem.hidden = false;
                problem.textContent = err.message;
                return;
            }
            editor.close();
            onSave?.();
        }
        editor.addEventListener("cancel", event => { event.preventDefault(); cancelEdit(); });
        editor.addEventListener("keydown", event => {
            event.stopPropagation();
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
                event.preventDefault();
                submit(false);
            }
        });
        editor.addEventListener("close", () => {
            window.removeEventListener("beforeunload", guard);
            editor.remove();
        }, {once: true});
        window.addEventListener("beforeunload", guard);
        document.body.append(editor);
        editor.showModal();
    }

    function markdown(note) {
        const tags = (note.tags || []).map(tag => "#" + tag.replace(/[^\p{L}\d_/-]+/gu, "_")).join(" ");
        return ["## " + note.title, note.url, note.quote.split("\n").map(line => "> " + line).join("\n"), note.body, tags].join("\n\n");
    }

    async function library() {
        let local = Boolean(S.id);
        let all;
        S.invalidate();
        const request = ++notesRequest;
        const data = await S.all("note", S.id);
        if (request !== notesRequest) return;
        notes = data;
        if (S.article) paint();
        const hint = t("Search notes, quotes and tags", "Cerca note, citazioni e tag");
        const search = el("input", {type: "search", placeholder: hint, "aria-label": hint});
        const list = el("div", {class: "sr-notes"});
        const count = el("span", {role: "status", "aria-label": t("Results", "Risultati")});
        const current = button(t("This article", "Questo articolo"), () => scope(true));
        const entire = button(t("All notes", "Tutte le note"), () => scope(false));
        async function scope(article) {
            if (!article) {
                entire.disabled = true;
                try {
                    all ??= await S.all("note");
                } finally {
                    entire.disabled = false;
                }
                if (!list.isConnected) return;
                notes = all;
            }
            local = article;
            render();
        }
        let matches;
        const edit = key => editNote(key, notes[key], render);
        const random = button(t("Random highlight", "Citazione casuale"), () => edit(matches[Math.floor(Math.random() * matches.length)][0]));
        const download = button(t("Export Markdown", "Esporta Markdown"), () => {
            S.download("Miniflux.md", new Blob([matches.map(([, note]) => markdown(note)).join("\n\n---\n\n")], {type: "text/markdown"}));
        });
        function render() {
            const query = search.value.trim().toLowerCase().replace(/^#/, "");
            current.setAttribute("aria-pressed", String(local));
            entire.setAttribute("aria-pressed", String(!local));
            matches = Object.entries(notes).filter(([, note]) => (!local || note.entry_id === S.id) &&
                [note.title, note.quote, note.body, ...(note.tags || [])].join(" ").toLowerCase().includes(query));
            matches.sort((a, b) => b[1].updated.localeCompare(a[1].updated));
            list.replaceChildren();
            count.textContent = matches.length === 1 ? t("1 result", "1 risultato") : matches.length + t(" results", " risultati");
            random.hidden = matches.length < 2;
            download.hidden = !matches.length;
            for (const [key, note] of matches) {
                const here = note.entry_id === S.id && S.article;
                const jump = button(here ? t("Show passage", "Vai al passaggio") : t("Open article", "Apri articolo"), () => {
                    if (!here) return S.read(note.entry_id, "#note-" + key);
                    S.close();
                    reveal(key);
                });
                list.append(el("section", {},
                    !local && el("h3", {}, note.title),
                    el("blockquote", {dir: "auto"}, note.quote),
                    note.body && el("p", {dir:"auto"}, note.body),
                    note.tags?.length ? el("small", {}, note.tags.map(tag => "#" + tag).join(" ")) : null,
                    row(orphaned.has(key) ? el("small", {}, t("Passage missing from current article", "Passaggio assente nell’articolo attuale")) : jump,
                        button(t("Edit", "Modifica"), () => edit(key)))));
            }
            if (!matches.length) list.append(query ? empty() : el("p", {}, t("Select text in an article to highlight it or add a note.", "Seleziona il testo di un articolo per evidenziarlo o aggiungere una nota.")));
        }
        search.addEventListener("input", render);
        S.showPage("notes", el("div", {class: "sr-note-filters"}, S.id ? row(current, entire) : null, search,
            row(count, random, download)), list);
        render();
    }

    async function continueReading() {
        await S.refresh();
        const list = el("div", {class: "sr-palette"});
        await S.readList(list, {source: "progress"}, entry => {
            const saved = entry.doc;
            if (saved?.percent > 0 && saved.percent < 100) {
                return button(saved.percent + "% · " + entry.title, () => S.read(entry.id, "#resume", entry.status));
            }
            return null;
        });
        S.showPage("continue", list);
    }

    let progress;
    let dirty = false;
    let timer;
    let activity;
    let activeSeconds = 0;
    let completedArticle = false;
    let lastInput = Date.now();
    let lastTick = lastInput;
    const tracking = () => S.pref("tracking", false) === true;

    function flushActivity() {
        const batch = activity;
        activity = undefined;
        if (batch && tracking()) {
            S.activity(S.id, batch.seconds, batch.completed, new Date(batch.start).toISOString()).catch(S.warn);
        }
    }

    function flush() {
        if (dirty) {
            dirty = false;
            const saved = progress;
            S.put("progress", S.id, saved).catch(err => {
                if (saved === progress) dirty = true;
                S.warn(err);
            });
        }
        flushActivity();
    }

    function record(now, completed) {
        if (!tracking()) {
            activeSeconds = 0;
            activity = undefined;
            return;
        }
        if (activity && Math.floor(activity.start / 3600000) !== Math.floor(now / 3600000)) flushActivity();
        activity ??= {start: now, seconds: 0, completed: false};
        activeSeconds++;
        activity.seconds++;
        if (completed && activeSeconds >= 5 && !completedArticle) {
            activity.completed = true;
            completedArticle = true;
        }
        if (activity.seconds >= 20) flushActivity();
    }

    S.toggleTracking = enabled => {
        S.prefer("tracking", enabled);
        activity = undefined;
        activeSeconds = 0;
        completedArticle = false;
        lastInput = lastTick = Date.now();
        return tracking();
    };

    function readingProgress() {
        const meter = el("progress", {max: 100, value: 0, "aria-label": continueTitle, class: "sr-meter"});
        const resume = button(continueTitle, () => {
            const paragraphs = Array.from(S.article.querySelectorAll("p"));
            const matches = p => progress.excerpt && p?.textContent.trim().startsWith(progress.excerpt);
            const paragraph = matches(paragraphs[progress.paragraph]) ? paragraphs[progress.paragraph] : paragraphs.find(matches);
            const bounds = S.article.getBoundingClientRect();
            const target = paragraph ? paragraph.getBoundingClientRect().top + (progress.offset || 0) : bounds.top + bounds.height * progress.percent / 100;
            window.scrollBy(0, target - innerHeight / 3);
            resume.hidden = true;
        });
        resume.hidden = true;
        S.article.before(resume, meter);
        const initial = window.scrollY;
        S.get("progress", S.id).then(value => {
            if (!value || progress) return;
            progress = value;
            if (location.hash === "#resume" && value.percent > 0 && value.percent < 100) resume.click();
            else if (value.percent > 0 && value.percent < 100) {
                resume.textContent += " · " + value.percent + "%";
                resume.hidden = false;
            }
        }).catch(error);
        const update = () => {
            if (S.panel.open) return;
            const bounds = S.article.getBoundingClientRect();
            if (!bounds.height) return;
            const percent = bounds.bottom <= innerHeight ? 100 :
                Math.max(0, Math.min(99, Math.round(100 * (innerHeight / 3 - bounds.top) / Math.max(1, bounds.height))));
            meter.value = percent;
            if (window.scrollY === initial || percent === 0 || progress?.percent === percent) return;
            const paragraphs = Array.from(S.article.querySelectorAll("p"));
            const paragraph = paragraphs.findLastIndex(p => p.getBoundingClientRect().top <= innerHeight / 3);
            const offset = paragraph < 0 ? 0 : innerHeight / 3 - paragraphs[paragraph].getBoundingClientRect().top;
            progress = {percent, paragraph, offset, excerpt: paragraphs[paragraph]?.textContent.trim().slice(0, 100), updated: new Date().toISOString()};
            dirty = true;
            resume.hidden = true;
            clearTimeout(timer);
            timer = setTimeout(flush, 1500);
        };
        update();
        window.addEventListener("scroll", update, {passive: true});
        for (const type of ["scroll", "pointerdown", "keydown"]) {
            window.addEventListener(type, () => { lastInput = Date.now(); }, {passive: true});
        }
        setInterval(() => {
            const now = Date.now();
            const interval = now - lastTick;
            lastTick = now;
            if (document.hidden || S.panel.open || now - lastInput > 60000 || interval > 2000) return;
            const bounds = S.article.getBoundingClientRect();
            if (bounds.bottom <= 0 || bounds.top >= innerHeight || !bounds.height) return;
            record(now, bounds.bottom <= innerHeight);
            if (activeSeconds >= 5 && bounds.bottom <= innerHeight && progress?.percent !== 100) {
                progress = {percent: 100, paragraph: -1, updated: new Date().toISOString()};
                dirty = true;
            }
        }, 1000);
        document.addEventListener("visibilitychange", () => {
            if (document.hidden) flush();
            else lastTick = Date.now();
        });
        window.addEventListener("storage", () => {
            if (!tracking()) {
                activity = undefined;
                activeSeconds = 0;
            }
        });
        window.addEventListener("pagehide", flush);
    }

    S.refreshArticle = () => {
        setupCode();
        paint();
    };

    S.register("notes", notesTitle, library);
    S.register("continue", continueTitle, continueReading);
    S.register("reading", settingsTitle, settings);
    S.ready(() => {
        S.palette = palette;
        document.addEventListener("keydown", event => {
            if (event.target.closest(".sr-editor")) return;
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
                if (event.isComposing || event.target.closest("input,textarea,select,[contenteditable=true]")) return;
                event.preventDefault();
                palette();
            } else if (event.key === "Escape" && document.body.classList.contains("sr-zen") && !S.panel.open) {
                zen(false);
            }
        }, true);
        if (!S.article) return;
        zenButton = button(zenTitle, () => zen());
        zenButton.className = "sr-exit-zen";
        S.article.before(zenButton);
        S.tools.prepend(button(zenTitle, () => { S.close(); zen(true); }),
            button(t("Text size & display", "Testo e aspetto"), () => S.open("reading")),
            button(t("Notes", "Note"), () => S.open("notes")));
        applyLayout();
        zen(S.pref("zen", false));
        setupCode();
        readingProgress();
        highlight = selectionTools();
        document.body.append(highlight);
        document.addEventListener("selectionchange", selectionChanged);
        window.addEventListener("scroll", () => { highlight.hidden = true; }, {passive: true});
        function openMark(event) {
            if (event.type === "keydown" && !["Enter", " "].includes(event.key)) return;
            const mark = event.target.closest("[data-sr-note]");
            if (!mark || !notes[mark.dataset.srNote] || !getSelection()?.isCollapsed) return;
            event.preventDefault();
            editNote(mark.dataset.srNote);
        }
        S.article.addEventListener("click", openMark);
        S.article.addEventListener("keydown", openMark);
        const request = ++notesRequest;
        S.all("note",S.id).then(data => {
            if (request !== notesRequest) return;
            notes = {...data, ...notes};
            paint();
            if (location.hash.startsWith("#note-")) {
                const key = location.hash.slice(6);
                if (!notes[key]) return;
                reveal(key);
            }
        }).catch(error);
    });
})();
