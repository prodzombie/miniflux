// The reader runs on every page, including pages without an open article.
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

    // Match complete strings and comments before words. Emit only source text and
    // fixed CSS classes. Unknown languages retain the original plain text.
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

    // Resolve the quote against the current article, giving more weight to
    // matching context than to its previous position after a feed edit.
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
    S.readerHelpers = {tokenize, locateQuote, language};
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
                await S.set(id, {status: next});
                setReadStatusButtonState(control, next);
                element.classList.replace("item-status-" + status, "item-status-" + next);
                const delta = next === "read" ? -1 : 1;
                updateUnreadCounterValue(delta, delta);
            } else {
                await S.set(id, {starred: !starred});
                setStarredButtonState(control, starred ? "unstar" : "star");
            }
            const message = control.dataset[action === "status" ? (status === "read" ? "toastUnread" : "toastRead") : (starred ? "toastUnstar" : "toastStar")];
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
        input.focus();
        render();
        S.load().then(() => {
            const categories = new Map(S.entries.map(entry => [entry.category_id, entry.category]));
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
        const track = el("input", {type: "checkbox", checked: S.pref("tracking", false)});
        track.addEventListener("change", () => S.toggleTracking(track.checked));
        S.show(settingsTitle, ...controls,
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
                const mark = el("mark", {"data-sr-note": key, tabindex: 0, role: "button", title: t("Edit note", "Modifica nota")});
                range.surroundContents(mark);
            }
        }
    }

    function selectionChanged() {
        highlight.hidden = true;
        const selection = getSelection();
        if (!selection?.rangeCount || selection.isCollapsed) return;
        const range = selection.getRangeAt(0);
        if (!S.article.contains(range.commonAncestorContainer) || !selection.toString().trim()) return;
        const {nodes, text} = textNodes();
        const first = nodes.find(({node}) => range.intersectsNode(node));
        const last = nodes.findLast(({node}) => range.intersectsNode(node));
        if (!first || !last) return;
        const start = first.offset + (range.startContainer === first.node ? range.startOffset : 0);
        const end = last.offset + (range.endContainer === last.node ? range.endOffset : last.node.length);
        if (start >= end) return;
        const title = document.querySelector(".entry-header h1 a");
        selectedQuote = {
            entry_id: S.id, title: title.textContent.trim(), url: title.href,
            quote: text.slice(start, end), start, prefix: text.slice(Math.max(0, start - 64), start), suffix: text.slice(end, end + 64),
            tags: [], body: "",
        };
        const position = range.getBoundingClientRect();
        highlight.style.left = Math.max(8, Math.min(position.left, innerWidth - 180)) + "px";
        highlight.style.top = Math.max(8, Math.min(position.top - 50, innerHeight - 60)) + "px";
        highlight.hidden = false;
    }

    function editNote(key, note = notes[key]) {
        const body = el("textarea", {rows: 5, placeholder: t("Markdown note", "Nota in Markdown")});
        body.value = note.body;
        const tags = el("input", {value: note.tags.join(", "), placeholder: t("Tags separated by commas", "Tag separati da virgole")});
        const save = button(t("Save", "Salva"), async () => {
            save.disabled = true;
            const value = {...note, body: body.value, tags: tags.value.split(",").map(tag => tag.trim()).filter(Boolean), updated: new Date().toISOString()};
            try {
                await S.put("note", key, value);
                notes[key] = value;
                if (S.article) paint();
                S.close();
            } catch {
                save.disabled = false;
                error();
            }
        });
        const remove = button(t("Delete", "Elimina"), async () => {
            if (!confirm(t("Delete this highlight?", "Eliminare questa evidenziazione?"))) return;
            try {
                await S.remove("note", key);
                delete notes[key];
                if (S.article) paint();
                S.close();
            } catch {
                error();
            }
        });
        S.show(notesTitle, el("blockquote", {}, note.quote), body, tags, row(save, notes[key] ? remove : null));
        body.focus();
    }

    function markdown(note) {
        const tags = note.tags.map(tag => "#" + tag.replace(/[^\p{L}\d_/-]+/gu, "_")).join(" ");
        return ["## " + note.title, note.url, note.quote.split("\n").map(line => "> " + line).join("\n"), note.body, tags].join("\n\n");
    }

    async function library() {
        notes = await S.all("note");
        if (S.article) paint();
        const search = el("input", {type: "search", placeholder: t("Search notes, quotes and tags", "Cerca note, citazioni e tag")});
        const list = el("div", {class: "sr-notes"});
        let matches;
        function render() {
            const query = search.value.toLowerCase();
            matches = Object.entries(notes).filter(([, note]) => [note.title, note.quote, note.body, ...note.tags].join(" ").toLowerCase().includes(query));
            matches.sort((a, b) => b[1].updated.localeCompare(a[1].updated));
            list.replaceChildren(...matches.map(([key, note]) => el("section", {},
                el("h3", {}, note.title),
                el("blockquote", {}, note.quote),
                el("p", {}, note.body),
                el("small", {}, note.tags.map(tag => "#" + tag).join(" ")),
                orphaned.has(key) ? el("p", {}, t("Passage missing from current article", "Passaggio assente nell’articolo attuale")) : null,
                row(button(t("Open article", "Apri articolo"), () => S.read(note.entry_id, "#note-" + key)),
                    button(t("Edit", "Modifica"), () => editNote(key))))));
            if (!matches.length) list.append(empty());
        }
        search.addEventListener("input", render);
        S.show(notesTitle, search, row(
            button(t("Random highlight", "Citazione casuale"), () => {
                if (matches.length) editNote(matches[Math.floor(Math.random() * matches.length)][0]);
            }),
            button(t("Export for Obsidian", "Esporta per Obsidian"), () => {
                if (matches.length) S.download("Miniflux.md", new Blob([matches.map(([, note]) => markdown(note)).join("\n\n---\n\n")], {type: "text/markdown"}));
            })), list);
        render();
    }

    async function continueReading() {
        await S.load();
        const entries = S.entries.filter(entry => {
            const progress = S.progress[entry.id];
            return progress?.percent > 0 && progress.percent < 100;
        });
        entries.sort((a, b) => S.progress[b.id].updated.localeCompare(S.progress[a.id].updated));
        S.show(continueTitle, entries.length ? el("div", {class: "sr-palette"}, entries.map(entry =>
            button(S.progress[entry.id].percent + "% · " + entry.title, () => S.read(entry.id, "#resume")))) : empty());
    }

    let progress;
    let seconds = 0;
    let lastInput = Date.now();
    let completion = false;
    let dirty = false;
    let timer;
    function flush() {
        if (dirty) {
            dirty = false;
            S.put("progress", S.id, progress).catch(() => { dirty = true; });
        }
        if (seconds && S.pref("tracking", false)) {
            S.activity(S.id, seconds, completion).catch(error);
            seconds = 0;
            completion = false;
        }
    }

    S.toggleTracking = enabled => {
        S.prefer("tracking", enabled);
        seconds = 0;
        completion = false;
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
            if (location.hash === "#resume") resume.click();
            else if (value.percent > 0 && value.percent < 100) {
                resume.textContent += " · " + value.percent + "%";
                resume.hidden = false;
            }
        }).catch(error);
        const update = () => {
            const bounds = S.article.getBoundingClientRect();
            const percent = bounds.bottom <= innerHeight ? 100 :
                Math.max(0, Math.min(99, Math.round(100 * (innerHeight / 3 - bounds.top) / Math.max(1, bounds.height))));
            meter.value = percent;
            if (window.scrollY === initial || percent === 0 || progress?.percent === percent) return;
            if (progress?.percent !== 100 && percent === 100) completion = true;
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
            if (!S.pref("tracking", false) || document.hidden || Date.now() - lastInput > 60000 || S.panel.open) return;
            if (meter.value === 100 && progress?.percent !== 100) {
                completion = true;
                progress = {percent: 100, paragraph: -1, updated: new Date().toISOString()};
                dirty = true;
            }
            seconds++;
            if (seconds >= 20) flush();
        }, 1000);
        document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });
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
        S.tools.append(button("⌘ / Ctrl K", palette));
        document.addEventListener("keydown", event => {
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
        const controls = row(zenButton, button(settingsTitle, settings), button(notesTitle, library));
        controls.classList.add("sr-controls");
        S.article.before(controls);
        applyLayout();
        zen(S.pref("zen", false));
        setupCode();
        readingProgress();
        highlight = button(t("Highlight", "Evidenzia"), () => {
            getSelection().removeAllRanges();
            editNote(S.uuid(), selectedQuote);
        });
        highlight.hidden = true;
        highlight.classList.add("sr-highlight");
        highlight.addEventListener("pointerdown", event => event.preventDefault());
        document.body.append(highlight);
        document.addEventListener("selectionchange", selectionChanged);
        function openMark(event) {
            if (event.type === "keydown" && !["Enter", " "].includes(event.key)) return;
            const mark = event.target.closest("[data-sr-note]");
            if (!mark || !notes[mark.dataset.srNote] || !getSelection().isCollapsed) return;
            event.preventDefault();
            editNote(mark.dataset.srNote);
        }
        S.article.addEventListener("click", openMark);
        S.article.addEventListener("keydown", openMark);
        S.all("note").then(data => {
            notes = data;
            paint();
            if (location.hash.startsWith("#note-")) {
                const key = location.hash.slice(6);
                if (notes[key]) S.article.querySelector('[data-sr-note="' + CSS.escape(key) + '"]')?.scrollIntoView();
            }
        }).catch(error);
    });
})();
