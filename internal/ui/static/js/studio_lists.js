// SPDX-License-Identifier: Apache-2.0
(() => {
    'use strict';
    const S = window.Studio;
    const { t, el } = S;
    const day = 86400000;
    const modes = {
        chronological: t('Newest first', 'Più recenti'),
        balanced: t('Balanced', 'Bilanciato'),
        rare: t('Least read sources', 'Fonti meno lette'),
        short: t('Shortest first', 'Più brevi'),
        random: t('Random', 'Casuale'),
    };
    const weekdays = t('Sun Mon Tue Wed Thu Fri Sat', 'Dom Lun Mar Mer Gio Ven Sab').split(' ');
    const dateFormat = options => new Intl.DateTimeFormat(t('en-GB', 'it-IT'), {timeZone: S.timezone, ...options});
    const stamp = date => dateFormat({dateStyle: 'medium', timeStyle: 'short'}).format(date);
    const minutes = value => value + ' min';

    function localClock(now) {
        const parts = dateFormat({year:'numeric', month:'2-digit', day:'2-digit',
            hour:'2-digit', minute:'2-digit', hourCycle:'h23'}).formatToParts(now);
        const get = type => parts.find(part => part.type === type).value;
        const date = [get('year'), get('month'), get('day')].join('-');
        return {date, weekday: new Date(date).getUTCDay(), time: get('hour') + ':' + get('minute')};
    }

    function withinWindow(window, clock) {
        const {days, start, end} = window;
        let {weekday, time} = clock;
        if (start >= end && time < end) weekday = (weekday + 6) % 7;
        if (!days.includes(weekday)) return false;
        return start < end ? time >= start && time < end : time >= start || time < end;
    }

    let cachedMinute, clock;
    S.visible = (entry, now = Date.now()) => {
        if (entry.hidden || Date.parse(S.snoozes[entry.id]?.until) > now) return false;
        const window = S.quiet[entry.feed_id];
        if (!window) return true;
        const minute = Math.floor(now / 60000);
        if (minute !== cachedMinute) {
            cachedMinute = minute;
            clock = localClock(now);
        }
        return withinWindow(window, clock);
    };

    function groupBy(items, key) {
        const groups = new Map();
        for (const item of items) {
            const id = key(item);
            if (!groups.has(id)) groups.set(id, []);
            groups.get(id).push(item);
        }
        return groups;
    }

    S.mix = (entries, mode) => {
        const result = entries.slice();
        if (mode === 'random') {
            for (let i = result.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [result[i], result[j]] = [result[j], result[i]];
            }
            return result;
        }
        result.sort((a,b) => Date.parse(b.published) - Date.parse(a.published) || b.id - a.id);
        if (mode === 'short') return result.sort((a,b) => a.minutes - b.minutes);
        if (mode === 'rare') {
            const counts = new Map();
            for (const entry of S.entries) {
                if (entry.status === 'read') counts.set(entry.feed_id, (counts.get(entry.feed_id) || 0) + 1);
            }
            const count = e => counts.get(e.feed_id) || 0;
            return result.sort((a,b) => count(a) - count(b));
        }
        if (mode !== 'balanced') return result;
        const groups = groupBy(result, e => e.feed_id);
        const order = [];
        for (let round = 0; groups.size; round++) {
            for (const [id, source] of groups) {
                order.push(source[round]);
                if (source.length === round + 1) groups.delete(id);
            }
        }
        return order;
    };

    S.planSession = (entries, budget) => {
        const queue = S.mix(entries, 'balanced');
        const result = [];
        while (budget > 0 && queue.length) {
            const last = result.at(-1)?.feed_id;
            let index = queue.findIndex(e => e.minutes <= budget && e.feed_id !== last);
            if (index < 0) index = queue.findIndex(e => e.minutes <= budget);
            if (index < 0) break;
            const [entry] = queue.splice(index, 1);
            result.push(entry);
            budget -= entry.minutes;
        }
        return result;
    };

    S.matches = (entry, folder, now = Date.now()) => {
        const compare = ({field, op, value}) => {
            const fields = {
                age: (now - Date.parse(entry.created)) / day,
                feed: entry.feed_id, category: entry.category_id,
            };
            const actual = fields[field] ?? entry[field];
            if (op === 'lte') return actual <= Number(value);
            if (op === 'gte') return actual >= Number(value);
            const query = value.toLowerCase();
            if (op === 'contains' || op === 'excludes') {
                return String(actual || '').toLowerCase().includes(query) === (op === 'contains');
            }
            const equal = field === 'tag' ? (entry.tags || []).some(tag => tag.toLowerCase() === query)
                : String(actual).toLowerCase() === query;
            return equal === (op === 'eq');
        };
        return folder.filters.length > 0 && (folder.op === 'or' ? folder.filters.some(compare) : folder.filters.every(compare));
    };

    const row = (...children) => el('div', {class:'sl-row'}, ...children);
    const stack = (...children) => el('div', {class:'sl-stack'}, ...children);
    const sub = (...children) => el('small', {}, ...children);
    const label = (title, control) => el('label', {}, title, control);
    const select = (options, value) => {
        const control = el('select', {}, ...Object.entries(options).map(([id, name]) => el('option', {value:id}, name)));
        control.value = value;
        return control;
    };
    const input = (value, attrs = {}) => el('input', {type:'text', value, required:true, ...attrs});
    const empty = () => el('p', {}, t('No matching articles.', 'Nessun articolo corrispondente.'));
    const cancel = t('Cancel', 'Annulla');
    const save = t('Save', 'Salva');
    const remove = t('Delete', 'Elimina');
    const edit = t('Edit', 'Modifica');
    const snooze = t('Snooze', 'Rimanda');
    const title = id => S.pages.get(id).title;
    const back = id => S.button(t('Back', 'Indietro'), () => S.open(id));
    const unread = () => S.entries.filter(e => e.status === 'unread' && S.visible(e));
    const getEntry = id => S.entries.find(e => e.id === Number(id));
    const meta = e => [e.feed, minutes(e.minutes), stamp(new Date(e.published))].join(' · ');
    const entryButton = (e, fn = () => S.read(e.id)) => S.button(e.title, fn);
    const total = entries => entries.reduce((sum,e) => sum + e.minutes, 0);

    function articleList(entries, actions) {
        const list = stack();
        let offset = 0;
        function page() {
            if (!entries.length) return list.replaceChildren(empty());
            const next = entries.slice(offset, offset + 30);
            const items = next.map(e => row(
                el('div', {class:'sl-item'}, entryButton(e), sub(meta(e))),
                ...actions(e)
            ));
            offset += next.length;
            list.append(...items);
            if (offset < entries.length) {
                const more = S.button(t('Show more', 'Mostra altri'), () => {
                    more.remove();
                    page();
                });
                list.append(more);
            }
        }
        page();
        return list;
    }

    const readList = entries => articleList(entries, e => [S.button(snooze, () => S.snooze(e.id))]);
    const categorySelect = () => select({'':t('All categories', 'Tutte le categorie'),
        ...Object.fromEntries(S.entries.map(e => [e.category_id, e.category]))}, '');
    const inCategory = (e, category) => !category.value || String(e.category_id) === category.value;

    S.register('mixer', t('Feed mixer', 'Mix di feed'), async () => {
        await S.load();
        const mode = select(modes, S.pref('mix', 'balanced'));
        const category = categorySelect();
        const results = stack();
        const shuffle = S.button(t('Shuffle', 'Mescola'), render);
        function render() {
            S.prefer('mix', mode.value);
            shuffle.hidden = mode.value !== 'random';
            const entries = S.mix(unread().filter(e => inCategory(e, category)), mode.value);
            results.replaceChildren(sub(entries.length + ' · ' + minutes(total(entries))), readList(entries));
        }
        mode.onchange = category.onchange = render;
        render();
        S.show(title('mixer'), row(label(t('Order', 'Ordine'), mode), label(t('Category', 'Categoria'), category), shuffle), results);
    });

    S.register('surprise', t('Surprise me', 'Sorprendimi'), async () => {
        await S.load();
        const category = categorySelect();
        const source = select({unread:t('Unread','Da leggere'),starred:t('Starred','Preferiti'),read:t('Archive','Archivio')}, 'unread');
        const limit = select({'':t('Any length', 'Qualsiasi durata'), 2:'≤ 2 min', 5:'≤ 5 min', 10:'≤ 10 min', 15:'≤ 15 min'}, '');
        const result = stack();
        const seen = new Set(S.pref('recentSurprises', []));
        function draw() {
            const candidates = S.entries.filter(e => S.visible(e) && inCategory(e, category) &&
                (source.value === 'starred' ? e.starred : e.status === source.value) &&
                (!limit.value || e.minutes <= Number(limit.value)));
            if (!candidates.length) return result.replaceChildren(empty());
            let choices = candidates.filter(e => !seen.has(e.id));
            if (!choices.length) {
                seen.clear();
                choices = candidates;
            }
            const chosen = choices[Math.floor(Math.random() * choices.length)];
            seen.add(chosen.id);
            S.prefer('recentSurprises', [...seen].slice(-30));
            result.replaceChildren(el('h3', {}, chosen.title), sub(meta(chosen)),
                el('p', {}, chosen.text?.slice(0, 320) || ''),
                row(S.button(t('Read', 'Leggi'), () => S.read(chosen.id)), S.button(snooze, () => S.snooze(chosen.id))));
        }
        source.onchange = category.onchange = limit.onchange = draw;
        draw();
        S.show(title('surprise'), row(label(t('Source','Fonte'),source), label(t('Category', 'Categoria'), category), label(t('Duration', 'Durata'), limit)),
            result, S.button(t('Another article', 'Un altro articolo'), draw));
    });

    function offlineButton(queue) {
        return S.offline && S.button(t('Save offline','Salva offline'), () => S.offline(queue.map(e => e.id)));
    }

    async function sessionView(session) {
        const {queue, budget, done, finished} = session;
        const index = queue.findIndex(e => !done.includes(e.id) && getEntry(e.id));
        const elapsed = total(queue.filter(e => done.includes(e.id)));
        const complete = index < 0 || finished;
        const next = index < 0 ? null : getEntry(queue[index].id);
        const summary = stack(
            el('h3', {}, complete ? t('Session summary', 'Riepilogo sessione') : t('Reading plan', 'Piano di lettura')),
            el('progress', {value:elapsed, max:budget, 'aria-label':t('Reading progress', 'Avanzamento lettura')}),
            sub(done.length + ' / ' + queue.length + ' · ' + minutes(elapsed) + ' / ' + minutes(budget))
        );
        async function update(changes) {
            const updated = {...session, ...changes};
            await S.put('session', 'active', updated);
            await sessionView(updated);
        }
        const controls = row();
        if (complete) {
            controls.append(S.button(t('New session', 'Nuova sessione'), sessionSetup));
        } else {
            if (next && S.id !== next.id) {
                controls.append(S.button(t('Resume', 'Riprendi'), () => S.read(next.id)));
            }
            controls.append(S.button(t('Finish session', 'Termina sessione'), () => update({finished:true})));
            if (S.offline) controls.append(offlineButton(queue));
        }
        const list = stack(...queue.map(({id, minutes: length}) => {
            const e = getEntry(id);
            if (!e) return sub(t('Article no longer available', 'Articolo non più disponibile'));
            const checked = done.includes(id);
            const toggle = el('input', {type:'checkbox', checked, 'aria-label':t('Finished reading', 'Lettura completata') + ' ' + e.title});
            toggle.onchange = () => update({done: checked ? done.filter(item => item !== id) : [...done, id]});
            return row(toggle, el('div', {class:'sl-item'}, entryButton(e), sub(e.feed + ' · ' + minutes(length))));
        }));
        S.show(title('session'), summary, controls, list);
    }

    async function sessionSetup() {
        const category = categorySelect();
        const length = input(15, {type:'number', min:1, max:480});
        const plan = stack();
        function render() {
            if (!length.validity.valid) return plan.replaceChildren();
            const budget = Number(length.value);
            const candidates = unread().filter(e => inCategory(e, category));
            const queue = S.planSession(candidates, budget);
            if (!queue.length) {
                if (!candidates.length) return plan.replaceChildren(empty());
                const shortest = S.mix(candidates,'short')[0];
                return plan.replaceChildren(sub(t('Shortest available article','Articolo più breve disponibile') + ' · ' + minutes(shortest.minutes)),
                    entryButton(shortest), S.button(t('Use this duration','Usa questa durata'), () => {
                        length.value = shortest.minutes;
                        render();
                    }));
            }
            const start = S.button(t('Start session', 'Inizia sessione'), async () => {
                const session = {budget, done:[], queue:queue.map(e => ({id:e.id, minutes:e.minutes}))};
                await S.put('session', 'active', session);
                S.read(queue[0].id);
            });
            plan.replaceChildren(row(sub(queue.length + ' · ' + minutes(total(queue)) + ' / ' + minutes(budget)), start, offlineButton(queue)),
                stack(...queue.map(e => el('p', {}, e.title, ' ', sub(e.feed + ' · ' + minutes(e.minutes))))));
        }
        length.oninput = category.onchange = render;
        render();
        S.show(title('session'), row(...[5, 15, 30].map(n => S.button(minutes(n), () => {
            length.value = n;
            render();
        }))), row(label(t('Minutes available', 'Minuti disponibili'), length), label(t('Category', 'Categoria'), category)), plan);
    }

    S.register('session', t('Reading session', 'Sessione di lettura'), async () => {
        await S.load();
        const session = await S.get('session', 'active');
        if (session) return sessionView(session);
        return sessionSetup();
    });

    S.ready(async () => {
        if (!S.id) return;
        const session = await S.get('session', 'active');
        if (!session || session.finished || !session.queue.some(e => e.id === S.id)) return;
        S.tools.append(S.button(t('Session', 'Sessione'), () => S.open('session')));
        const current = session.queue.findIndex(e => e.id === S.id);
        const remaining = session.queue.filter(e => e.id !== S.id && !session.done.includes(e.id));
        if (session.done.includes(S.id) && !remaining.length) return;
        const label = remaining.length ? t('Next in session','Prossimo nella sessione') : t('Finish session','Termina sessione');
        S.tools.append(S.button(label, async () => {
            const active = await S.get('session','active');
            if (active !== session || active.finished) return S.open('session');
            const done = [...new Set([...active.done, S.id])];
            const order = [...active.queue.slice(current+1), ...active.queue.slice(0,current)];
            const next = order.find(e => !done.includes(e.id));
            await S.put('session', 'active', {...active, done});
            if (next) S.read(next.id);
            else await S.open('session');
        }));
    });

    function localTarget(now, days = 1, hour = 8) {
        const date = localClock(now).date;
        const target = Date.parse(date) + days * day + hour * 3600000;
        // Correct for the offset at the destination, including overnight DST transitions.
        let result = target;
        for (let i = 0; i < 2; i++) {
            const clock = localClock(result);
            result += target - Date.parse(clock.date + 'T' + clock.time + 'Z');
        }
        return result;
    }

    S.snooze = async id => {
        await S.load();
        const e = getEntry(id);
        if (!e) return S.toast(empty().textContent);
        const clock = localClock(Date.now());
        const custom = input(clock.date + 'T' + clock.time, {type:'datetime-local'});
        async function postpone(time) {
            if (!(time > Date.now())) return S.toast(t('Choose a future time.', 'Scegli un orario futuro.'));
            await S.put('snooze', id, {until:new Date(time).toISOString()});
            S.close();
            if (location.pathname === S.base + '/unread') location.reload();
            S.toast(t('Snoozed until ', 'Rimandato fino a ') + stamp(time));
        }
        const choices = [
            [t('1 hour', '1 ora'), 3600000], [t('3 hours', '3 ore'), 10800000],
            [t('Tomorrow at 08:00', 'Domani alle 08:00'), 0], [t('1 week', '1 settimana'), 7 * day],
        ];
        S.show(snooze, el('h3', {}, e.title),
            row(...choices.map(([name, ms]) => S.button(name, () => postpone(ms ? Date.now() + ms : localTarget(Date.now())))),
                clock.time < '20:00' && S.button(t('Tonight', 'Stasera'), () => postpone(localTarget(Date.now(),0,20))),
                S.button(t('Weekend', 'Fine settimana'), () => postpone(localTarget(Date.now(),(6-clock.weekday+7)%7 || 7,9)))) ,
            row(label(t('Until', 'Fino a') + ' · ' + S.timezone, custom), S.button(save, () => {
                if (!custom.value) return S.toast(t('Invalid time.', 'Orario non valido.'));
                const target = Date.parse(custom.value + 'Z');
                const local = localClock(target);
                const offset = Date.parse(local.date + 'T' + local.time + 'Z') - target;
                const actual = localClock(target - offset);
                if (custom.value !== actual.date + 'T' + actual.time) return S.toast(t('Invalid time.', 'Orario non valido.'));
                return postpone(target - offset);
            })), back('snooze'));
    };

    S.register('snooze', t('Snoozed articles', 'Articoli rimandati'), async () => {
        await S.load();
        const deferred = S.entries.filter(e => Date.parse(S.snoozes[e.id]?.until) > Date.now())
            .sort((a,b) => Date.parse(S.snoozes[a.id].until) - Date.parse(S.snoozes[b.id].until));
        const pending = stack(...deferred.map(e => row(
            el('div', {class:'sl-item'}, entryButton(e), sub(stamp(new Date(S.snoozes[e.id].until)))),
            S.button(t('Wake now', 'Ripristina'), async () => {
                await S.remove('snooze', e.id);
                await S.open('snooze');
            })
        )));
        const search = input('', {type:'search', required:false});
        const results = stack();
        function render() {
            const query = search.value.toLowerCase();
            results.replaceChildren(readList(unread().filter(e => (e.title + ' ' + e.feed).toLowerCase().includes(query))));
        }
        search.oninput = render;
        render();
        S.show(title('snooze'), pending, label(t('Find an unread article to snooze', 'Cerca un articolo da rimandare'), search), results);
    });

    function quietEditor(feed) {
        const window = S.quiet[feed.id] || {days:[0,1,2,3,4,5,6], start:'08:00', end:'18:00'};
        const days = weekdays.map((name,i) => el('input', {type:'checkbox', checked:window.days.includes(i)}));
        const start = input(window.start, {type:'time'});
        const end = input(window.end, {type:'time'});
        S.show(title('quiet'), el('h3', {}, feed.title),
            row(...days.map((control,i) => label(weekdays[i], control))),
            row(label(t('From', 'Dalle'), start), label(t('Until', 'Alle'), end)),
            sub(t('Overnight windows start on the selected day. Equal times allow 24 hours.',
                'Le fasce notturne iniziano nel giorno scelto. Orari uguali consentono 24 ore.')),
            row(back('quiet'), S.button(save, async () => {
                const selected = days.flatMap((control,i) => control.checked ? [i] : []);
                if (!selected.length || !start.value || !end.value) return S.toast(t('Select days and times.', 'Seleziona giorni e orari.'));
                await S.put('quiet', feed.id, {days:selected, start:start.value, end:end.value});
                await S.open('quiet');
            })));
    }

    S.register('quiet', t('Quiet feeds', 'Feed silenziosi'), async () => {
        await S.load();
        const search = input('', {type:'search', required:false});
        const list = stack();
        function render() {
            const feeds = S.feeds.filter(feed => feed.title.toLowerCase().includes(search.value.toLowerCase()));
            list.replaceChildren(...feeds.map(feed => {
                const window = S.quiet[feed.id];
                const info = window ? window.days.map(d => weekdays[d]).join(' ') + ' · ' + window.start + '–' + window.end : feed.category;
                return row(el('div', {class:'sl-item'}, feed.title, sub(info)),
                    S.button(window ? edit : t('Set hours', 'Imposta orari'), () => quietEditor(feed)),
                    ...window ? [S.button(remove, async () => {
                        await S.remove('quiet', feed.id);
                        await S.open('quiet');
                    })] : []);
            }));
        }
        search.oninput = render;
        render();
        S.show(title('quiet'), sub(t('Show articles only during these hours', 'Mostra gli articoli solo in questi orari') + ' · ' + S.timezone),
            label(t('Search feeds', 'Cerca feed'), search), list);
    });

    const fields = {
        status:t('Status','Stato'), minutes:t('Minutes','Minuti'), age:t('Age in days','Età in giorni'),
        feed:'Feed', category:t('Category','Categoria'), tag:'Tag', text:t('Article text','Testo'),
        title:t('Title','Titolo'), author:t('Author','Autore'), starred:t('Starred','Preferito'),
    };
    const actions = {
        star:t('Add star','Aggiungi ai preferiti'), read:t('Mark read','Segna come letto'),
        snooze, collection:t('Add to collection','Aggiungi a raccolta'), notify:t('Notify','Notifica'),
    };

    function filterRow(filter, refresh) {
        const field = select(fields, filter.field);
        const conditions = row();
        const line = row(label(t('Field','Campo'), field), conditions, S.button(remove, () => {
            line.remove();
            refresh();
        }));
        function replace() {
            const type = field.value;
            const numeric = ['minutes', 'age'].includes(type);
            const string = ['text', 'title', 'author'].includes(type);
            const operators = numeric ? {lte:'≤', gte:'≥'} : string
                ? {contains:t('Contains','Contiene'), excludes:t('Excludes','Esclude')}
                : {eq:'=', neq:'≠'};
            const op = select(operators, filter.op in operators ? filter.op : Object.keys(operators)[0]);
            const choices = {
                status:{unread:t('Unread','Da leggere'), read:t('Read','Letto')},
                starred:{true:t('Yes','Sì'), false:t('No','No')},
                feed:Object.fromEntries(S.feeds.map(feed => [feed.id, feed.title])),
                category:Object.fromEntries(S.entries.map(e => [e.category_id, e.category])),
            };
            const initial = type === filter.field ? filter.value : '';
            const value = choices[type] ? select(choices[type], initial || Object.keys(choices[type])[0])
                : input(initial, numeric ? {type:'number', min:0, step:'any'} : {});
            conditions.replaceChildren(label(t('Condition','Condizione'), op), label(t('Value','Valore'), value));
            line.readFilter = () => ({field:type, op:op.value, value:value.value.trim()});
        }
        field.onchange = replace;
        replace();
        return line;
    }

    function editFilter(kind, key, saved) {
        const rule = kind === 'rule';
        const page = rule ? 'autopilot' : 'folders';
        const form = el('form', {class:'sl-stack'});
        const name = input(saved?.name || '');
        const op = select({and:t('All (AND)','Tutte (AND)'), or:t('Any (OR)','Almeno una (OR)')}, saved?.op || 'and');
        const lines = stack();
        const preview = stack();
        const action = select(actions, saved?.action || 'star');
        const extra = row();
        const enabled = el('input', {type:'checkbox', checked:saved?.enabled ?? true});
        const entry = () => ({
            name:name.value.trim(), op:op.value,
            filters:Array.from(lines.children, line => line.readFilter()),
            ...rule ? {enabled:enabled.checked, action:action.value, value:extra.querySelector('input')?.value.trim() || ''} : {},
        });
        function refresh() {
            const data = entry();
            const valid = data.filters.length && data.filters.every(f => f.value);
            const matches = valid ? S.entries.filter(e => (rule || S.visible(e)) && S.matches(e, data)) : [];
            preview.replaceChildren(el('h3', {}, t('Preview','Anteprima') + ' · ' + matches.length),
                ...matches.slice(0, 5).map(e => sub(e.title)));
        }
        function add(filter = {field:'status', op:'eq', value:'unread'}) {
            lines.append(filterRow(filter, refresh));
            refresh();
        }
        function actionFields() {
            const value = action.value === saved?.action ? saved.value : '';
            extra.replaceChildren();
            if (action.value === 'snooze') {
                extra.append(label(t('Hours','Ore'), input(value || 24, {type:'number', min:1, max:720})));
            } else if (['collection','notify'].includes(action.value)) {
                extra.append(label(action.value === 'notify' ? t('Message','Messaggio') : t('Collection name','Nome raccolta'), input(value)));
            }
        }
        action.onchange = actionFields;
        actionFields();
        form.append(row(label(t('Name','Nome'), name), label(t('Match','Corrispondenza'), op)), lines,
            S.button(t('Add condition','Aggiungi condizione'), () => add()));
        if (rule) form.append(row(label(t('Action','Azione'), action), extra, label(t('Enabled','Attiva'), enabled)),
            sub(t('Rules apply to new articles. Age conditions can also match existing articles.',
                'Le regole si applicano ai nuovi articoli. Le condizioni sull’età possono includere anche articoli esistenti.')));
        form.append(preview, row(back(page), el('button', {type:'submit'}, save)));
        form.oninput = form.onchange = refresh;
        form.onsubmit = async event => {
            event.preventDefault();
            const data = entry();
            if (!data.name || !data.filters.length || data.filters.some(f => !f.value) ||
                (extra.children.length && !data.value)) return S.toast(t('Complete all fields.', 'Compila tutti i campi.'));
            await S.put(kind, key || S.uuid(), data);
            await S.open(page);
        };
        if (saved) saved.filters.forEach(add);
        else add();
        S.show(title(page), form);
    }

    async function filterList(kind, page) {
        await S.load();
        const docs = await S.all(kind);
        const list = stack();
        for (const [key, data] of Object.entries(docs)) {
            const rule = kind === 'rule';
            const matches = S.entries.filter(e => (rule || S.visible(e)) && S.matches(e, data));
            const open = rule ? () => editFilter(kind, key, data)
                : () => S.show(data.name, back(page), readList(matches));
            const info = rule ? [actions[data.action], data.enabled ? t('Active','Attiva') : t('Paused','In pausa')].join(' · ')
                : String(matches.length);
            list.append(row(el('div', {class:'sl-item'}, S.button(data.name, open), sub(info)),
                ...rule ? [S.button(data.enabled ? t('Pause','Pausa') : t('Enable','Attiva'), async () => {
                    if (!data.enabled) return editFilter(kind, key, {...data, enabled:true});
                    await S.put(kind, key, {...data, enabled:false});
                    await S.open(page);
                })] : [S.button(edit, () => editFilter(kind, key, data))],
                S.button(remove, async () => {
                    if (!confirm(remove + ' ' + data.name + '?')) return;
                    await S.remove(kind, key);
                    await S.open(page);
                })));
        }
        const add = S.button(kind === 'rule' ? t('New rule','Nuova regola') : t('New folder','Nuova cartella'), () => editFilter(kind));
        S.show(title(page), row(add, ...kind === 'rule' ? [
            S.button(t('Activity log','Registro attività'), showLog), S.button(title('collections'), () => S.open('collections'))
        ] : []), list);
    }

    S.register('folders', t('Smart folders','Cartelle smart'), () => filterList('folder','folders'));
    S.register('autopilot', t('Autopilot','Pilota automatico'), () => filterList('rule','autopilot'));

    async function showLog() {
        const log = await S.api('log');
        const items = log.map(item => row(el('div', {class:'sl-item'},
            S.button(item.title, () => S.read(item.entry_id)), sub([stamp(new Date(item.created)), actions[item.action], item.message].filter(Boolean).join(' · '))),
            item.undone ? sub(t('Undone','Annullata')) : S.button(t('Undo','Annulla azione'), async () => {
                await S.api('undo', {id:item.id});
                await showLog();
            })));
        S.show(t('Activity log','Registro attività'), back('autopilot'), stack(...items));
    }

    S.register('collections', t('Collections','Raccolte'), async () => {
        await S.load();
        const docs = await S.all('collection');
        const entries = S.entries.filter(e => docs[e.id]);
        const groups = groupBy(entries, e => docs[e.id].name);
        const list = stack();
        for (const [name, group] of groups) {
            list.append(el('h3', {}, name), articleList(group, e => [
                S.button(t('Remove','Rimuovi'), async () => {
                    await S.remove('collection', e.id);
                    await S.open('collections');
                })
            ]));
        }
        S.show(title('collections'), list, ...entries.length ? [] : [empty()]);
    });

    S.feedActivity = (records, today, days) => {
        const cutoff = new Date(Date.parse(today) - (days - 1) * day).toISOString().slice(0,10);
        const period = records.filter(e => e.day >= cutoff && e.day <= today);
        return {
            seconds:period.reduce((sum,e) => sum + e.seconds, 0),
            completed:new Set(period.filter(e => e.completed).map(e => e.entry_id)).size,
        };
    };

    S.register('health', t('Feed health','Stato dei feed'), async () => {
        await S.load();
        const activity = groupBy(await S.api('stats'), e => e.feed_id);
        const today = localClock(Date.now()).date;
        const grouped = groupBy(S.entries, e => e.feed_id);
        const feeds = S.feeds.map(feed => {
            const entries = grouped.get(feed.id) || [];
            const latest = entries.reduce((max,e) => Math.max(max, Date.parse(e.created)), 0);
            const stale = !latest || Date.now() - latest > 30 * day;
            const count = entries.filter(e => e.status === 'unread').length;
            const status = feed.disabled ? t('Disabled','Disattivato') : feed.errors
                ? t('Errors','Errori') + ' · ' + feed.errors : stale ? t('Inactive','Inattivo') : t('Active','Attivo');
            const info = [status, count + ' ' + t('unread','da leggere'),
                latest ? t('Last arrival','Ultimo arrivo') + ' ' + stamp(latest) : t('No articles','Nessun articolo')];
            if (feed.checked) info.push(t('Checked','Verificato') + ' ' + stamp(new Date(feed.checked)));
            const periods = [30,90].map(days => {
                const {seconds, completed} = S.feedActivity(activity.get(feed.id) || [], today, days);
                const recent = entries.filter(e => Date.parse(e.created) >= Date.now()-days*day);
                const opened = new Set((activity.get(feed.id) || []).filter(e => Date.parse(e.day) >= Date.parse(today)-(days-1)*day).map(e => e.entry_id));
                return days + t(' days',' giorni') + ' · ' + recent.length + t(' received',' ricevuti') +
                    ' · ' + opened.size + t(' opened',' aperti') + ' · ★ ' + recent.filter(e => e.starred).length + ' · ' + duration(seconds) + ' · ' + completed + t(' finished',' completati');
            });
            return {feed, info, periods, severity:feed.errors ? 3 : feed.disabled ? 2 : stale ? 1 : 0};
        });
        const list = stack(...feeds.sort((a,b) => b.severity - a.severity).map(({feed,info,periods}) => row(
            el('div', {class:'sl-item'}, feed.title, sub(info.join(' · ')),
                ...periods.map(text => sub(text)),
                el('span', {class:'feed-errors'}, feed.error || '')),
            el('a', {href:S.base + '/feed/' + feed.id + '/edit'}, edit),
            S.button(t('Hours','Orari'), () => quietEditor(feed)))));
        S.show(title('health'), sub(t('Inactive after 30 days without new articles.', 'Inattivo dopo 30 giorni senza nuovi articoli.')), list);
    });

    const duration = seconds => Math.floor(seconds / 3600) + ' h ' + Math.floor(seconds / 60) % 60 + ' min ' + seconds % 60 + ' s';
    async function activityView(page, render) {
        const data = await S.api('stats');
        const current = localClock(Date.now()).date;
        const dates = [current, ...data.map(item => item.day)];
        const periods = new Set(dates.flatMap(date => page === 'wrapped'
            ? [date.slice(0, 7), date.slice(0, 4)]
            : [date.slice(0, 7)]));
        const options = [...periods].sort().reverse().map(key => [key, key]);
        const period = select(Object.fromEntries(options), current.slice(0, 7));
        const track = el('input', {type:'checkbox', checked:S.pref('tracking', false)});
        track.onchange = () => S.toggleTracking(track.checked);
        const result = stack();
        function update() {
            const selected = data.filter(item => item.day.startsWith(period.value));
            result.replaceChildren(...selected.length ? render(selected, period.value, data)
                : [el('p', {}, t('No recorded reading in this period.', 'Nessuna lettura registrata in questo periodo.'))]);
        }
        period.onchange = update;
        update();
        S.show(title(page), row(label(t('Period', 'Periodo'), period), label(t('Record reading time','Registra il tempo di lettura'), track)), result);
    }

    function heatmap(items, month) {
        const [year, number] = month.split('-').map(Number);
        const length = new Date(Date.UTC(year, number, 0)).getUTCDate();
        const groups = groupBy(items, item => item.category);
        const detail = el('div', {'aria-live':'polite'});
        const chart = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        chart.setAttribute('viewBox', '0 0 760 ' + (32 + 28 * groups.size));
        chart.setAttribute('class','sl-chart');
        const node = (tag, attrs, value) => {
            const element = document.createElementNS(chart.namespaceURI, tag);
            for (const [key, val] of Object.entries(attrs)) element.setAttribute(key, val);
            if (value) element.textContent = value;
            return element;
        };
        const cells = [];
        for (let d=1; d<=length; d++) {
            chart.append(node('text', {x:146 + d * 19, y:18, 'text-anchor':'middle'}, d));
        }
        let y = 30;
        for (const [category, entries] of groups) {
            const daily = groupBy(entries, entry => Number(entry.day.slice(-2)));
            chart.append(node('text', {x:0, y:y+15}, category.length > 19 ? category.slice(0,18) + '…' : category));
            for (let d=1; d<=length; d++) {
                const reading = daily.get(d) || [];
                const seconds = reading.reduce((sum,e) => sum + e.seconds, 0);
                cells.push({category, d, reading, seconds, x:138+d*19, y});
            }
            y += 28;
        }
        const peak = Math.max(1, ...cells.map(cell => cell.seconds));
        for (const {category,d,reading,seconds,x,y} of cells) {
            const description = category + ' · ' + month + '-' + String(d).padStart(2,'0') + ' · ' + duration(seconds);
            const cell = node('rect', {x,y,width:17,height:22,rx:3, fill:seconds ? 'currentColor' : 'var(--line)',
                'fill-opacity':seconds ? 0.25 + 0.75 * Math.sqrt(seconds / peak) : 1});
            cell.append(node('title', {}, description));
            if (seconds) {
                cell.setAttribute('tabindex','0');
                cell.setAttribute('role','button');
                cell.setAttribute('aria-label',description);
                cell.onclick = () => detail.replaceChildren(el('h3', {}, description),
                    ...Array.from(groupBy(reading, e => e.entry_id).values(), records =>
                        el('p', {}, records[0].title, ' · ', duration(records.reduce((sum,e) => sum + e.seconds, 0)))));
                cell.onkeydown = event => {
                    if (['Enter',' '].includes(event.key)) {
                        event.preventDefault();
                        cell.onclick();
                    }
                };
            }
            chart.append(cell);
        }
        return [sub(t('Daily reading time by category','Tempo di lettura per giorno e categoria') + ' · ' +
            t('Peak','Massimo') + ' ' + duration(peak)), el('div', {class:'sl-scroll'}, chart), detail];
    }

    S.register('heatmap', t('Reading heatmap','Mappa di lettura'), () => activityView('heatmap', heatmap));

    function wrapped(items, period, history) {
        const grouped = groupBy(items, e => e.entry_id);
        const completed = Array.from(grouped.values()).filter(rows => rows.some(e => e.completed)).map(rows => rows[0]);
        const seconds = items.reduce((sum, e) => sum + e.seconds, 0);
        const words = completed.reduce((sum,e) => sum + (e.words || 0), 0);
        const longest = completed.sort((a,b) => b.words - a.words)[0];
        const ranking = key => Array.from(groupBy(items, key))
            .filter(([name]) => name)
            .map(([name, records]) => [name, records.reduce((sum,e) => sum + e.seconds, 0)])
            .sort((a,b) => b[1] - a[1]).slice(0,3).map(([name,total]) => name + ' · ' + duration(total));
        const topics = new Map();
        const keywords = new Map();
        const ignored = new Set('the this that with from into your about have what when come della delle degli alla alle questo questa sono anche nella nelle'.split(' '));
        const previous = new Set(history.filter(e => e.day < period).map(e => e.feed_id));
        const newSources = new Set(items.filter(e => !previous.has(e.feed_id)).map(e => e.feed_id));
        const busiest = ranking(e => weekdays[new Date(e.day).getUTCDay()])[0];
        for (const rows of grouped.values()) {
            for (const tag of rows[0].tags || []) topics.set(tag, (topics.get(tag) || 0) + 1);
            const words = rows[0].title.toLowerCase().match(/\p{L}{4,}/gu) || [];
            for (const word of new Set(words)) {
                if (!ignored.has(word)) keywords.set(word, (keywords.get(word) || 0) + 1);
            }
        }
        const common = Array.from(keywords).sort((a,b) => b[1] - a[1]).slice(0,5).map(([word]) => word);
        const rows = [
            [t('Reading time','Tempo di lettura'), duration(seconds)],
            [t('Busiest weekday','Giorno più attivo'), busiest],
            [t('Sources first read this period','Fonti lette per la prima volta nel periodo'), String(newSources.size)],
            [t('Title keywords','Parole chiave nei titoli'), common.join(' · ')],
            [t('Articles finished','Articoli completati'), String(completed.length)],
            [t('Books at 80,000 words each','Libri da 80.000 parole'), (words / 80000).toFixed(2)],
            [t('Top sources','Fonti principali'), ...ranking(e => e.feed)],
            [t('Top authors','Autori principali'), ...ranking(e => e.author)],
            [t('Top topics','Temi principali'), ...Array.from(topics).sort((a,b) => b[1]-a[1]).slice(0,3).map(([tag,n]) => tag + ' · ' + n)],
            [t('Longest read','Lettura più lunga'), longest ? longest.title + ' · ' + minutes(longest.minutes) : ''],
        ].filter(([,first]) => first);
        const card = el('div', {class:'sl-card'}, el('h3', {}, period), ...rows.map(([name, ...values]) =>
            el('div', {}, sub(name), ...values.map(value => el('p', {}, value)))));
        return [card, S.button(t('Download PNG','Scarica PNG'), () => {
            const canvas = el('canvas');
            canvas.width = 1080;
            canvas.height = 195 + rows.reduce((sum, line) => sum + 66 + 50 * (line.length - 1), 0);
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#142f37';
            ctx.fillRect(0,0,canvas.width,canvas.height);
            ctx.fillStyle = '#fff';
            ctx.font = 'bold 60px sans-serif';
            ctx.fillText('Miniflux   /   ' + period, 60, 110);
            let y = 180;
            for (const [name, ...lines] of rows) {
                ctx.fillStyle = '#7ce5cd';
                ctx.font = 'bold 28px sans-serif';
                ctx.fillText(name, 60, y);
                ctx.fillStyle = '#fff';
                ctx.font = '36px sans-serif';
                for (let value of lines) {
                    y += 50;
                    value = Array.from(value).slice(0, 256).join('');
                    if (ctx.measureText(value).width > 960) {
                        while (value.length && ctx.measureText(value + '…').width > 960) value = value.slice(0,-1);
                        value += '…';
                    }
                    ctx.fillText(value, 60, y);
                }
                y += 66;
            }
            canvas.toBlob(blob => S.download('miniflux-' + period + '.png', blob), 'image/png');
        })];
    }

    S.register('wrapped', t('Reading wrapped','Il tuo riepilogo'), () => activityView('wrapped', wrapped));
})();
