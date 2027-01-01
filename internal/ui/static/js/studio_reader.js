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


    const normalized = text => text.trim().replace(/\s+/gu," ");
    function anchor(lines, paragraph) {
        return {paragraph, quote:lines[paragraph].slice(0,512),
            before:lines[paragraph-1]?.slice(-64), after:lines[paragraph+1]?.slice(0,64)};
    }
    function locate(lines, mark) {
        const quote = mark.quote || mark.excerpt;
        if (!quote) return -1;
        let best = -1, score = -Infinity;
        lines.forEach((text,i) => {
            if (!text.startsWith(normalized(quote))) return;
            const context = Number(Boolean(mark.before && lines[i-1]?.endsWith(mark.before))) +
                Number(Boolean(mark.after && lines[i+1]?.startsWith(mark.after)));
            const rank = context - Math.abs(i-mark.paragraph)/(lines.length+1);
            if (rank > score) { score = rank; best = i; }
        });
        return best;
    }

    const S = globalThis.Studio;
    if (!S) return;
    S.readerHelpers = {tokenize, language, anchor, locate};
    if (!S.ready) return;
    const {el,t,button} = S;
    const row = (...nodes) => el("div", {class: "sr-actions"}, ...nodes);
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

            const wrap = el("div", {class: "sr-code"});
            const bar = row(el("span", {}, Object.hasOwn(keywords, lang) ? lang.toUpperCase() : t("Code", "Codice")), copy);
            pre.before(wrap);
            wrap.append(bar, pre);
        }
    }
    const title = () => t("Bookmarks","Segnalibri");
    const resumeTitle = () => t("Continue reading","Riprendi");
    const entryURL = id => S.base + "/unread/entry/" + id;
    const libraryURL = S.base + "/offline?view=bookmarks";
    const icon = name => document.getElementById("icon-"+name).content.cloneNode(true);
    let entries = new Map(), marks = [], progress = new Map(), local, current, ready = false;
    let paragraphs = [], lines = [], byParagraph = new Map();

    S.hasMedia = id => entries.get(id)?.media && navigator.onLine;
    function describe(item) {
        const heading = item.querySelector(".item-title a, .entry-header h1 a");
        return {id:Number(item.dataset.id),title:heading?.textContent.trim(),
            url:item.querySelector(".entry-header h1 a, [data-original-link]")?.href,
            feed:item.querySelector(".item-meta-info-title, .entry-website")?.textContent.trim(),
            status:item.querySelector("[data-toggle-status]")?.dataset.value,
            starred:item.querySelector("[data-toggle-starred]")?.dataset.value === "star"};
    }
    function reflect(item, values) {
        const star = item.querySelector("[data-toggle-starred]");
        const status = item.querySelector("[data-toggle-status]");
        if (star && values.starred != null) {
            const state = values.starred ? "star" : "unstar";
            if (!S.shell) setStarredButtonState(star,state);
            else {
                star.dataset.value = state;
                star.replaceChildren(icon(values.starred ? "unstar" : "star"));
                star.setAttribute("aria-label",values.starred ? t("Remove from saved","Rimuovi dai salvati") : t("Save","Salva"));
            }
            star.setAttribute("aria-pressed",String(values.starred));
        }
        if (status && values.status) {
            if (!S.shell) setReadStatusButtonState(status,values.status);
            else {
                status.dataset.value = values.status;
                status.textContent = values.status === "read" ? t("Mark unread","Segna come non letto") : t("Mark read","Segna come letto");
            }
            item.classList.toggle("item-status-read",values.status === "read");
            item.classList.toggle("item-status-unread",values.status === "unread");
        }
    }

    let manual = false, refreshTimer;
    async function setState(item, values, automatic = false, undo = true, swipe = false) {
        const previous = describe(item);
        const id = previous.id;
        const key = values.status ? "status" : "starred";
        if (!id || previous[key] === values[key]) return;
        if (key === "status" && !automatic && item.matches(".entry")) manual = true;
        await S.write("state",{id,...values},previous);
        reflect(item,values);
        if (key === "status" && !S.shell) {
            const delta = values.status === "read" ? -1 : 1;
            updateUnreadCounterValue(delta,delta);
            clearTimeout(refreshTimer);
            if (!S.article && unreadListNeedsRefresh()) {
                refreshTimer = setTimeout(() => {
                    if (navigator.onLine && unreadListNeedsRefresh()) location.reload();
                },swipe ? 6000 : 250);
            }
        }
        if (values.starred && local) {
            const entry = entries.get(id) || previous;
            if (!S.cached.has(id)) S.cache(entry).catch(S.warn);
        }
        if (undo) {
            const message = key === "status" ? (values.status === "read" ? t("Read","Letto") : t("Unread","Da leggere")) :
                (values.starred ? t("Saved","Salvato") : t("Removed from saved","Rimosso dai salvati"));
            S.toast(message,t("Undo","Annulla"),() => {
                if (describe(item)[key] === values[key]) return setState(item,{[key]:previous[key]},false,false);
            });
        }
    }
    S.changeState = (item,values) => setState(item,values).catch(S.warn);
    S.swipe = (item,distance,article) => {
        if (article) return goToPage(distance < 0 ? "next" : "previous");
        setState(item,{status:describe(item).status === "read" ? "unread" : "read"},false,true,true).catch(S.warn);
    };

    function paint() {
        byParagraph = new Map();
        for (const mark of marks) {
            if (mark.value.entry_id !== current.id) continue;
            const p = paragraphs[locate(lines,mark.value)];
            if (p) byParagraph.set(p,mark);
        }
        for (const p of paragraphs) {
            p.classList.toggle("bookmarked",byParagraph.has(p));
            const control = p.querySelector(".paragraph-pin");
            if (control) control.setAttribute("aria-pressed",String(byParagraph.has(p)));
        }
    }

    async function toggle(p, existing = byParagraph.get(p), undo = true) {
        const mark = existing || {kind:"bookmark",key:S.uuid(),value:{...anchor(lines,paragraphs.indexOf(p)),
            entry_id:current.id,title:current.title,feed:current.feed,updated:new Date().toISOString()}};
        const remove = marks.some(doc => doc.key === mark.key);
        await S.write(remove ? "remove" : "put",remove ? {kind:"bookmark",key:mark.key} : mark,current);
        marks = marks.filter(doc => doc.key !== mark.key);
        if (!remove) marks.unshift(mark);
        paint();
        S.toast(remove ? t("Bookmark removed","Segnalibro rimosso") : t("Bookmarked","Segnalibro aggiunto"),
            t("Undo","Annulla"),undo ? () => toggle(p,mark,false) : null);
    }

    function bindParagraphs() {
        paragraphs = [...S.article.querySelectorAll("p")].filter(p => !p.closest("pre,table") && p.textContent.trim());
        lines = paragraphs.map(p => normalized(p.textContent));
        paragraphs.forEach(p => {
            if (p.querySelector(".paragraph-pin")) return;
            const pin = button("",() => toggle(p));
            pin.append(icon("bookmark"));
            pin.className = "paragraph-pin";
            pin.setAttribute("aria-label",t("Bookmark paragraph","Segnalibro sul paragrafo"));
            p.append(pin);
        });
        paint();
    }
    function jump(mark) {
        const p = paragraphs[locate(lines,mark.value)];
        if (!p) return S.toast(t("Passage no longer available","Passaggio non più disponibile"));
        S.panel.close();
        p.scrollIntoView({block:"center"});
        p.querySelector(".paragraph-pin")?.focus({preventScroll:true});
    }

    function searchField(placeholder, query = "") {
        const value = document.querySelector("main .bottom-search input[type=search]")?.value ?? query;
        const input = el("input",{type:"search",placeholder,"aria-label":placeholder,value});
        input.onkeydown = e => {
            if (e.key === "Enter" && !e.isComposing) input.blur();
        };
        return input;
    }

    let searchSize;
    function trackSearch(bar) {
        if (!searchSize) {
            const style = document.documentElement.style;
            searchSize = new ResizeObserver(([entry]) => {
                style.setProperty("--search-height",entry.target.offsetHeight+"px");
            });
            const viewport = window.visualViewport;
            function position() {
                const inset = viewport.scale === 1 ? window.innerHeight - viewport.height - viewport.offsetTop : 0;
                style.setProperty("--keyboard-inset",Math.max(0,inset)+"px");
            }
            viewport?.addEventListener("resize",position);
            viewport?.addEventListener("scroll",position);
            if (viewport) position();
        }
        searchSize.disconnect();
        searchSize.observe(bar);
    }

    function bottomSearch(input) {
        const bar = el("search",{class:"bottom-search"},el("div",{},input));
        trackSearch(bar);
        return bar;
    }
    const globalSearch = document.querySelector(".bottom-search");
    if (globalSearch) trackSearch(globalSearch);

    function markList(articleOnly) {
        const search = searchField(t("Search passages","Cerca nei passaggi"));
        const list = el("div",{class:"passages"});
        function renderList() {
            const q = search.value.toLowerCase().trim();
            list.replaceChildren();
            for (const mark of marks) {
                const b = mark.value;
                if (articleOnly && b.entry_id !== current.id) continue;
                if (![b.quote,b.feed,b.title].join(" ").toLowerCase().includes(q)) continue;
                const text = el("blockquote",{dir:"auto"},b.quote);
                const link = articleOnly ? button("",() => jump(mark)) :
                    el("a",{href:entryURL(b.entry_id)+"#bookmark-"+encodeURIComponent(mark.key),"data-reader-link":true});
                link.append(text,el("small",{},[b.title,b.feed].filter(Boolean).join(" · ")));
                const remove = button("×",async () => {
                    await S.write("remove",{kind:"bookmark",key:mark.key});
                    marks = marks.filter(m => m.key !== mark.key);
                    if (current) paint();
                    renderList();
                    S.toast(t("Bookmark removed","Segnalibro rimosso"),t("Undo","Annulla"),async () => {
                        await S.write("put",mark);
                        marks = [mark,...marks.filter(m => m.key !== mark.key)];
                        if (current) paint();
                        renderList();
                    });
                });
                remove.setAttribute("aria-label",t("Remove bookmark","Rimuovi segnalibro"));
                list.append(el("section",{},link,remove));
            }
            if (!list.children.length) list.append(el("p",{},q ? t("No results","Nessun risultato") :
                t("Tap a paragraph, then the bookmark icon in the margin.","Tocca un paragrafo, poi l’icona del segnalibro a margine.")));
        }
        search.oninput = renderList;
        renderList();
        return articleOnly ? [list,el("search",{},search)] : [bottomSearch(search),list];
    }

    function applyLayout() {
        const root = document.documentElement.style;
        root.setProperty("--reader-size",S.pref("readerSize",18)+"px");
        root.setProperty("--reader-line",S.pref("readerLine",1.75));
        root.setProperty("--reader-width",S.pref("readerWidth",680)+"px");
        const font = S.pref("readerFont","");
        if (font) root.setProperty("--entry-content-font-family",font === "serif" ? "Georgia, serif" : "var(--font-family)");
        const scheme = S.pref("readerTheme","");
        if (scheme) root.colorScheme = scheme;
    }

    function settings() {
        const controls = [];
        const anchor = paragraphs.find(p => p.getBoundingClientRect().bottom >= innerHeight/3);
        function update(key,value) {
            const top = anchor?.getBoundingClientRect().top;
            S.prefer(key,value);
            applyLayout();
            if (anchor) scrollBy(0,anchor.getBoundingClientRect().top-top);
        }
        for (const [key,label,min,max,step,initial] of [
            ["readerSize",t("Text size","Dimensione testo"),14,32,1,18],
            ["readerLine",t("Line spacing","Interlinea"),1.2,2.4,.05,1.75],
            ["readerWidth",t("Width","Larghezza"),420,1100,10,680]]) {
            if (key === "readerWidth" && innerWidth < 480) continue;
            const input = el("input",{type:"range",min,max,step,value:S.pref(key,initial)});
            const output = el("output",{},input.value);
            input.oninput = () => {output.value = input.value; update(key,Number(input.value));};
            controls.push(el("label",{class:"sr-slider"},label,output,input));
        }
        for (const [key,options] of [["readerFont",{sans:"Sans-serif",serif:"Serif"}],
            ["readerTheme",{"light dark":t("System","Sistema"),light:t("Light","Chiaro"),dark:t("Dark","Scuro")}]]) {
            const choices = row();
            for (const [value,name] of Object.entries(options)) {
                const choice = button(name,() => {
                    update(key,value);
                    for (const item of choices.children) item.setAttribute("aria-pressed",String(item===choice));
                });
                choice.setAttribute("aria-pressed",String(S.pref(key,Object.keys(options)[0])===value));
                choices.append(choice);
            }
            controls.push(choices);
        }
        S.show(t("Reading settings","Aspetto"),...controls);
    }
    function trackProgress(item) {
        const status = item.querySelector("[data-toggle-status]");
        const unread = () => status?.dataset.value === "unread";
        const meter = el("progress",{class:"sr-meter",max:100,value:0,"aria-label":t("Progress","Progresso")});
        item.append(meter);
        const saved = unread() && progress.get(current.id);
        const mark = marks.find(m => "#bookmark-"+encodeURIComponent(m.key) === location.hash);
        if (mark) jump(mark);
        else if (saved?.percent > 0 && saved.percent < 100 && !location.hash.startsWith("#bookmark-")) {
            const p = paragraphs[locate(lines,saved)];
            const rect = S.article.getBoundingClientRect();
            const top = p ? p.getBoundingClientRect().top + (saved.fraction != null ? saved.fraction*p.offsetHeight : saved.offset || 0) :
                rect.top + rect.height*saved.percent/100;
            scrollBy(0,top-innerHeight/3);
        }

        let interacted = false, finish = false, active = 0, bottom = 0, dirty = false;
        let timer, last = scrollY, lastInput = Date.now(), lastTick = lastInput;
        const percent = rect => Math.min(99,Math.max(1,Math.round(100*(innerHeight/3-rect.top)/Math.max(1,rect.height))));
        const bars = hidden => document.body.classList.toggle("reading-down",hidden);
        function save() {
            if (!dirty) return;
            dirty = false;
            if (!unread()) return;
            const paragraph = paragraphs.findLastIndex(p => p.getBoundingClientRect().top <= innerHeight/3);
            const p = paragraphs[paragraph];
            const position = p ? {...anchor(lines,paragraph),fraction:(innerHeight/3-p.getBoundingClientRect().top)/Math.max(p.offsetHeight,1)} : {};
            const value = {...position,percent:finish ? 100 : percent(S.article.getBoundingClientRect()),updated:new Date().toISOString()};
            S.write("put",{kind:"progress",key:String(current.id),value},current).catch(S.warn);
        }
        for (const event of ["wheel","touchmove","keydown","pointerdown"]) {
            window.addEventListener(event,e => {
                if (S.panel.open || e.target.closest?.(".reader-bar")) return;
                lastInput = Date.now();
                if (event !== "pointerdown" && (event !== "keydown" || [" ","End","PageDown","ArrowDown"].includes(e.key))) interacted = true;
            },{passive:true});
        }
        function scroll() {
            const rect = S.article.getBoundingClientRect();
            meter.value = finish ? 100 : percent(rect);
            if (S.panel.open || !interacted) return;
            if (Math.abs(scrollY-last)>8) {
                bars(scrollY>last && scrollY>100 && rect.bottom>innerHeight && !item.querySelector("details[open]"));
                last = scrollY;
            }
            if (finish || scrollY < 10 || !unread()) return;
            dirty = true;
            clearTimeout(timer);
            timer = setTimeout(save,350);
        }
        window.addEventListener("scroll",scroll,{passive:true});
        window.addEventListener("pagehide",save);
        document.addEventListener("visibilitychange",() => {
            if (document.hidden) save();
            lastTick = lastInput = Date.now();
            bottom = 0;
        });
        scroll();
        setInterval(() => {
            const now = Date.now(), elapsed = now-lastTick;
            lastTick = now;
            const rect = S.article.getBoundingClientRect();
            if (document.hidden || S.panel.open || elapsed>1700 || now-lastInput>60000 ||
                rect.top>=innerHeight || rect.bottom<=0 || !rect.height) {
                bottom = 0;
                return;
            }
            active += elapsed;
            const single = rect.height <= innerHeight && scrollY < 10;
            const atEnd = rect.bottom<=innerHeight+1 && (single || interacted);
            bottom = atEnd ? bottom+elapsed : 0;
            if (!finish && bottom>=2000 && (!single || active>=5000)) {
                finish = dirty = true;
                bars(false);
                meter.value = 100;
                save();
                if (!manual && S.pref("autoRead",false) && !(current.media && S.pref("waitMedia",false))) {
                    setState(item,{status:"read"},true).catch(S.warn);
                }
            }
            S.record?.(current.id,now,finish);
        },500);
    }

    function reader(item) {
        S.article = item.querySelector(".entry-content");
        const bar = item.querySelector(".reader-bar");
        const more = bar.querySelector("details");
        const saved = button("",() => S.show(title(),...markList(true),el("a",{href:libraryURL},t("All bookmarks","Tutti i segnalibri"))));
        saved.append(icon("bookmark"));
        saved.setAttribute("aria-label",title());
        const appearance = button("Aa",settings);
        appearance.className = "reader-display";
        appearance.setAttribute("aria-label",t("Reading settings","Aspetto"));
        more.before(saved,appearance);
        const next = bar.querySelector("a.reader-next");
        if (next) item.append(el("a",{class:"next-article",href:next.href,"data-reader-link":true},
            el("small",{},t("Next article","Articolo successivo")+" →"),el("strong",{},next.title)));
        S.refreshArticle = content => {
            if (content && local) S.cache({...current,content,revision:null}).catch(S.warn);
            setupCode();
            bindParagraphs();
        };
        S.refreshArticle();
        document.addEventListener("click",e => {
            S.article.querySelector(".paragraph-pin.revealed")?.classList.remove("revealed");
            if (!S.article.contains(e.target) || e.target.closest("button,a,pre,code,img,video,audio,input,select,textarea") || !getSelection()?.isCollapsed) return;
            e.target.closest("p")?.querySelector(".paragraph-pin")?.classList.add("revealed");
        });
        trackProgress(item);
    }
    function resume(container) {
        const active = [...progress].filter(([id,p]) => p.percent>0 && p.percent<100 && entries.get(id)?.status==="unread")
            .sort((a,b) => b[1].updated.localeCompare(a[1].updated));
        container.replaceChildren();
        if (!active.length) return;
        const link = ([id,p]) => {
            const entry = entries.get(id);
            const minutes = Math.ceil(entry.minutes*(100-p.percent)/100);
            const label = p.percent+"%" + (minutes ? " · "+minutes+t(" min left"," min rimasti") : "");
            return el("a",{class:"resume",href:entryURL(id)+"#resume","data-reader-link":true},
                el("strong",{dir:"auto"},entry.title),el("small",{},el("progress",{max:100,value:p.percent}),label));
        };
        const all = button(t("All","Tutti")+" ("+active.length+")",() => S.show(resumeTitle(),...active.map(link)));
        container.append(row(el("h2",{},resumeTitle()),active.length>1 ? all : null),link(active[0]));
    }

    function shellList() {
        const params = new URLSearchParams(location.search);
        const view = params.get("view") || location.pathname.match(/\/(starred|search)$/)?.[1] || "unread";
        const main = document.querySelector("main");
        const nav = document.querySelector(".primary-nav");
        nav.hidden = false;
        const labels = {unread:"Home",starred:t("Saved","Salvati"),bookmarks:title(),search:t("Search","Cerca")};
        nav.replaceChildren(...Object.entries(labels).map(([id,label]) => el("a",{
            "aria-current":id===view ? "page" : null,
            href:id==="bookmarks" ? libraryURL : S.base+"/"+id},
            icon({unread:"entries",starred:"star",bookmarks:"bookmark",search:"search"}[id]),el("span",{},label))));
        document.title = labels[view]+" · Miniflux";
        const heading = el("h1",{},labels[view]);
        if (view === "bookmarks") {
            main.replaceChildren(heading,...markList(false));
            return;
        }
        const list = el("div",{class:"items"});
        const search = searchField(labels.search,params.get("q") ?? "");
        function filter() {
            const rows = [...entries.values()].sort((a,b) => Date.parse(b.published)-Date.parse(a.published));
            list.replaceChildren();
            for (const e of rows) {
                if (!S.cached.has(e.id)) continue;
                if (view==="starred" ? !e.starred : view==="search" ?
                    ![e.title,e.feed].join(" ").toLowerCase().includes(search.value.toLowerCase()) :
                    e.hidden || e.status!=="unread") continue;
                const star = button("",() => setState(item,{starred:!describe(item).starred}));
                star.className = "item-meta-icons-star";
                star.dataset.toggleStarred = "true";
                const info = el("small",{class:"item-meta-info-title"},[e.feed,e.minutes ? e.minutes+" min" : null].filter(Boolean).join(" · "));
                const item = el("article",{class:"entry-item item","data-id":e.id},
                    el("div",{class:"item-meta"},info,star),
                    el("header",{class:"item-header"},el("h2",{class:"item-title"},el("a",{href:entryURL(e.id)},e.title))));
                reflect(item,e);
                list.append(item);
            }
            if (!list.children.length) list.append(el("p",{},t("No articles on this device","Nessun articolo sul dispositivo")));
        }
        search.oninput = filter;
        filter();
        const top = el("section",{class:"resume-block"});
        if (view === "unread") resume(top);
        main.replaceChildren(heading,top,...(view==="search" ? [bottomSearch(search)] : []),list);
    }

    function shellArticle(entry) {
        const article = el("article",{class:"entry-content",dir:"auto"});
        S.render(article,entry.content);
        const star = button("",() => setState(item,{starred:!describe(item).starred}));
        star.dataset.toggleStarred = "true";
        const status = button("",() => setState(item,{status:describe(item).status==="read" ? "unread" : "read"}));
        status.dataset.toggleStatus = "true";
        const back = el("a",{href:S.base+"/unread","data-reader-back":true,"aria-label":t("Back","Indietro")},icon("back"));
        const more = el("details",{class:"actions-menu above"},
            el("summary",{"aria-label":t("More","Altro")}),
            el("ul",{},el("li",{},status),
                el("li",{},el("a",{href:entry.url,rel:"noreferrer"},t("Original","Originale"))),
                el("li",{},el("a",{href:entryURL(entry.id)},t("All article actions","Tutte le azioni")))));
        const bar = el("nav",{class:"reader-bar bottom-bar"},back,star,more);
        const item = el("section",{class:"entry","data-id":entry.id},
            el("header",{class:"entry-header"},el("h1",{dir:"auto"},el("a",{href:entry.url},entry.title)),
                el("div",{class:"entry-meta"},el("span",{class:"entry-website"},entry.feed),
                    entry.minutes ? " · "+entry.minutes+" min" : null)),article,bar);
        document.querySelector("main").replaceChildren(item);
        document.title = entry.title+" · Miniflux";
        reflect(item,entry);
        const origin = readReadingOrigin();
        const order = origin?.order || [];
        const index = order.findIndex(e => e.id===entry.id);
        for (const [direction,neighbor] of [["next",order[index+1]],["previous",order[index-1]]]) {
            if (index<0 || !neighbor || new URL(neighbor.href).origin!==location.origin) continue;
            bar.append(el("a",{class:"reader-"+direction,"data-page":direction,href:neighbor.href,title:neighbor.title,hidden:true}));
        }
        initializeReadingNavigation();
        return item;
    }

    async function refresh() {
        let docs;
        if (local) docs = await S.documents();
        else {
            const remote = await S.api("docs");
            docs = Object.entries(remote).flatMap(([kind,rows]) => Object.entries(rows).map(([key,value]) => ({kind,key,value})));
        }
        entries = new Map(docs.filter(d => d.kind==="index").map(d => [d.value.id,d.value]));
        marks = docs.filter(d => d.kind==="bookmark").sort((a,b) => b.value.updated.localeCompare(a.value.updated));
        progress = new Map(docs.filter(d => d.kind==="progress").map(d => [Number(d.key),d.value]));
        if (!ready) return;
        if (current) {
            paint();
            const known = entries.get(current.id);
            if (known) reflect(document.querySelector(".entry"),known);
        } else if (S.shell) {
            if (!document.activeElement?.matches("input")) shellList();
        } else {
            const top = document.querySelector(".resume-block");
            if (top) resume(top);
        }
    }

    async function start() {
        local = await S.ready;
        if (!local && S.shell) return;
        const params = new URLSearchParams(location.search);
        const id = Number(params.get("entry") || location.pathname.match(/\/entry\/(\d+)$/)?.[1]);
        S.currentID = id;
        const [cached] = await Promise.all([S.shell && id ? S.getEntry(id) : null,refresh()]);
        if (S.shell && id && !cached) {
            if (navigator.onLine && params.has("local")) {
                const url = new URL(location.href);
                url.searchParams.delete("local");
                location.replace(url.href);
            } else S.toast(t("Article not downloaded","Articolo non scaricato"));
            return;
        }
        const item = cached ? shellArticle({...cached,...entries.get(id)}) : document.querySelector("section.entry");
        if (item) {
            current = {...entries.get(id),...describe(item)};
            current.media ||= !!item.querySelector("audio,video");
            if (!cached && local) {
                const raw = item.querySelector(".entry-content").cloneNode(true);
                raw.querySelectorAll(".media-controls,audio,video").forEach(n => n.remove());
                S.cache({...current,content:raw.innerHTML,revision:null}).catch(S.warn);
            }
            applyLayout();
            reader(item);
        } else if (S.shell) {
            shellList();
            initializeReadingNavigation();
        } else {
            const top = document.querySelector(".resume-block");
            if (top) resume(top);
            for (const row of document.querySelectorAll(".entry-item")) {
                row.querySelector(".item-header").addEventListener("click",event => {
                    if (!event.target.closest("a") && getSelection()?.isCollapsed) row.querySelector(".item-title a").click();
                });
            }
        }
        ready = true;
        window.addEventListener("readerchange",() => refresh().catch(S.warn));
        if (local) await refresh();
    }
    start().catch(S.warn);
})();
