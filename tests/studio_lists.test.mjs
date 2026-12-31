import assert from 'node:assert/strict';
import test from 'node:test';

const S = {
    t: english => english,
    timezone: 'Europe/Rome',
    ready() {},
    el: () => ({
        children: [],
        append(item) {
            item.parentNode = this;
            this.children.push(item);
        },
        replaceChildren(...items) {
            this.children.forEach(item => { item.parentNode = null; });
            this.children = [];
            items.forEach(item => this.append(item));
        },
        remove() {
            const parent = this.parentNode;
            parent.children = parent.children.filter(item => item !== this);
        },
    }),
    button: (label, click) => ({...S.el(), label, click}),
    register() {},
    snoozes: {},
    quiet: {},
};
globalThis.window = {Studio:S};
await import('../internal/ui/static/js/studio_lists.js');

const entry = (id, feed_id, minutes, status='unread') => ({
    id, feed_id, minutes, status, published:'2026-01-01T00:00:00Z',
    created:'2026-01-01T00:00:00Z', title:'Daily News', author:'Ada',
    text:'New ideas', tags:['Science'], category_id:7, starred:false,
});
const entries = [entry(5,1,7), entry(4,1,2), entry(3,2,2), entry(2,1,1), entry(1,3,3)];
S.entries = [...entries, entry(6,1,1,'read'), entry(7,2,1,'read'), entry(8,2,1,'read')];
const ids = items => items.map(e => e.id);

test('mixer retains all entries and does not modify inputs', () => {
    assert.deepEqual(ids(S.mix(entries,'balanced')), [5,3,1,4,2]);
    assert.deepEqual(ids(S.mix(entries,'rare')), [1,5,4,2,3]);
    assert.deepEqual(ids(S.mix(entries,'short')), [2,4,3,1,5]);
    assert.deepEqual(ids(S.mix(entries,'chronological')), [5,4,3,2,1]);
    assert.deepEqual(ids(S.mix(entries,'random')).sort(), [1,2,3,4,5]);
    assert.deepEqual(ids(entries), [5,4,3,2,1]);
});

test('sessions skip oversized articles, alternate sources and honor an exact budget', () => {
    assert.deepEqual(ids(S.planSession(entries,5)), [3,1]);
    assert.deepEqual(ids(S.planSession(entries,6)), [3,1,2]);
    assert.deepEqual(ids(S.planSession(entries,15)), [5,3,1,4,2]);
    for (let budget=1; budget<=30; budget++) {
        const session = S.planSession(entries,budget);
        assert.ok(session.reduce((sum,e) => sum + e.minutes,0) <= budget);
        assert.equal(new Set(ids(session)).size,session.length);
    }
});

test('quiet windows follow the account timezone and the start day overnight', () => {
    S.quiet[1] = {days:[6], start:'22:00', end:'04:00'};
    const visible = time => S.visible(entries[0],Date.parse(time));
    assert.equal(visible('2026-03-28T20:59:00Z'),false);
    assert.equal(visible('2026-03-28T21:00:00Z'),true);
    assert.equal(visible('2026-03-29T01:59:00Z'),true);
    assert.equal(visible('2026-03-29T02:00:00Z'),false);
    S.snoozes[5] = {until:'2026-03-29T01:00:00Z'};
    assert.equal(visible('2026-03-29T00:59:00Z'),false);
    assert.equal(visible('2026-03-29T01:00:00Z'),true);
});

test('folders support all and any, case-insensitive text, exact tags and fractional days', () => {
    const filters = [
        ['tag','eq','science'], ['author','contains','ad'], ['title','excludes','daily life'],
        ['text','contains','IDEAS'], ['category','eq','7'], ['feed','neq','2'],
        ['status','eq','unread'], ['starred','eq','false'], ['minutes','lte','7'], ['age','gte','0.5'],
    ].map(([field,op,value]) => ({field,op,value}));
    const matches = (op,time) => S.matches(entries[0], {op,filters}, Date.parse(time));
    assert.ok(matches('and','2026-01-01T12:00:00Z'));
    assert.equal(matches('and','2026-01-01T11:59:59Z'),false);
    assert.ok(matches('or','2026-01-01T11:59:59Z'));
    assert.equal(S.matches(entries[0], {op:'and', filters:[]}),false);
});

test('feed health counts completed articles once across hourly records and includes today', () => {
    const records = [
        {day:'2026-03-31',seconds:120,completed:true,entry_id:5},
        {day:'2026-03-31',seconds:60,completed:true,entry_id:5},
        {day:'2026-03-02',seconds:30,completed:false,entry_id:4},
        {day:'2026-03-01',seconds:10,completed:true,entry_id:3},
        {day:'2026-04-01',seconds:5,completed:true,entry_id:2},
    ];
    assert.deepEqual(S.feedActivity(records,'2026-03-31',30),{seconds:210,completed:1,opened:2});
    assert.deepEqual(S.feedActivity(records,'2026-03-31',90),{seconds:220,completed:2,opened:3});
});

test('shortest suggestion stays outside an undersized session', () => {
    const candidates = entries.filter(e => e.minutes > 1);
    assert.deepEqual(S.planSession(candidates,1),[]);
    assert.equal(S.mix(candidates,'short')[0].minutes,2);
});


test('custom durations ignore invalid estimates and cap even the largest session', () => {
    const many = Array.from({length:500}, (_, i) => entry(i + 1, i % 4, 1));
    const invalid = [0,-5,NaN,Infinity,1.5].map((value,i) => entry(501 + i, 5, value));
    for (const budget of [5,15,30,17,480]) {
        const queue = S.planSession([...many,...invalid], budget);
        assert.equal(queue.length, budget);
        assert.ok(queue.every((e, i) => e.minutes === 1 && e.feed_id !== queue[i-1]?.feed_id));
    }
});

test('snooze resolves account wall times across DST and rejects nonexistent hours', () => {
    const resolve = value => S.localTime(Date.parse(value + 'Z'));
    assert.equal(resolve('2026-03-29T08:00'), Date.parse('2026-03-29T06:00Z'));
    assert.equal(resolve('2026-10-25T08:00'), Date.parse('2026-10-25T07:00Z'));
    assert.ok(Number.isNaN(resolve('2026-03-29T02:30')));
    S.timezone = 'America/New_York';
    assert.equal(resolve('2026-03-29T08:00'), Date.parse('2026-03-29T12:00Z'));
    S.timezone = 'Europe/Rome';
});

test('paged lists retain earlier articles and do not duplicate boundary results', async () => {
    const target = S.el();
    const seen = [];
    const items = Array.from({length:34}, (_, i) => entry(i + 1, 1, 1));
    S.query = async ({offset, limit}) => {
        assert.equal(limit, 31);
        return offset ? items.slice(29) : items.slice(0, limit);
    };
    await S.readList(target, {source:'collection'}, e => {
        seen.push(e.id);
        return S.el();
    });
    const [list] = target.children;
    assert.equal(seen.length, 30);
    await list.children.at(-1).click();
    assert.deepEqual(seen, ids(items));
    assert.equal(list.children.length, 34);
});

test('older responses cannot overwrite a more recent selection', async () => {
    const target = S.el();
    const seen = [];
    let release;
    S.query = async ({source}) => source === 'unread' ? new Promise(resolve => { release = resolve; }) : [entries[0]];
    const render = e => { seen.push(e.id); return S.el(); };
    const previous = S.readList(target, {source:'unread'}, render);
    await S.readList(target, {source:'starred'}, render);
    release([entries[1]]);
    await previous;
    assert.deepEqual(seen, [entries[0].id]);
});
