// SPDX-License-Identifier: Apache-2.0
(() => {
  "use strict";
  const S = window.Studio;
  const {t, el} = S;
  const titles = {
    duplicates: t("Duplicate Radar", "Radar duplicati"),
    diff: t("Article Diff", "Confronto versioni"),
    rabbit: t("Rabbit Holes", "Percorsi di lettura"),
    series: t("Series Mode", "Serie"),
    past: t("Time Machine", "Macchina del tempo"),
    editions: t("Editions", "Edizioni"),
  };
  const date = value => new Date(value).toLocaleString(t("en", "it"), {
    dateStyle: "medium", timeStyle: "short", timeZone: S.timezone,
  });
  const row = (...children) => el("div", {class: "sa-row"}, ...children);
  const muted = text => el("p", {class: "sa-muted"}, text);
  const heading = text => el("h3", {}, text);
  const back = fn => action(t("Back", "Indietro"), fn);
  const open = id => action(t("Open", "Apri"), () => S.read(id));
  const status = entry => (entry.starred ? "★ · " : "") +
    (entry.status === "read" ? t("Read", "Letto") : t("Unread", "Da leggere"));
  const label = (name, control) => el("label", {}, name, control);
  const check = (name, input) => el("label", {class: "sa-check"}, input, name);
  const byID = id => S.entries.find(entry => entry.id === id);
  const info = entry => el("div", {class: "sa-info"}, el("strong", {}, entry.title),
    muted([entry.feed, entry.created && date(entry.created), entry.status && status(entry)].filter(Boolean).join(" · ")));

  function action(text, run) {
    const button = S.button(text, async () => {
      button.disabled = true;
      try {
        await run();
      } catch (error) {
        S.toast(error.message);
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }

  function show(page, ...nodes) {
    const body = el("div", {class: "sa-body"}, ...nodes);
    S.show(titles[page], body);
    return body;
  }

  function select(options, current) {
    const control = el("select", {}, options.map(([value, name]) =>
      el("option", {value}, name)));
    control.value = String(current);
    return control;
  }

  function list(entries, render, empty, search = false) {
    const results = el("div", {});
    const query = el("input", {type: "search", placeholder: t("Search articles", "Cerca articoli")});
    function update() {
      const term = query.value.toLowerCase().trim();
      const matches = term ? entries.filter(entry =>
        [entry.title, entry.feed].join(" ").toLowerCase().includes(term)) : entries;
      let offset = 0;
      const more = action(t("Show more", "Mostra altri"), append);
      function append() {
        more.remove();
        results.append(...matches.slice(offset, offset + 30).map((entry, index) => render(entry, offset + index)));
        offset += 30;
        if (offset < matches.length) results.append(more);
      }
      results.replaceChildren();
      if (matches.length) append();
      else results.append(muted(term ? t("No matches", "Nessun risultato") : empty));
    }
    query.addEventListener("input", update);
    update();
    return el("div", {}, search && entries.length ? query : null, results);
  }

  function reader(entry) {
    const content = el("div", {class: "entry-content"});
    S.render(content, entry.content);
    return content;
  }

  function normalize(value) {
    return (value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  function duplicateGroups(entries, ignored) {
    const index = new Map();
    const parents = new Map();
    function root(id) {
      while (parents.has(id)) id = parents.get(id);
      return id;
    }
    for (const entry of entries) {
      if (ignored[entry.id]?.ignore) continue;
      const title = normalize(entry.title);
      const keys = [];
      if (entry.canonical) keys.push("url:" + entry.canonical);
      if (entry.digest) keys.push("body:" + entry.digest);
      if (title.length >= 16) keys.push("title:" + title);
      for (const key of keys) {
        if (index.has(key)) {
          const previous = root(index.get(key));
          const current = root(entry.id);
          if (current !== previous) parents.set(current, previous);
        } else index.set(key, entry.id);
      }
    }
    const groups = new Map();
    for (const entry of entries) {
      const id = root(entry.id);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(entry);
    }
    return [...groups.values()].filter(group => group.length > 1);
  }

  async function duplicates() {
    const ignored = await S.all("duplicate");
    const entries = await S.query({source:"duplicates"});
    let offset = entries.length;
    const missing = Object.keys(ignored).map(Number).filter(id => !byID(id));
    if (missing.length) entries.push(...await S.query({source:"ids", ids:missing.slice(0,500)}));
    S.entries = entries;
    const results = el("div");
    const ignoredList = el("details");
    const more = action(t("Load older candidates", "Carica candidati precedenti"), async () => {
      const next = await S.query({source:"duplicates", offset});
      offset += next.length;
      more.hidden = next.length < 500;
      const loaded = new Set(entries.map(entry => entry.id));
      entries.push(...next.filter(entry => !loaded.has(entry.id)));
      S.entries = entries;
      draw();
    });
    show("duplicates", muted(t(
      "Articles grouped by URL, text fingerprint or matching title.",
      "Articoli raggruppati per URL, impronta del testo o titolo coincidente."
    )), results, ignoredList, more);
    more.hidden = offset < 500;

    function draw() {
      const groups = duplicateGroups(entries, ignored);
      const excluded = entries.filter(entry => ignored[entry.id]?.ignore);
      results.replaceChildren(list(groups, group => {
        const summary = el("summary", {}, group[0].title, muted(
          group.length + " · " + [...new Set(group.map(entry => entry.feed))].join(" · ")));
        return el("details", {open: group.some(entry => entry.id === S.id)}, summary,
          group.map(entry => row(info(entry), open(entry.id), action(t("Ignore", "Ignora"), async () => {
            await S.put("duplicate", entry.id, {ignore: true});
            ignored[entry.id] = {ignore: true};
            draw();
          }))));
      }, t("No duplicate groups", "Nessun gruppo di duplicati")));
      ignoredList.hidden = !excluded.length;
      ignoredList.replaceChildren(el("summary", {}, t("Ignored", "Ignorati") + " · " + excluded.length),
        list(excluded, entry => row(info(entry), action(t("Restore", "Ripristina"), async () => {
          await S.remove("duplicate", entry.id);
          delete ignored[entry.id];
          draw();
        })), ""));
    }
    draw();
  }

function articleDiff(before, after) {
  const tokenize = text => text.match(/[\p{L}\p{N}\p{M}]+|\s+|[^\s]/gu) || [];
  const left = tokenize(before);
  const right = tokenize(after);
  const changes = [];
  function append(type, text) {
    if (!text) return;
    const previous = changes.at(-1);
    if (previous?.type === type) previous.text += text;
    else changes.push({type, text});
  }

  let start = 0;
  while (start < left.length && left[start] === right[start]) start++;
  let endLeft = left.length;
  let endRight = right.length;
  while (endLeft > start && endRight > start && left[endLeft - 1] === right[endRight - 1]) {
    endLeft--;
    endRight--;
  }
  append("same", left.slice(0, start).join(""));
  const rows = endLeft - start + 1;
  const cols = endRight - start + 1;
  if (rows === 1 || cols === 1 || rows * cols > 2000000) {
    append("del", left.slice(start, endLeft).join(""));
    append("ins", right.slice(start, endRight).join(""));
  } else {
    const lengths = new Uint32Array(rows * cols);
    for (let i = rows - 2; i >= 0; i--) {
      for (let j = cols - 2; j >= 0; j--) {
        const pos = i * cols + j;
        lengths[pos] = left[start + i] === right[start + j]
          ? lengths[pos + cols + 1] + 1
          : Math.max(lengths[pos + cols], lengths[pos + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < rows - 1 || j < cols - 1) {
      const pos = i * cols + j;
      if (i < rows - 1 && j < cols - 1 && left[start + i] === right[start + j]) {
        append("same", left[start + i++]);
        j++;
      } else if (j === cols - 1 || (i < rows - 1 && lengths[pos + cols] >= lengths[pos + 1])) {
        append("del", left[start + i++]);
      } else {
        append("ins", right[start + j++]);
      }
    }
  }
  append("same", left.slice(endLeft).join(""));
  return changes;
}

  function textOf(html) {
    const template = el("template");
    S.render(template, html);
    const node = template.content;
    node.querySelectorAll("p,br,li,h1,h2,h3,h4,h5,h6,blockquote,pre,div").forEach(block => block.append("\n"));
    return node.textContent.trim();
  }

  async function compare(id, previous) {
    const history = await S.api("history?id=" + id);
    const versions = (history || []).filter((version, index) => {
      const older = history[index + 1];
      return !older || version.title !== older.title || version.content !== older.content;
    });
    const results = el("div");
    const navigation = row(back(previous), open(id));
    show("diff", navigation, results);
    if (versions.length < 2) {
      results.append(muted(t(
        "No earlier version is available. History starts when Studio was activated.",
        "Nessuna versione precedente disponibile. La cronologia inizia con l’attivazione di Studio."
      )));
      return;
    }
    const options = versions.map((version, index) => [index, date(version.at)]);
    const before = select(options, 1);
    const after = select(options, 0);
    navigation.append(label(t("Before", "Prima"), before), label(t("After", "Dopo"), after));
    function diffBlock(a, b) {
      return el("div", {class: "sa-diff"}, articleDiff(a, b).map(change =>
        el(change.type === "same" ? "span" : change.type, {}, change.text)));
    }
    function draw() {
      const a = versions[before.value];
      const b = versions[after.value];
      const oldText = textOf(a.content || "");
      const newText = textOf(b.content || "");
      results.replaceChildren(
        row(el("del", {}, t("Removed", "Rimosso")), el("ins", {}, t("Added", "Aggiunto"))),
        heading(t("Title", "Titolo")), diffBlock(a.title || "", b.title || ""),
        heading(t("Article", "Articolo")), diffBlock(oldText, newText));
    }
    before.addEventListener("change", draw);
    after.addEventListener("change", draw);
    draw();
  }

  function searchArticles(render) {
    const prompt = t("Search articles", "Cerca articoli");
    const input = el("input", {type:"search", placeholder:prompt, "aria-label":prompt});
    const results = el("div");
    let timer;
    function refresh() {
      const current = el("div");
      results.replaceChildren(current);
      let offset = 0;
      const more = action(t("Show more", "Mostra altri"), append);
      async function append() {
        const entries = await S.query({source:"all", search:input.value.trim(), offset, limit:31});
        more.remove();
        if (!offset && !entries.length) current.append(muted(t("No matches", "Nessun risultato")));
        current.append(...entries.slice(0,30).map(render));
        offset += 30;
        if (entries.length > 30) current.append(more);
      }
      append().catch(S.warn);
    }
    input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 200);
    });
    refresh();
    return el("div", {}, input, results);
  }

  function picker(page, selectEntry) {
    show(page, searchArticles(entry => row(info(entry),
      action(t("Select", "Scegli"), () => selectEntry(entry)))));
  }

  function rabbitLinks(center, entries) {
    const tags = new Set((center.tags || []).map(normalize));
    const author = normalize(center.author);
    const outgoing = new Set(center.links || []);
    return entries.flatMap(entry => {
      if (entry.id === center.id) return [];
      const reasons = [];
      if (outgoing.has(entry.canonical) || outgoing.has(entry.url)) reasons.push("out");
      if (entry.links?.includes(center.canonical) || entry.links?.includes(center.url)) reasons.push("in");
      if (author && author === normalize(entry.author)) reasons.push("author");
      if (entry.tags?.some(tag => tags.has(normalize(tag)))) reasons.push("tag");
      return reasons.length ? [{entry, reasons}] : [];
    }).sort((a, b) => b.reasons.length - a.reasons.length);
  }

  function graph(center, connections, visit) {
    const shape = (tag, attrs) => {
      const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
      return node;
    };
    const svg = shape("svg", {viewBox: "0 0 360 260", class: "sa-map", role: "group",
      "aria-label": t("Related articles", "Articoli correlati")});
    function point(entry, x, y, title, main) {
      const node = shape("g", {role: "button", tabindex: 0, "aria-label": entry.title});
      const hint = shape("title", {});
      hint.textContent = entry.title;
      const number = shape("text", {x, y, "text-anchor": "middle", dy: ".35em"});
      number.textContent = title;
      node.append(hint, shape("circle", {cx: x, cy: y, r: main ? 28 : 18}), number);
      node.addEventListener("click", () => main ? S.read(entry.id) : visit(entry));
      node.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          node.dispatchEvent(new Event("click"));
        }
      });
      return node;
    }
    const points = [point(center, 180, 130, "●", true)];
    const shown = connections.slice(0, 10);
    shown.forEach(({entry, reasons}, index) => {
      const angle = 2 * Math.PI * index / shown.length;
      const x = 180 + 142 * Math.sin(angle);
      const y = 130 - 103 * Math.cos(angle);
      svg.append(shape("line", {x1: 180, y1: 130, x2: x, y2: y,
        class: reasons.includes("out") || reasons.includes("in") ? "sa-link" : "sa-related"}));
      points.push(point(entry, x, y, index + 1, false));
    });
    svg.append(...points);
    return svg;
  }

  async function rabbit(center, trail = []) {
    if (!center.links) {
      [center] = await S.query({source:"nodes", ids:[center.id]});
      if (!center) return S.toast(t("Article unavailable","Articolo non disponibile"));
    }
    const visit = entry => rabbit(entry, [...trail, center]);
    const [nodes, ids] = await Promise.all([
      S.query({source:"related", ids:[center.id], limit:100}),
      S.api("related?id=" + center.id),
    ]);
    const links = rabbitLinks(center, nodes);
    const related = ids.length ? await S.query({source:"nodes", ids}) : [];
    for (const entry of related) {
      const id = entry.id;
      const link = links.find(x => x.entry.id === id);
      if (link) link.reasons.push("related");
      else links.push({entry, reasons: ["related"]});
    }
    const descriptions = {
      related: t("Related text", "Testo correlato"),
      out: t("Links to", "Collega a"),
      in: t("Backlink", "Link in entrata"),
      tag: t("Shared tags", "Tag comuni"),
      author: t("Same author", "Stesso autore"),
    };
    const filter = select([["", t("All connections", "Tutti i collegamenti")], ...Object.entries(descriptions)], "");
    const results = el("div");
    const choose = () => picker("rabbit", rabbit);
    show("rabbit", row(back(() => trail.length ? rabbit(trail.at(-1), trail.slice(0, -1)) : choose()),
      action(t("Change article", "Cambia articolo"), choose)), row(info(center), open(center.id)),
      links.length ? filter : null, results);
    function draw() {
      const shown = links.filter(link => !filter.value || link.reasons.includes(filter.value));
      results.replaceChildren();
      if (shown.length) results.append(graph(center, shown, visit),
        muted(t("Solid lines show links. Dashed lines show related text, authors or tags.",
          "Le linee continue indicano link. Le linee tratteggiate indicano testi, autori o tag affini.")));
      results.append(list(shown, ({entry, reasons}, index) => {
        const tags = entry.tags?.filter(tag => center.tags?.some(other => normalize(tag) === normalize(other)));
        const details = reasons.map(reason => {
          if (reason === "tag") return tags.join(", ");
          if (reason === "author") return entry.author;
          return descriptions[reason];
        });
        return row(el("div", {class: "sa-info"}, el("strong", {}, (index + 1) + ". " + entry.title),
          muted([entry.feed, ...details].join(" · "))),
          action(t("Explore", "Esplora"), () => visit(entry)), open(entry.id));
      }, t("No related articles", "Nessun articolo correlato")));
    }
    filter.addEventListener("change", draw);
    draw();
  }

  function installment(title) {
    title = title.replace(/((?:part(?:e)?|chapter|capitolo)\s+(?:\d+|[ivxlcdm]+))\s*[:–—].+$/i, "$1");
    const match = title.match(/^(.*?)\s*(?:(?:part(?:e)?|ep(?:isod[ei])?|chapter|cap(?:itolo)?|puntata)\.?\s*|#\s*|[\[(]\s*)(\d+|[ivxlcdm]+)(?:\s+of\s+\d+|\s+di\s+\d+|\/\d+)?[\])]?\s*$/i);
    if (!match) return null;
    const name = match[1].replace(/[\s:–—-]+$/, "");
    const number = match[2].toUpperCase();
    if (!name) return null;
    if (/^\d+$/.test(number)) return {name, number: Number(number)};
    if (!/^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/.test(number)) return null;
    const values = {M: 1000, D: 500, C: 100, L: 50, X: 10, V: 5, I: 1};
    return {name, number: [...number].reduce((sum, char, index) =>
      sum + (values[char] < values[number[index + 1]] ? -values[char] : values[char]), 0)};
  }

  function autoSeries(entries) {
    const groups = new Map();
    for (const entry of entries) {
      const part = installment(entry.title);
      if (!part) continue;
      const source = entry.feed_id + ":" + normalize(part.name);
      if (!groups.has(source)) groups.set(source, {source, title: part.name, feed: entry.feed, parts: []});
      groups.get(source).parts.push({id: entry.id, number: part.number});
    }
    for (const group of groups.values()) {
      group.parts.sort((a, b) => a.number - b.number);
      group.ids = group.parts.map(part => part.id);
    }
    return groups;
  }

  function newParts(series, automatic) {
    return (automatic.get(series.source)?.ids || []).filter(id => !series.seen.includes(id) && !series.ids?.includes(id));
  }

  function exportButton(title, ids, key = "") {
    return action(t("Export EPUB", "Esporta EPUB"), () => S.epub(title, ids, key));
  }

  function seriesEditor(key, series, automatic, refresh) {
    const title = el("input", {value: series.title, placeholder: t("Series name", "Titolo della serie")});
    const ids = [...series.ids];
    const available = new Map(S.entries.map(entry => [entry.id, entry]));
    const current = automatic.get(series.source);
    const follow = el("input", {type: "checkbox", checked: !!series.follow});
    const chapters = el("div");
    const add = el("details");
    const save = action(t("Save series", "Salva serie"), async () => {
      if (!title.value.trim() || !ids.length) {
        S.toast(t("Enter a name and select an article.", "Inserisci un titolo e scegli un articolo."));
        return;
      }
      await S.put("series", key || S.uuid(), {
        title: title.value.trim(), ids, source: series.source || "",
        seen: current?.ids || series.seen || [], follow: follow.checked,
      });
      await refresh();
    });
    const actions = row(back(refresh), save);
    if (key) actions.append(action(t("Delete series", "Elimina serie"), async () => {
      if (confirm(t("Delete this series?", "Eliminare questa serie?"))) {
        await S.remove("series", key);
        await refresh();
      }
    }));
    show("series", actions, title,
      series.source ? check(t("Notify me of new installments", "Avvisami delle nuove puntate"), follow) : null,
      chapters, add);
    function draw() {
      chapters.replaceChildren(...ids.map((id, index) => {
        const entry = available.get(id);
        const up = action("↑", () => move(index, index - 1));
        const down = action("↓", () => move(index, index + 1));
        up.setAttribute("aria-label", t("Move up", "Sposta su"));
        down.setAttribute("aria-label", t("Move down", "Sposta giù"));
        up.disabled = index === 0;
        down.disabled = index === ids.length - 1;
        return row(el("span", {}, index + 1), entry ? info(entry) :
          muted(t("Article unavailable", "Articolo non disponibile")), up, down,
          action(t("Remove", "Rimuovi"), () => {
            ids.splice(index, 1);
            draw();
          }));
      }));
    }
    add.append(el("summary", {}, t("Add articles", "Aggiungi articoli")));
    add.addEventListener("toggle", () => {
      if (!add.open || add.children.length > 1) return;
      add.append(searchArticles(entry => row(info(entry), action(t("Add", "Aggiungi"), () => {
        if (ids.includes(entry.id)) return;
        available.set(entry.id, entry);
        ids.push(entry.id);
        draw();
      }))));
    });
    function move(from, to) {
      ids.splice(to, 0, ids.splice(from, 1)[0]);
      draw();
    }
    draw();
  }

  async function seriesPage(previous = []) {
    const saved = await S.all("series");
    const next = await S.query({source:"series", offset:previous.length});
    const detected = [...previous, ...next];
    const lookup = new Map(detected.map(entry => [entry.id,entry]));
    const needed = [...new Set(Object.values(saved).flatMap(series => series.ids))].filter(id => !lookup.has(id));
    for (let i=0; i<needed.length; i+=500) {
      for (const entry of await S.query({source:"ids", ids:needed.slice(i,i+500)})) lookup.set(entry.id,entry);
    }
    S.entries = [...lookup.values()];
    const auto = autoSeries(detected);
    const followed = new Set(Object.values(saved).map(series => series.source));
    const refresh = () => S.open("series");
    const automatic = [...auto.values()].filter(group => group.ids.length > 1 && !followed.has(group.source));
    const body = show("series", action(t("New series", "Nuova serie"), () =>
      seriesEditor("", {title: "", ids: []}, auto, refresh)));
    function card(key, series) {
      const pending = key && series.follow ? newParts(series, auto) : [];
      const ids = [...series.ids, ...pending];
      const available = ids.filter(byID);
      const edit = () => seriesEditor(key, {...series, ids}, auto, refresh);
      const details = el("details", {}, el("summary", {}, series.title, muted(
        [series.feed, ids.length, pending.length && t("New", "Nuove") + " · " + pending.length].filter(Boolean).join(" · "))));
      details.append(row(action(key ? t("Edit", "Modifica") : t("Save or edit", "Salva o modifica"), edit),
        available.length ? exportButton(series.title, available) : null));
      if (pending.length) details.append(action(t("Add new installments", "Aggiungi nuove puntate"), async () => {
        await S.put("series", key, {...series, ids, seen: auto.get(series.source).ids});
        await refresh();
      }));
      details.append(...ids.map((id, index) => {
        const entry = byID(id);
        return row(el("span", {}, index + 1), entry ? info(entry) :
          muted(t("Article unavailable", "Articolo non disponibile")),
          pending.includes(id) ? el("strong", {}, t("New", "Nuovo")) : null, entry ? open(id) : null);
      }));
      return details;
    }
    if (Object.keys(saved).length) body.append(heading(t("Saved", "Salvate")),
      ...Object.entries(saved).map(([key, series]) => card(key, series)));
    body.append(heading(t("Detected series", "Serie rilevate")),
      list(automatic, series => card("", series), t("No series detected", "Nessuna serie rilevata"), true));
    if (next.length === 500) body.append(action(t("Load older installments", "Carica puntate precedenti"), () => seriesPage(detected)));
  }

  function localInput(value) {
    const parts = new Intl.DateTimeFormat("en", {
      timeZone: S.timezone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(value);
    const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return fields.year + "-" + fields.month + "-" + fields.day + "T" + fields.hour + ":" + fields.minute;
  }

  function utcInstant(value) {
    const wall = Date.parse(value + "Z");
    let instant = wall;
    for (let i = 0; i < 3; i++) {
      const delta = wall - Date.parse(localInput(instant) + "Z");
      if (!delta) return new Date(instant).toISOString();
      instant += delta;
    }
    throw new Error(t("Invalid local time", "Ora locale non valida"));
  }

  function timeMachine() {
    const input = el("input", {type: "datetime-local", required: true,
      value: localInput(Date.now() - 86400000), max: localInput(Date.now()),
      min: localInput(Date.now() - 60 * 86400000)});
    const results = el("div");
    const body = show("past", muted(t(
      "Read-only view of recorded articles from the last 60 days. Missing dates and deleted articles may leave gaps. Up to 1,000 articles.",
      "Vista in sola lettura degli articoli registrati negli ultimi 60 giorni. Date mancanti e articoli eliminati possono creare lacune. Fino a 1.000 articoli."
    )), row(label(t("Date and time", "Data e ora") + " · " + S.timezone, input),
      action(t("View archive", "Vedi archivio"), async () => {
        if (!input.reportValidity()) return;
        const at = utcInstant(input.value);
        const entries = await S.api("past?at=" + encodeURIComponent(at));
        results.replaceChildren(heading(date(at)), list(entries, entry => row(info(entry),
          action(t("Read version", "Leggi versione"), async () => {
            const versions = await S.api("history?id=" + entry.id);
            const version = versions.find(item => Date.parse(item.at) <= Date.parse(at));
            show("past", back(() => S.show(titles.past, body)), heading(entry.title),
              muted([entry.feed, date(at), status(entry)].join(" · ")),
              version ? reader(version) : muted(t("Version unavailable", "Versione non disponibile")));
          })), t("No recorded articles for this date", "Nessun articolo registrato per questa data"), true));
      })), results);
  }

  function offlineEdition(key, edition) {
    return S.offlineEdition && action(t("Save offline", "Salva offline"), () => S.offlineEdition(key, edition));
  }

  async function editionReader(key, edition) {
    const entries = await S.api("edition?key=" + encodeURIComponent(key));
    const contents = el("div", {class: "sa-edition"});
    const navigation = row(back(() => S.open("editions")), exportButton(edition.title, edition.ids, key),
      offlineEdition(key, edition));
    show("editions", navigation, el("h3", {class: "sa-edition-title"}, edition.title),
      muted(date(edition.created)), contents);
    function draw(index) {
      const entry = entries[index];
      contents.replaceChildren(row(
        action(t("Contents", "Indice"), toc),
        index ? action(t("Previous", "Precedente"), () => draw(index - 1)) : null,
        index + 1 < entries.length ? action(t("Next", "Successivo"), () => draw(index + 1)) : null),
        el("h4", {}, entry.title), muted(entry.feed), reader(entry));
      navigation.scrollIntoView({block: "start"});
    }
    function toc() {
      contents.replaceChildren(list(entries, (entry, index) =>
        row(info(entry), action(t("Read", "Leggi"), () => draw(index))),
        t("No articles available", "Nessun articolo disponibile")));
    }
    toc();
  }

  async function editions() {
    const [saved, schedule, folders, kept] = await Promise.all([
      S.all("edition"), S.get("schedule", "edition"), S.all("folder"), S.all("keep_edition"),
    ]);
    const config = schedule || {frequency: "off", time: "07:00", mode: "balanced", limit: 20};
    const frequency = select([["off", t("Off", "Disattivata")], ["daily", t("Daily", "Giornaliera")],
      ["weekly", t("Every Monday", "Ogni lunedì")]], config.frequency);
    const time = el("input", {type: "time", required: true, value: config.time});
    const categories = new Map(S.feeds.map(entry => [entry.category_id, entry.category]));
    const category = select([[0, t("All categories", "Tutte le categorie")], ...categories], config.category_id || 0);
    const folder = select([["", t("All folders", "Tutte le cartelle")],
      ...Object.entries(folders).map(([id, value]) => [id, value.name])], config.folder || "");
    const mode = select([
      ["balanced", t("Balanced", "Bilanciato")], ["chronological", t("Newest first", "Più recenti")],
      ["short", t("Shortest first", "Più brevi")], ["rare", t("Rare feeds", "Feed meno frequenti")],
      ["random", t("Random", "Casuale")],
    ], config.mode);
    const limit = el("input", {type: "number", min: 1, max: 100, value: config.limit, required: true});
    const settings = () => ({
      frequency: frequency.value, time: time.value, category_id: Number(category.value),
      folder: folder.value, mode: mode.value, limit: Number(limit.value),
    });
    const create = action(t("Create now", "Crea ora"), async () => {
      if (!limit.reportValidity()) return;
      const candidates = await S.query({source:"unread", category:Number(category.value),
        mode:mode.value, limit:Number(limit.value), filter:folders[folder.value]});
      const ids = candidates.map(entry => entry.id);
      if (!ids.length) {
        S.toast(t("No matching unread articles", "Nessun articolo da leggere corrispondente"));
        return;
      }
      const title = t("Edition", "Edizione") + " · " + date(Date.now());
      const {key} = await S.api("publish", {title, ids});
      saved[key] = {title, ids, created: new Date().toISOString()};
      await editionReader(key, saved[key]);
    });
    const controls = el("details", {}, el("summary", {}, t("Schedule", "Programmazione") +
      " · " + frequency.selectedOptions[0].textContent),
      row(label(t("Frequency", "Frequenza"), frequency), label(S.timezone, time)),
      row(label(t("Category", "Categoria"), category), label(t("Folder", "Cartella"), folder)),
      row(label(t("Order", "Ordine"), mode), label(t("Max articles", "Max articoli"), limit)),
      row(action(t("Save schedule", "Salva programmazione"), async () => {
        if (!time.reportValidity() || !limit.reportValidity()) return;
        await S.put("schedule", "edition", settings());
        await S.open("editions");
      }), create));
    function archiveRow([key, edition]) {
      const scheduled = /^(daily|weekly)-/.test(key);
      const retention = kept[key] ? t("Kept", "Conservata") : t("Expires after 30 days", "Scade dopo 30 giorni");
      const description = [date(edition.created), edition.ids.length, scheduled && retention].filter(Boolean);
      const keep = scheduled && action(kept[key] ? t("Allow expiry", "Consenti scadenza") : t("Keep", "Conserva"),
        async () => {
          if (kept[key]) await S.remove("keep_edition", key);
          else await S.put("keep_edition", key, true);
          await S.open("editions");
        });
      const remove = action(t("Delete", "Elimina"), async () => {
        if (!confirm(t("Delete this edition?", "Eliminare questa edizione?"))) return;
        await S.remove("edition", key);
        delete kept[key];
        await S.open("editions");
      });
      return row(el("div", {class: "sa-info"}, el("strong", {}, edition.title), muted(description.join(" · "))),
        action(t("Read", "Leggi"), () => editionReader(key, edition)),
        exportButton(edition.title, edition.ids, key), offlineEdition(key, edition), keep, remove);
    }
    const archive = Object.entries(saved).sort((a, b) => Date.parse(b[1].created) - Date.parse(a[1].created));
    controls.open = !archive.length;
    show("editions", controls, heading(t("Archive", "Archivio")),
      list(archive, archiveRow, t("No editions yet", "Nessuna edizione")));
  }

  const pages = {
    duplicates,
    diff: () => {
      const choose = () => picker("diff", entry => compare(entry.id, choose));
      return S.id ? compare(S.id, choose) : choose();
    },
    rabbit: async () => {
      const [center] = S.id ? await S.query({source:"nodes", ids:[S.id]}) : [];
      return center ? rabbit(center) : picker("rabbit", rabbit);
    },
    series: seriesPage,
    past: timeMachine,
    editions,
  };
  for (const [id, run] of Object.entries(pages)) {
    S.register(id, titles[id], async () => {
      await S.load();
      await run();
    });
  }

  S.ready(async () => {
    if (S.id) {
      for (const id of ["diff", "rabbit"]) S.tools.append(action(titles[id], () => S.open(id)));
    }
    try {
      const followed = Object.values(await S.all("series")).filter(series => series.follow);
      if (!followed.length) return;
      const auto = autoSeries(await S.api("latest"));
      const count = followed.reduce((sum, series) => sum + newParts(series, auto).length, 0);
      if (count) {
        const message = t("New installments", "Nuove puntate") + " · " + count;
        S.tools.append(action(message, () => S.open("series")));
        S.toast(message);
      }
    } catch (error) {
      S.toast(error.message);
    }
  });
})();
