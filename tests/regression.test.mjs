// Run with Node 20+ from the extension directory: node --test tests/regression.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(process.env.INDEX_JS || new URL('../index.js', import.meta.url), 'utf8');
const body = source.slice(source.indexOf('const { oai_settings }')).replaceAll('import.meta.url', JSON.stringify(import.meta.url));
const piece = (id) => ({ id, name: id, text: 'text ' + id, enabled: true, collapsed: false });
const initial = () => ({ items: [piece('X'), piece('Y')], placements: { A: { X: { anchor: 'a' } } } });
const server = () => ({ file: initial(), gets: 0, posts: 0 });
const texts = (state) => Object.fromEntries(state.items.map(it => [it.id, it.text]));
const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
};

// Load the real extension in separate scopes. Stub only the browser, SillyTavern and the file server.
function device(db, settings = initial(), storage = new Map()) {
    const extension_settings = { jogak_prom: structuredClone(settings) };
    const events = new Map();
    const timers = new Map();
    let timer = 0;
    const warnings = [];
    const saved = [];
    const eventSource = {
        on(name, fn) {
            if (!events.has(name)) events.set(name, []);
            events.get(name).push(fn);
        },
    };
    async function emit(name, ...args) {
        for (const handler of events.get(name) || []) await handler(...args);
    }
    async function run(ms) {
        for (const [id, t] of [...timers]) {
            if (t.ms === ms && timers.delete(id)) await t.fn();
        }
    }
    const oai = { preset_settings_openai: 'A', prompts: [{ identifier: 'a', name: 'Role' }] };
    const manager = {
        serviceSettings: oai, activeCharacter: { id: 1 }, order: [{ identifier: 'a', enabled: true }],
        getPromptOrderForCharacter() { return this.order; },
    };
    const openai = { oai_settings: oai, promptManager: manager };
    const el = { addEventListener() {}, before() {}, querySelector: () => el };
    const jq = new Proxy({}, { get: (_, k) => k === '0' ? undefined : () => jq });
    let toggle;
    const jquery = (target) => {
        if (target === '#jogak_list') return {
            on(event, selector, handler) {
                if (event === 'click' && selector === '.jg-put') toggle = handler;
            },
        };
        if (target?.cardId) return { closest: () => ({ attr: () => target.cardId }) };
        return jq;
    };
    const host = {
        openai, extension_settings, main_api: 'openai', eventSource,
        event_types: new Proxy({}, { get: (_, k) => k }),
        saveSettingsDebounced: () => saved.push(structuredClone(extension_settings.jogak_prom)),
        getContext: () => ({ getRequestHeaders: () => ({}), getChatCompletionModel: () => oai.model }),
        generateRaw: () => { db.calls = (db.calls || 0) + 1; return db.ai; },
        $: jquery, jQuery: fn => fn(), document: { ...el, getElementById: () => el, createElement: () => el },
        getComputedStyle: () => ({ color: 'rgb(0,0,0)' }),
        requestAnimationFrame: () => 1, IntersectionObserver: class { observe() {} },
        localStorage: { setItem: (key, data) => storage.set(key, data), getItem: key => storage.get(key) ?? null },
        setTimeout(fn, ms) { timers.set(++timer, { fn, ms }); return timer; },
        clearTimeout: id => timers.delete(id),
        toastr: { warning: msg => warnings.push(msg), info() {}, success() {}, clear() {} },
        console: { warn: (...args) => warnings.push(String(args[1])) },
        FileReader: class {
            async readAsDataURL(blob) {
                this.result = 'data:text/plain;base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64');
                this.onload();
            }
        },
        async fetch(url, opts) {
            if (url instanceof URL && url.pathname.endsWith('/manifest.json')) return { json: () => ({}) };
            if (url === '/user/files/jogak-prom-sync.txt' && opts.cache === 'no-store') {
                db.gets++;
                const value = structuredClone(db.file);
                return { ok: !!value && !db.failRead, status: db.failRead ? 503 : value ? 200 : 404, json: () => value };
            }
            if (url === '/api/files/upload' && opts.method === 'POST') {
                const { name, data } = JSON.parse(opts.body);
                if (name !== 'jogak-prom-sync.txt') throw Error('wrong sync file');
                db.posts++;
                await db.beforeWrite?.();
                if (db.failWrite) return { ok: false, status: 503 };
                db.file = JSON.parse(Buffer.from(data, 'base64').toString());
                return { ok: true };
            }
            throw Error('Unexpected request ' + url);
        },
    };
    const load = new Function(...Object.keys(host), body + '\nreturn { S, runReview, reviewResult: () => review, matched, previewHtml, syncRows, itemHtml, pullRemote, pushRemote, syncAtStart, activeItems, putHtml, spotHtml, pressPut, checks, findPlaces, promptName, last: () => lastCheck, rememberFolds: typeof rememberFolds === "function" && rememberFolds };');
    const api = load(...Object.values(host));
    async function preset(name, id) {
        oai.preset_settings_openai = name;
        await emit('OAI_PRESET_CHANGED_BEFORE');
        manager.serviceSettings = { prompts: [{ identifier: id, name: 'Role' }] };
        manager.order = [{ identifier: id, enabled: true }];
        await emit('OAI_PRESET_CHANGED_AFTER');
        await run(0);
    }
    async function begin(type = 'normal', dryRun = false) {
        await emit('GENERATION_STARTED', type, {}, dryRun);
        await emit('GENERATION_AFTER_COMMANDS', type, {}, dryRun);
        // ST's getCombinedPrompt returns '' early for Chat Completion: BEFORE never fires.
        await emit('GENERATE_AFTER_COMBINE_PROMPTS', { prompt: '', dryRun });
    }
    function messages() {
        return manager.order.filter(e => e.enabled).map(e => manager.serviceSettings.prompts.find(p => p.identifier === e.identifier))
            .filter(p => p?.content).map(p => ({ role: p.role, content: p.content }));
    }
    async function send(chat = messages()) {
        // ST installs a new root collection. Its getChat() skips nested collections.
        manager.messages = { getChat: () => [] };
        await emit('CHAT_COMPLETION_PROMPT_READY', { chat, dryRun: false });
        await emit('CHAT_COMPLETION_SETTINGS_READY', { messages: chat });
        await emit('GENERATION_ENDED');
    }
    return { ...api, emit, run, preset, begin, messages, send, saved, warnings, manager, openai, oai,
        clickToggle: cardId => toggle.call({ cardId }),
        state: api.S(), item: id => api.S().items.find(it => it.id === id),
        async save() { await emit('SETTINGS_UPDATED'); await run(1500); } };
}

for (const first of ['PC', 'phone']) {
    test(first + ' saves first: existing X and Y, SETTINGS_UPDATED before second pull', async () => {
        const db = server(), pc = device(db), phone = device(db);
        pc.item('X').text = 'PC';
        phone.item('Y').text = 'phone';
        phone.item('X').collapsed = true;
        const [a, b] = first === 'PC' ? [pc, phone] : [phone, pc];
        await a.save();
        await b.emit('SETTINGS_UPDATED');
        await b.pullRemote(true);
        assert.deepEqual(texts(b.state), { X: 'PC', Y: 'phone' });
        await b.run(1500);
        await a.pullRemote(true);
        assert.deepEqual(texts(db.file), { X: 'PC', Y: 'phone' });
        assert.deepEqual(texts(a.state), texts(db.file));
        assert.equal(pc.item('X').collapsed, false);
        assert.equal(phone.item('X').collapsed, true);
        assert.ok(db.file.items.every(it => !('collapsed' in it)));
        assert.equal(db.posts, 2);
        assert.deepEqual([...pc.warnings, ...phone.warnings], []);
    });
    test(first + ' saves first: no intervening pull, additions and deletion', async () => {
        const db = server(), pc = device(db), phone = device(db);
        pc.state.items.push(piece('P'));
        phone.state.items.push(piece('M'));
        phone.state.items.shift();
        delete phone.state.placements.A.X;
        pc.item('Y').text = 'PC';
        for (const d of first === 'PC' ? [pc, phone] : [phone, pc]) await d.save();
        assert.deepEqual(texts(db.file), { P: 'text P', M: 'text M', Y: 'PC' });
        assert.equal(db.file.placements.A?.X, undefined);
        await pc.pullRemote(true);
        await phone.pullRemote(true);
        assert.equal(phone.item('P').collapsed, true);
        assert.equal(pc.item('M').collapsed, true);
    });
}

test('same ID independent fields and placements, removed field, remote order', async () => {
    const db = server(), d = device(db);
    d.item('X').role = 'user';
    d.item('X').autoPlacements = { B: { anchor: 'b' } };
    d.state.placements.B = { X: { anchor: 'b' } };
    db.file.items[0].text = 'remote';
    delete db.file.items[0].name;
    db.file.items[0].autoPlacements = { A: { anchor: 'a' } };
    db.file.placements.A.X.anchor = 'new';
    db.file.items.reverse();
    await d.save();
    const x = db.file.items[1];
    assert.equal(x.id, 'X');
    assert.equal(x.text, 'remote');
    assert.equal(x.role, 'user');
    assert.equal(x.name, undefined);
    assert.deepEqual(x.autoPlacements, { A: { anchor: 'a' }, B: { anchor: 'b' } });
    assert.deepEqual(db.file.placements, { A: { X: { anchor: 'new' } }, B: { X: { anchor: 'b' } } });
});

test('same text field conflict retains both versions and activates only one', async () => {
    const db = server(), d = device(db);
    d.item('X').text = 'local';
    db.file.items[0].text = 'remote';
    await d.save();
    await d.pullRemote(true);
    const copy = db.file.items.find(it => it.text === 'remote');
    assert.ok(copy && !copy.enabled && copy.id !== 'X');
    assert.equal(db.file.placements.A[copy.id].anchor, 'a');
    assert.equal(d.item('X').text, 'local');
    assert.equal(d.warnings.length, 1);
    assert.equal(d.state.items.length, 3);
});

test('delete vs edit in both directions, including placement-only edit', async () => {
    for (const del of ['local', 'remote']) {
        const db = server(), d = device(db);
        const [remove, edit] = del === 'local' ? [d.state, db.file] : [db.file, d.state];
        remove.items.shift();
        delete remove.placements.A.X;
        edit.placements.A.X.anchor = 'moved';
        await d.save();
        assert.equal(db.file.placements.A.X.anchor, 'moved');
        assert.equal(d.item('X').text, 'text X');
        assert.equal(d.warnings.length, 1);
    }
});

test('deleting last item propagates, empty snapshot does not resurrect', async () => {
    const db = server(), a = device(db), b = device(db);
    a.state.items = [];
    a.state.placements = {};
    await a.save();
    await b.pullRemote(true);
    await b.save();
    assert.equal(b.state.items.length, 0);
    assert.equal(db.posts, 1);
});

test('startup reads changed small file and persists it without echo, folds alone never upload', async () => {
    const db = server(), d = device(db);
    db.file.items[0].text = 'updated';
    await d.run(6000);
    assert.equal(d.item('X').text, 'updated');
    assert.equal(d.saved.at(-1).items[0].text, 'updated');
    d.item('X').collapsed = true;
    await d.save();
    await d.pullRemote();
    assert.deepEqual([db.posts, db.gets], [0, 1]);
});

test('failed reads and malformed snapshots do not allow a blind overwrite, failed POST retries', async () => {
    const db = server(), d = device(db);
    d.item('Y').text = 'new';
    db.failRead = true;
    await d.save();
    db.failRead = false;
    db.file.items.push(piece('X'));
    await d.save();
    assert.equal(db.posts, 0);
    db.file.items.pop();
    db.failWrite = true;
    await d.save();
    db.failWrite = false;
    await d.save();
    assert.equal(db.posts, 2);
    assert.equal(db.file.items[1].text, 'new');
});

test('404 creates small file and edits during upload are not marked saved', async () => {
    const db = server(), d = device(db);
    db.file = null;
    const started = deferred(), resume = deferred();
    db.beforeWrite = () => { started.resolve(); return resume.promise; };
    const writing = d.pullRemote(true);
    await Promise.race([started.promise, writing]);
    assert.equal(db.posts, 1);
    d.item('Y').text = 'during upload';
    const pending = d.pullRemote(true);
    resume.resolve();
    await Promise.all([writing, pending]);
    await d.run(1500);
    assert.equal(db.file.items[1].text, 'during upload');
    assert.equal(db.posts, 2);
});

test('overlapping GET/POST on two devices repairs a late overwrite on verification', async () => {
    const db = server(), pc = device(db), phone = device(db);
    pc.item('X').text = 'PC';
    phone.item('Y').text = 'phone';
    const both = deferred();
    db.beforeWrite = () => { if (db.posts === 2) both.resolve(); return both.promise; };
    await Promise.all([pc.save(), phone.save()]);
    for (const d of [pc, phone]) await d.run(2000);
    for (const d of [pc, phone]) await d.run(1500);
    assert.deepEqual(texts(db.file), { X: 'PC', Y: 'phone' });
    assert.equal(db.posts, 3);
});

test('preset A → B → C → A: global and linked pieces are actually in manager messages, exactly once', async () => {
    const d = device(server());
    d.item('X').presets = ['A', 'B'];
    d.state.placements.B = { X: { anchor: 'b', where: 'before' } };
    d.item('Y').placement = { anchor: 'unknown', anchorName: 'Role', where: 'after' };
    for (const name of ['A', 'B', 'C', 'A']) {
        const id = name.toLowerCase();
        await d.preset(name, id);
        await d.begin();
        const expected = name === 'C' ? ['text Y'] : ['text X', 'text Y'];
        assert.deepEqual(d.messages().map(m => m.content), expected);
        if (name === 'B') assert.equal(d.manager.order[0].identifier, 'jogak_prom_X');
        await d.send();
        assert.equal(d.manager.serviceSettings.prompts.length, 1);
        assert.deepEqual(d.manager.order.map(e => e.identifier), [id]);
        assert.equal(d.checks.get('Y').state, 'ok');
        assert.equal(d.checks.has('X'), name !== 'C');
    }
});

test('switch in flight: wait for new prompt order before real generation', async () => {
    const d = device(server()), ready = deferred();
    d.openai.getPresetApplicationPromise = () => ready.promise;
    d.oai.preset_settings_openai = 'B';
    await d.emit('OAI_PRESET_CHANGED_BEFORE');
    const started = d.begin();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(d.messages(), []);
    d.oai.prompts = [{ identifier: 'b', name: 'New' }];
    d.manager.order = [{ identifier: 'b', enabled: true }];
    await d.emit('OAI_PRESET_CHANGED_AFTER');
    ready.resolve();
    await started;
    assert.deepEqual(d.messages().map(m => m.content), ['text X', 'text Y']);
    await d.send();
});

test('unlinked AI placement never claims success, enabling links the current preset', async () => {
    const d = device(server()), x = d.item('X');
    Object.assign(x, { presets: ['B'], auto: true, autoPlacements: { A: { anchor: 'a', where: 'before' } } });
    assert.doesNotMatch(d.spotHtml(x, d.manager.order), /적용됨/);
    assert.match(d.putHtml(x), /연결하기/);
    x.enabled = false;
    d.pressPut(x);
    assert.deepEqual(x.presets, ['B', 'A']);
    assert.doesNotMatch(d.putHtml(x), /적용됨/);
    await d.begin();
    assert.equal(d.messages()[0].content, x.text);
    await d.send();
    assert.match(d.putHtml(x), /적용됨/);
});

test('missing actual send, global off and empty order do not show verified success', async () => {
    const d = device(server()), x = d.item('X');
    await d.begin();
    await d.send([]);
    assert.match(d.putHtml(x), /누락됨/);
    d.state.off = true;
    await d.begin();
    assert.deepEqual(d.messages(), []);
    assert.match(d.putHtml(x), /전체 꺼짐/);
    await d.send();
    d.state.off = false;
    d.manager.order = [];
    assert.match(d.putHtml(x), /대기 중/);
});

test('old arrays cleaned on switch, preset cache reset, no raw or quiet injection', async () => {
    const d = device(server());
    await d.begin();
    const old = d.oai.prompts, order = d.manager.order;
    d.oai.prompts = [{ identifier: 'a', name: 'changed' }];
    await d.emit('OAI_PRESET_CHANGED_BEFORE');
    await d.emit('OAI_PRESET_CHANGED_AFTER');
    assert.equal(old.length, 1);
    assert.equal(order.length, 1);
    assert.equal(d.promptName('a'), 'changed');
    await d.emit('GENERATE_AFTER_COMBINE_PROMPTS', {});
    assert.deepEqual(d.messages(), []);
    await d.begin('quiet');
    assert.deepEqual(d.messages(), []);
});

test('stale AI result cannot mask auto-placement on the next preset', async () => {
    const db = server(), d = device(db), answer = deferred();
    const x = d.item('X');
    x.auto = true;
    db.ai = answer.promise;
    const old = d.findPlaces([x], true);
    await d.preset('B', 'b');
    db.ai = '{"placements":[{"snippet":1,"index":1}]}';
    await d.findPlaces([x], true);
    answer.resolve('{"placements":[{"snippet":1,"index":1}]}');
    await old;
    assert.equal(x.autoPlacements?.B?.anchor, 'b');
    assert.equal(x.autoPlacements?.A, undefined);
});

test('direct pull before local settings save keeps PC X and unsaved phone Y', async () => {
    const db = server(), phone = device(db);
    db.file.items[0].text = 'PC X';
    phone.item('Y').text = 'phone Y';
    await phone.pullRemote(true);
    assert.deepEqual(texts(phone.state), { X: 'PC X', Y: 'phone Y' });
    await phone.run(1500);
    assert.deepEqual(texts(db.file), texts(phone.state));
});

test('simultaneous links to B and C are kept without activating other presets', async () => {
    const db = server();
    db.file.items[0].presets = ['A'];
    const d = device(db, db.file);
    db.file.items[0].presets.push('B');
    d.item('X').presets.push('C');
    await d.save();
    assert.deepEqual(db.file.items[0].presets.sort(), ['A', 'B', 'C']);
});

test('reload after settings save but before file upload retains pending edits', async () => {
    const db = server();
    db.file.rev = 'v1';
    const d = device(db);
    await d.pullRemote(true);
    d.item('X').text = 'pending';
    const restarted = device(db, d.state);
    await restarted.run(6000);
    await restarted.run(1500);
    assert.equal(db.file.items[0].text, 'pending');
});

test('device folds survive reloading settings from another device', () => {
    const db = server(), storage = new Map(), pc = device(db, initial(), storage);
    pc.item('Y').collapsed = true;
    pc.rememberFolds();
    const reload = device(db, initial(), storage);
    assert.equal(reload.item('Y').collapsed, true);
    assert.equal(device(db).item('Y').collapsed, false);
});

test('stopping generation while switching leaves no stale injection', async () => {
    const d = device(server()), ready = deferred();
    d.openai.getPresetApplicationPromise = () => ready.promise;
    await d.emit('OAI_PRESET_CHANGED_BEFORE');
    const waiting = d.begin();
    await new Promise(resolve => setImmediate(resolve));
    await d.emit('GENERATION_STOPPED');
    await d.emit('OAI_PRESET_CHANGED_AFTER');
    ready.resolve();
    await waiting;
    assert.deepEqual(d.messages(), []);
    await d.begin();
    assert.equal(d.messages().length, 2);
});

test('per-preset depth and anchor fallback do not leak on return to A', async () => {
    const d = device(server());
    d.state.placements.B = { X: { anchor: '__depth__:3' } };
    d.state.placements.C = { X: { anchor: 'missing' } };
    for (const name of ['A', 'B', 'C', 'A']) {
        await d.preset(name, name.toLowerCase());
        await d.begin();
        const prompts = d.manager.serviceSettings.prompts.filter(p => p.identifier === 'jogak_prom_X');
        assert.equal(prompts.length, 1);
        assert.equal(prompts[0].injection_position, name === 'B' ? 1 : 0);
        if (name === 'B') assert.equal(prompts[0].injection_depth, 3);
        assert.equal(d.manager.order[1].identifier, 'jogak_prom_X');
        await d.send();
    }
});

// Simulate ST's Chat Completion events. No provider requests or credentials.
const routes = [
    ['vertexai', 'gemini-test'], ['openrouter', 'vendor/model-test'],
    ['custom', 'compatible-test'], ['deepseek', 'deepseek-chat'], ['nanogpt', 'nano-test'],
];

async function connect(d, source, model) {
    d.oai.chat_completion_source = source;
    d.oai.model = model;
    await d.emit('CHATCOMPLETION_SOURCE_CHANGED', source);
    await d.emit('CHATCOMPLETION_MODEL_CHANGED', model);
    await d.emit('CONNECTION_PROFILE_LOADED', source);
    await d.run(0);
}

async function request(d) {
    const chat = d.messages();
    d.manager.messages = { getChat: () => [] };
    await d.emit('CHAT_COMPLETION_PROMPT_READY', { chat, dryRun: false });
    return { messages: chat, type: 'normal', model: d.oai.model, chat_completion_source: d.oai.chat_completion_source };
}

test('switch provider without switching preset: clear last result, check fresh messages exactly once', async () => {
    const d = device(server());
    for (const [source, model] of [...routes, routes[0]]) {
        await connect(d, source, model);
        assert.equal(d.checks.size, 0);
        assert.doesNotMatch(d.putHtml(d.item('X')), /적용됨/);
        await d.begin();
        const data = await request(d);
        assert.deepEqual(data.messages.map(m => m.content), ['text X', 'text Y']);
        await d.emit('CHAT_COMPLETION_SETTINGS_READY', data);
        assert.equal(d.checks.get('X')?.state, 'ok');
        assert.ok(d.last().includes(source) && d.last().includes(model));
        await d.emit('GENERATION_ENDED');
    }
});

test('model-only change clears previous success and late request from previous model', async () => {
    const d = device(server());
    await connect(d, ...routes[1]);
    await d.begin();
    await d.send();
    assert.match(d.putHtml(d.item('X')), /적용됨/);
    await d.begin();
    const old = await request(d);
    d.oai.model = 'model-2';
    await d.emit('CHATCOMPLETION_MODEL_CHANGED', 'model-2');
    assert.equal(d.checks.size, 0);
    await d.emit('CHAT_COMPLETION_SETTINGS_READY', old);
    assert.equal(d.checks.size, 0);
    await d.emit('GENERATION_ENDED');
    await d.begin();
    const fresh = await request(d);
    fresh.messages = fresh.messages.filter(m => m.content !== 'text X');
    await d.emit('CHAT_COMPLETION_SETTINGS_READY', fresh);
    assert.equal(d.checks.get('X').state, 'miss');
    assert.equal(d.checks.get('Y').state, 'ok');
});

test('ignore wrong provider request, still verify matching send and escape its label', async () => {
    const d = device(server());
    await connect(d, 'custom', 'model<test>');
    await d.begin();
    const data = await request(d);
    await d.emit('CHAT_COMPLETION_SETTINGS_READY', { ...data, chat_completion_source: 'vertexai' });
    assert.equal(d.checks.size, 0);
    await d.emit('CHAT_COMPLETION_SETTINGS_READY', data);
    assert.equal(d.checks.get('X')?.state, 'ok');
    assert.match(d.last(), /model&lt;test&gt;/);
});

test('preset plus provider changes preserve links, even when incoming settings arrive before model event', async () => {
    const d = device(server());
    d.item('X').presets = ['A'];
    for (const [source, model] of routes) {
        const name = source === 'vertexai' ? 'A' : 'B';
        await d.preset(name, name.toLowerCase());
        await connect(d, source, model);
        await d.begin();
        const data = await request(d);
        assert.deepEqual(data.messages.map(m => m.content), name === 'A' ? ['text X', 'text Y'] : ['text Y']);
        await d.emit('CHAT_COMPLETION_SETTINGS_READY', data);
        assert.equal(d.checks.get('Y')?.state, 'ok');
        assert.equal(d.checks.has('X'), name === 'A');
        await d.emit('GENERATION_ENDED');
    }
});

test('source switch during assembly leaves injected entries until prompt ready, then removes them', async () => {
    const d = device(server());
    await connect(d, ...routes[0]);
    await d.begin();
    d.oai.chat_completion_source = 'openrouter';
    await d.emit('CHATCOMPLETION_SOURCE_CHANGED', 'openrouter');
    assert.equal(d.messages().length, 2);
    await d.send();
    assert.equal(d.messages().length, 0);
    // 실제로 나간 요청(새 연결)을 그대로 확인한다
    assert.equal(d.checks.get('X').state, 'ok');
    await d.begin();
    await d.send();
    assert.equal(d.checks.get('X').state, 'ok');
    await d.emit('CONNECTION_PROFILE_LOADED', 'different profile');
    assert.equal(d.checks.size, 0);
});

test('Chat Completion: switch off and back on, next normal message contains X exactly once', async () => {
    const d = device(server());
    const x = d.item('X');
    d.clickToggle('X');
    await d.begin();
    assert.equal(d.messages().filter(m => m.content === x.text).length, 0);
    await d.send();
    d.clickToggle('X');
    await d.begin();
    assert.equal(d.messages().filter(m => m.content === x.text).length, 1);
    await d.send();
    assert.equal(d.checks.get('X')?.state, 'ok');
    assert.deepEqual(d.messages(), []);
});

test('normal chat survives nested raw generation before and after combine', async () => {
    const d = device(server());
    d.manager.messages = { getChat: () => [] };
    await d.emit('GENERATION_STARTED', 'normal', {}, false);
    await d.emit('GENERATE_AFTER_COMBINE_PROMPTS', { prompt: 'unrelated text completion', dryRun: false });
    assert.deepEqual(d.messages(), []);
    await d.emit('GENERATE_AFTER_COMBINE_PROMPTS', { prompt: '', dryRun: false });
    assert.equal(d.messages().length, 2);
    await d.emit('CHAT_COMPLETION_PROMPT_READY', { chat: [{ content: 'background' }], dryRun: false });
    assert.equal(d.messages().length, 2);
    await d.send();
    assert.equal(d.checks.get('X')?.state, 'ok');
    assert.equal(d.messages().length, 0);
});

test('dry run does not consume pending real send and never confirms delivery', async () => {
    const d = device(server());
    await d.emit('GENERATION_STARTED', 'normal', {}, false);
    await d.begin('normal', true);
    const chat = d.messages();
    assert.equal(chat.length, 2);
    d.manager.messages = { getChat: () => [] };
    await d.emit('CHAT_COMPLETION_PROMPT_READY', { chat, dryRun: true });
    assert.equal(d.checks.size, 0);
    assert.equal(d.messages().length, 0);
    await d.emit('GENERATE_AFTER_COMBINE_PROMPTS', { prompt: '', dryRun: false });
    assert.equal(d.messages().length, 2);
    await d.send();
    assert.equal(d.checks.get('Y')?.state, 'ok');
});

test('nested root messages handled even on hosts that also emit BEFORE', async () => {
    const d = device(server());
    await d.emit('GENERATION_STARTED', 'regenerate', {}, false);
    await d.emit('GENERATE_BEFORE_COMBINE_PROMPTS', { api: 'openai' });
    await d.emit('GENERATE_AFTER_COMBINE_PROMPTS', { prompt: '', dryRun: false });
    assert.equal(d.messages().length, 2);
    await d.send();
    assert.equal(d.messages().length, 0);
    assert.equal(d.checks.get('X')?.state, 'ok');
});

test('14 pieces across presets and models: same anchor, auto/manual, depth, disabled, linked and merged', async () => {
    const make = (id, anchor, where = 'after', extra = {}) => ({
        ...piece(id), text: '[[part-' + id + ']]', placement: { anchor, where }, ...extra,
    });
    const items = [
        make('start', '__start__'), make('before1', 'a', 'before'), make('before2', 'a', 'before'),
        make('X', 'a'), make('Y', 'a'), make('name', 'missing'), make('d1', '__depth__:2'),
        make('d2', '__depth__:2'), make('user', '__depth__:1', 'after', { role: 'user' }),
        make('auto', '__end__', 'after', { auto: true, autoPlacements: { B: { anchor: 'b', where: 'before' } } }),
        make('onlyA', '__end__', 'after', { presets: ['A'] }),
        make('onlyBC', '__end__', 'after', { presets: ['B', 'C'] }),
        make('off', '__end__', 'after', { enabled: false }), make('last', '__end__'),
    ];
    for (const it of items.slice(1, 6)) it.placement.anchorName = 'Role';
    const d = device(server(), { items, placements: { B: { X: { anchor: '__start__' } } } });
    for (const [i, route] of [...routes, routes[0]].entries()) {
        const preset = 'ABCABA'[i];
        await d.preset(preset, preset.toLowerCase());
        await connect(d, ...route);
        for (const model of ['model-1', 'model-2']) {
            d.oai.model = model;
            await d.emit('CHATCOMPLETION_MODEL_CHANGED', model);
            for (const merge of [false, true]) {
                for (const enabled of [true, false, true]) {
                    if (d.item('X').enabled !== enabled) d.clickToggle('X');
                    await d.begin();
                    const ids = d.manager.order.map(row => row.identifier.replace(/^jogak_prom_/, ''));
                    const expected = ['start', ...(enabled && preset === 'B' ? ['X'] : []), 'before1', 'before2',
                        ...(preset === 'B' ? ['auto'] : []), preset.toLowerCase(), ...(enabled && preset !== 'B' ? ['X'] : []),
                        'Y', 'name', 'd1', 'd2', 'user', ...(preset === 'B' ? [] : ['auto']),
                        preset === 'A' ? 'onlyA' : 'onlyBC', 'last'];
                    assert.deepEqual(ids, expected);
                    const prompts = d.manager.serviceSettings.prompts;
                    for (const id of ['d1', 'd2', 'user']) {
                        const p = prompts.find(p => p.identifier === 'jogak_prom_' + id);
                        assert.equal(p.injection_position, 1);
                        assert.equal(p.injection_depth, id === 'user' ? 1 : 2);
                    }
                    const data = await request(d);
                    const wanted = expected.filter(id => id !== preset.toLowerCase());
                    assert.deepEqual(data.messages.map(m => m.content), wanted.map(id => d.item(id).text));
                    if (merge) data.messages = [{ role: 'system', content: data.messages.map(m => m.content).join('\n') }];
                    await d.emit('CHAT_COMPLETION_SETTINGS_READY', data);
                    assert.equal(d.checks.size, wanted.length);
                    // Combining a user piece into a system message retains its text and
                    // position but cannot prove its original role survived.
                    for (const id of wanted) {
                        const result = d.checks.get(id);
                        if (merge && id === 'user') {
                            assert.equal(result.state, 'unknown');
                            assert.equal(result.contentVerified, true);
                            assert.equal(result.orderVerified, true);
                            assert.equal(result.roleVerified, false);
                            assert.match(result.text, /user 역할/);
                            assert.match(d.last(), /역할 확인 불가/);
                            assert.doesNotMatch(d.last(), /모두 확인/);
                        } else assert.equal(result?.state, 'ok');
                    }
                    await d.emit('GENERATION_ENDED');
                    assert.equal(prompts.length, 1);
                    assert.equal(d.manager.order.length, 1);
                }
            }
        }
    }
});

test('search and verification caches track edits, groups, renames and remote replacements', async () => {
    const db = server(), d = device(db);
    const find = q => d.matched({ q, group: null }).map(it => it.id);
    assert.deepEqual(find('tEXt X'), ['X']);
    await d.begin();
    await d.send();
    Object.assign(d.item('X'), { text: '새 본문', name: '이름', group: '우주' });
    assert.deepEqual(find('text x'), []);
    for (const q of ['새본문', '이름', '우주']) assert.deepEqual(find(q), ['X']);
    await d.begin();
    await d.send([{ content: 'text X' }, { content: 'text Y' }]);
    assert.equal(d.checks.get('X').state, 'miss');
    db.file.items[1].text = '서버에서 수정';
    await d.pullRemote(true);
    assert.deepEqual(find('서버에서수정'), ['Y']);
    assert.deepEqual(find('text Y'), []);
    await d.begin();
    await d.send();
    assert.equal(d.checks.get('Y').state, 'ok');
});

test('render batch shares order only until next draw, and handles duplicate names and disabled previews', async () => {
    const d = device(server());
    d.oai.prompts.push({ identifier: 'b', name: 'Role' });
    d.manager.order.push({ identifier: 'b', enabled: true });
    d.state.placements.A.X = { anchor: 'missing', anchorName: 'Role', where: 'before' };
    const render = () => {
        const list = { firstElementChild: null };
        d.syncRows(list, '.jg-card', d.state.items, d.itemHtml);
        return list.innerHTML;
    };
    const html = render();
    assert.equal((html.match(/class="jg-nearby"/g) || []).length, 2);
    assert.match(html, /기준 항목을 찾을 수 없음/);
    await d.begin();
    assert.deepEqual(d.manager.order.map(e => e.identifier), ['a', 'b', 'jogak_prom_X', 'jogak_prom_Y']);
    await d.send();
    d.item('X').name = 'renamed';
    d.item('Y').enabled = false;
    d.state.placements.A.X = { anchor: '__start__' };
    assert.match(render(), /renamed/);
    assert.doesNotMatch(d.previewHtml(), /▶ Y/);
    await d.begin();
    assert.deepEqual(d.manager.order.map(e => e.identifier), ['jogak_prom_X', 'a', 'b']);
    await d.send();
});

test('500 pieces preserve all enabled IDs and cleanup, including labels with punctuation', async () => {
    const items = Array.from({ length: 500 }, (_, i) => ({
        ...piece('id-' + i), enabled: i % 5 !== 4, text: '[[unique/' + i + ']]',
        placement: { anchor: i % 2 ? 'one|two' : '__end__', where: 'before' },
    }));
    const d = device(server(), { items, placements: {} });
    await d.preset('new', 'one|two');
    await d.begin();
    const messages = d.messages();
    const expected = items.filter(it => it.enabled).map(it => it.text);
    assert.equal(messages.length, 400);
    assert.deepEqual(messages.map(m => m.content).sort(), expected.sort());
    messages.splice(5, 1);
    await d.send(messages);
    assert.equal([...d.checks.values()].filter(c => c.state === 'miss').length, 1);
    assert.equal(d.manager.order.length, 1);
    assert.equal(d.manager.serviceSettings.prompts.length, 1);
});

test('local backup and small file round trip quotes, curly braces and unicode intact', async () => {
    const db = server(), storage = new Map(), data = initial();
    data.items[0].text = '🌌 "line"\n{{user}} }{';
    const d = device(db, data, storage);
    const backup = JSON.parse(storage.get('jogak_prom_copy'));
    assert.equal(backup.type, 'jogak-prom');
    assert.deepEqual(backup.items, data.items);
    d.item('X').text += '!';
    await d.save();
    assert.equal(db.file.items[0].text, data.items[0].text + '!');
    assert.equal('collapsed' in db.file.items[0], false);
});

test('merged content and macros still verify per message after whitespace normalization', async () => {
    const items = Array.from({ length: 10 }, (_, i) => piece('marker' + i));
    items[0].text = 'first part {{char}} second part';
    items[1].text = 'left {{user}} right';
    items[2].text = '{{user}}';
    items[3].text = '줄바꿈\n\t공백 테스트';
    const d = device(server(), { items, placements: {} });
    await d.begin();
    await d.send([
        { content: 'left\nfirst\tpart Jay second   part' },
        { content: [{ text: 'right' }, { text: '줄바꿈 공백\u00a0테스트' }] },
        { content: items.slice(4).map(it => it.text).join('\n') },
    ]);
    assert.equal(d.checks.get('marker0').state, 'ok');
    assert.equal(d.checks.get('marker1').state, 'miss');
    assert.equal(d.checks.get('marker2').state, 'unknown');
    assert.equal(d.checks.get('marker3').state, 'ok');
    assert.equal([...d.checks.values()].filter(c => c.state === 'ok').length, 8);
});

test('token count after a prompt toggle overlapping a real send keeps pieces until the real build reads them', async () => {
    const d = device(server());
    const x = d.item('X');
    await d.begin();
    await d.send();
    assert.equal(d.checks.get('X').state, 'ok');
    for (const order of [['dry', 'real'], ['real', 'dry']]) {
        // 토글을 눌러 실리가 뒤에서 토큰을 세는 중에 전송을 누른다
        await d.emit('GENERATION_STARTED', 'normal', {}, true);
        await d.emit('GENERATION_STARTED', 'normal', {}, false);
        for (const kind of order) await d.emit('GENERATE_AFTER_COMBINE_PROMPTS', { prompt: '', dryRun: kind === 'dry' });
        d.manager.messages = { getChat: () => [] };
        await d.emit('CHAT_COMPLETION_PROMPT_READY', { chat: [], dryRun: true });
        assert.equal(d.messages().filter(m => m.content === x.text).length, 1, order.join(' → '));
        await d.send();
        assert.equal(d.checks.get('X').state, 'ok');
        assert.equal(d.messages().filter(m => m.content === x.text).length, 0);
    }
});

test('a send that could not be checked does not keep the previous success', async () => {
    const d = device(server());
    await d.begin();
    await d.send();
    assert.equal(d.checks.get('X').state, 'ok');
    await d.begin();
    // PROMPT_READY가 안 오고 끝난 전송
    await d.emit('GENERATION_ENDED');
    await d.run(10000);
    assert.equal(d.checks.size, 0);
    assert.match(d.last(), /확인하지 못했어요/);
    assert.equal(d.messages().filter(m => m.content === d.item('X').text).length, 0);
});

test('AI placement request after a preset switch cannot end a real build early', async () => {
    const d = device(server());
    d.manager.messages = { getChat: () => [] }; // 실리는 처음 조립 전에도 이 자리를 둔다
    await d.preset('B', 'b');
    await d.begin();
    // 자리 찾기(generateRaw)는 promptManager.messages를 바꾸지 않는다
    await d.emit('CHAT_COMPLETION_PROMPT_READY', { chat: [{ role: 'user', content: 'raw' }], dryRun: false });
    assert.equal(d.messages().filter(m => m.content === d.item('X').text).length, 1);
    await d.send();
    assert.equal(d.checks.get('X').state, 'ok');
});

test('a summary generation that ends inside the real send does not cancel its pieces', async () => {
    const d = device(server());
    d.manager.messages = { getChat: () => [] };
    const x = d.item('X');
    await d.emit('GENERATION_STARTED', 'normal', {}, false);
    // 생성 전에 다른 확장이 요약(quiet)을 돌리고, 그게 끝나면서 GENERATION_ENDED를 보낸다
    await d.emit('GENERATION_STARTED', 'quiet', {}, false);
    await d.emit('GENERATE_AFTER_COMBINE_PROMPTS', { prompt: '', dryRun: false });
    d.manager.messages = { getChat: () => [] };
    await d.emit('CHAT_COMPLETION_PROMPT_READY', { chat: [], dryRun: false });
    await d.emit('CHAT_COMPLETION_SETTINGS_READY', { type: 'quiet', messages: [] });
    await d.emit('GENERATION_ENDED');
    await d.emit('GENERATE_AFTER_COMBINE_PROMPTS', { prompt: '', dryRun: false });
    assert.equal(d.messages().filter(m => m.content === x.text).length, 1);
    await d.send();
    assert.equal(d.checks.get('X').state, 'ok');
    assert.equal(d.messages().filter(m => m.content === x.text).length, 0);
});

test('restart after local edit before upload keeps both edits', async () => {
    const db = server(); db.file.rev = 'v1';
    const pc = device(db);
    await pc.pullRemote(true);
    pc.item('X').text = 'unsent';
    const saved = structuredClone(pc.state);
    db.file.rev = 'v2';
    db.file.items[1].text = 'phone';
    const again = device(db, saved);
    await again.pullRemote(true);
    assert.deepEqual(texts(again.state), { X:'unsent', Y:'phone' });
});
test('chat user text is not evidence for a missing system piece', async () => {
    const d = device(server());
    d.item('X').text = '안녕하세요';
    await d.begin();
    await d.send([{ role:'user', content:'안녕하세요, 반갑습니다.' }]);
    assert.equal(d.checks.get('X').state, 'miss');
});
for (const mode of ['before', 'after', 'allowed']) test('automatic placement toggle ' + mode, async () => {
    const db = server(), d = device(db);
    db.ai = '[]';
    Object.assign(d.item('X'), {auto:true, autoPlacements:{A:{anchor:'old',where:'before'}}});
    d.state.off = mode === 'before';
    await d.preset('B','b');
    if (mode === 'after') d.state.off = true;
    await d.run(1500);
    assert.equal(db.calls ?? 0, mode === 'allowed' ? 1 : 0);
});
test('legacy mismatched revision preserves unsent text as disabled copy',async()=>{
    const db=server(), local=initial();
    local.syncRev='v1';local.items[0].text='PC';
    db.file.rev='v2';db.file.items[1].text='phone';
    const d=device(db,local);await d.pullRemote(true);
    assert.equal(d.item('Y').text,'phone');
    assert.ok(d.state.items.some(it=>it.text==='PC' && !it.enabled));
    assert.ok(d.warnings.length);
});
test('delayed review from A never labeled B',async()=>{
    const db=server(),ready=deferred();db.ai=ready.promise;
    const d=device(db);const review=d.runReview();
    await d.preset('B','b');ready.resolve('{"issues":[]}');await review;
    assert.equal(d.reviewResult().state,'error');
    assert.equal(d.reviewResult().preset,undefined);
});
