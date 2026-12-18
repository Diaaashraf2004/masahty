// مساحتي — static build. Firebase web SDK from gstatic, no bundler.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import {
    getAuth, GoogleAuthProvider, signInWithPopup, onAuthStateChanged, signOut, setPersistence, browserLocalPersistence,
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import {
    getFirestore, collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, query, where, limit, orderBy,
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';

const firebaseConfig = {
    apiKey: 'AIzaSyCLPGf01biReNWm6kJbhc0IdtLopc4k7Ng',
    authDomain: 'diaa-workspace.firebaseapp.com',
    projectId: 'diaa-workspace',
    storageBucket: 'diaa-workspace.firebasestorage.app',
    messagingSenderId: '411939316532',
    appId: '1:411939316532:web:18a345ed0d77ace0b2fb61',
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const root = document.getElementById('app');

/* ---------- local store: the app works with no sign-in ---------- */
const LS_KEY = 'masahty.v1';
const emptyLocal = () => ({ habits: [], tasks: [], projects: [], goals: [], notes: [], checks: {}, playerPlaylistId: '' });
let local = emptyLocal();
let mode = 'local';
const localId = () => `l-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const localHasData = () => !!(local.habits.length || local.tasks.length || local.projects.length || local.goals.length || local.notes.length);

function readLocal() {
    try {
        const raw = localStorage.getItem(LS_KEY);
        if (raw) local = { ...emptyLocal(), ...JSON.parse(raw) };
    } catch (error) { console.warn('local read failed', error); }
}

function writeLocal() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(local)); }
    catch (error) { console.warn('local write failed', error); }
}

/* ---------- dates ---------- */
const WEEKDAY_INITIALS = ['س', 'ح', 'ن', 'ث', 'ر', 'خ', 'ج'];
const arNum = new Intl.NumberFormat('ar-EG', { useGrouping: false });
const arDate = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });
const ar = (n) => arNum.format(n);
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => { const c = new Date(d.getFullYear(), d.getMonth(), d.getDate()); c.setDate(c.getDate() + n); return c; };
const weekStart = (d) => addDays(d, -((d.getDay() + 1) % 7));
const weekKeys = (d) => Array.from({ length: 7 }, (_, i) => dayKey(addDays(weekStart(d), i)));
const dayWord = (n) => (n === 1 ? 'يوم' : n === 2 ? 'يومين' : n <= 10 ? `${ar(n)} أيام` : `${ar(n)} يوم`);

/* ---------- habit logic (ported from the File build) ---------- */
function streak(days, today) {
    let cursor = days[dayKey(today)] ? today : addDays(today, -1);
    let count = 0, graceUsed = false, pendingGap = false, grace = false;
    for (let i = 0; i < 400; i += 1) {
        if (days[dayKey(cursor)]) {
            if (pendingGap) { grace = true; pendingGap = false; }
            count += 1;
        } else {
            if (graceUsed) break;
            graceUsed = true; pendingGap = true;
        }
        cursor = addDays(cursor, -1);
    }
    return { count, grace: grace && count > 0 };
}

/* ---------- data ---------- */
const state = { uid: null, today: new Date(), tasks: [], parked: [], habits: [], checks: {}, projects: [], view: 'today', notice: '' };

const userPath = () => `users/${state.uid}`;
const col = (name) => collection(db, 'users', state.uid, name);

async function loadToday() {
    const key = dayKey(state.today);
    if (mode === 'local') {
        const open = local.tasks.filter((t) => !t.done);
        state.tasks = open.filter((t) => t.today === key);
        state.parked = open.filter((t) => t.today !== key);
        state.habits = local.habits.map((h) => ({ ...h, history: local.checks[h.id] || {} }));
        state.checks = Object.fromEntries(local.habits.map((h) => [h.id, (local.checks[h.id] || {})[key] ?? null]));
        return;
    }
    const [tasksSnap, habitsSnap] = await Promise.all([
        getDocs(query(col('tasks'), where('done', '==', false), limit(200))),
        getDocs(query(col('habits'), limit(60))),
    ]);
    state.tasks = tasksSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    state.habits = habitsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    state.parked = state.tasks.filter((t) => t.today !== key);
    state.tasks = state.tasks.filter((t) => t.today === key);
    // today's checks: one doc read per habit, only for today's date
    const entries = await Promise.all(state.habits.map(async (h) => {
        const snap = await getDoc(doc(db, 'users', state.uid, 'habits', h.id, 'checks', key));
        return [h.id, snap.exists() ? snap.data().v : null];
    }));
    state.checks = Object.fromEntries(entries);
    // last 7 checks per habit, one small query each, so the strip and streaks are real
    const histories = await Promise.all(state.habits.map(async (h) => {
        const snap = await getDocs(query(collection(db, 'users', state.uid, 'habits', h.id, 'checks'), orderBy('t', 'desc'), limit(7)));
        return [h.id, Object.fromEntries(snap.docs.map((d) => [d.id, d.data().v]))];
    }));
    const historyMap = Object.fromEntries(histories);
    state.habits = state.habits.map((h) => ({ ...h, history: historyMap[h.id] || {} }));
}

async function writeCheck(habitId, value) {
    const key = dayKey(state.today);
    if (mode === 'local') {
        const days = { ...(local.checks[habitId] || {}) };
        if (value == null) delete days[key]; else days[key] = value;
        local.checks[habitId] = days;
        writeLocal();
        await loadToday();
        render();
        return;
    }
    const ref = doc(db, 'users', state.uid, 'habits', habitId, 'checks', key);
    if (value == null) await deleteDoc(ref);
    else await setDoc(ref, { v: value, t: Date.now() });
    state.checks[habitId] = value;
    render();
}

async function completeTask(task) {
    if (mode === 'local') {
        const row = local.tasks.find((x) => x.id === task.id);
        if (row) { row.done = true; row.today = null; writeLocal(); }
        await loadToday(); render(); return;
    }
    await updateDoc(doc(db, 'users', state.uid, 'tasks', task.id), { done: true, today: null });
    await loadToday();
    render();
}

async function parkTask(task) {
    if (mode === 'local') {
        const row = local.tasks.find((x) => x.id === task.id);
        if (row) { row.today = null; writeLocal(); }
        await loadToday(); render(); return;
    }
    await updateDoc(doc(db, 'users', state.uid, 'tasks', task.id), { today: null });
    await loadToday();
    render();
}

async function pullToday(task) {
    if (mode === 'local') {
        const row = local.tasks.find((x) => x.id === task.id);
        if (row) { row.today = dayKey(state.today); writeLocal(); }
        await loadToday(); render(); return;
    }
    await updateDoc(doc(db, 'users', state.uid, 'tasks', task.id), { today: dayKey(state.today) });
    await loadToday();
    render();
}

async function capture(text) {
    const title = text.trim();
    if (!title) return;
    if (mode === 'local') {
        local.tasks.push({ id: localId(), title, project: '', today: null, done: false, t: Date.now() });
        writeLocal(); await loadToday(); render(); return;
    }
    await setDoc(doc(col('tasks')), { title, project: '', today: null, done: false, t: Date.now() });
    await loadToday();
    render();
}

/* ---------- preferences + music ---------- */
const prefs = { playerPlaylistId: '' };

async function loadPrefs() {
    if (mode === 'local') { prefs.playerPlaylistId = local.playerPlaylistId || ''; return; }
    const snap = await getDoc(doc(db, 'users', state.uid));
    if (snap.exists()) prefs.playerPlaylistId = snap.data().playerPlaylistId || '';
}

async function savePlaylist(listId) {
    prefs.playerPlaylistId = listId.trim();
    if (mode === 'local') { local.playerPlaylistId = prefs.playerPlaylistId; writeLocal(); render(); return; }
    await setDoc(doc(db, 'users', state.uid), { playerPlaylistId: prefs.playerPlaylistId }, { merge: true });
    render();
}

function parseListId(value) {
    const text = (value || '').trim();
    if (!text) return '';
    const match = text.match(/[?&]list=([A-Za-z0-9_-]+)/);
    return match ? match[1] : text;
}

function renderMusic() {
    const frag = document.createDocumentFragment();
    frag.append(el('h2', { class: 'ws-h2', text: 'موسيقى' }));
    frag.append(el('p', { class: 'ws-intro', text: 'بيشغّل بلاي-ليست يوتيوب تختارها بنفسك، في مشغّل ظاهر جوه الصفحة. مش بيقرا مكتبة YouTube Music ولا الميكسّات اللي بتتولد لوحدها.' }));
    const listId = prefs.playerPlaylistId;
    if (listId) {
        const frame = el('iframe', {
            class: 'ws-player',
            src: `https://www.youtube.com/embed/videoseries?list=${encodeURIComponent(listId)}&rel=0`,
            title: 'مشغل يوتيوب',
            allow: 'accelerometer; encrypted-media; gyroscope; picture-in-picture; web-share',
            allowfullscreen: true,
            referrerpolicy: 'strict-origin-when-cross-origin',
        });
        frag.append(frame);
        frag.append(el('div', { class: 'hb-actions' }, [
            el('a', { class: 'hb-main is-small', href: `https://music.youtube.com/playlist?list=${encodeURIComponent(listId)}`, target: '_blank', rel: 'noopener', text: 'افتح في YouTube Music' }),
            el('button', { type: 'button', class: 'hb-ghost is-quiet', text: 'غيّر البلاي-ليست', onclick: async () => { await savePlaylist(''); } }),
        ]));
    } else {
        const input = el('input', { class: 'file-field', type: 'text', placeholder: 'الصق لينك بلاي-ليست يوتيوب', 'aria-label': 'لينك البلاي-ليست' });
        frag.append(el('div', { class: 'hb-capture' }, [input, el('button', {
            type: 'button', class: 'hb-main is-small', text: 'شغّل',
            onclick: async () => { const id = parseListId(input.value); if (id) await savePlaylist(id); },
        })]));
    }
    return frag;
}

/* ---------- render ---------- */
const el = (tag, props = {}, children = []) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k.startsWith('on')) node.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
    }
    for (const child of [].concat(children)) if (child) node.append(child);
    return node;
};

function weekStrip(habit) {
    const keys = weekKeys(state.today);
    const todayKey = dayKey(state.today);
    const list = el('ol', { class: 'hb-week', 'aria-label': `أسبوع ${habit.title}` });
    keys.forEach((key, index) => {
        const value = key === todayKey ? state.checks[habit.id] : ((habit.history || {})[key] ?? null);
        const done = value != null;
        const item = el('li', {
            class: `hb-day${done ? ' is-done' : ''}${key === todayKey ? ' is-today' : ''}${key > todayKey ? ' is-future' : ''}`,
            'aria-label': `${WEEKDAY_INITIALS[index]}: ${done ? 'تم' : 'مفيش تسجيل'}`,
        }, [el('span', { class: 'hb-dot' }), el('span', { class: 'hb-day-label', text: WEEKDAY_INITIALS[index] })]);
        list.append(item);
    });
    return list;
}

function habitCard(habit) {
    const value = state.checks[habit.id] ?? null;
    const done = value != null;
    const run = streak({ ...(habit.history || {}), [dayKey(state.today)]: value }, state.today);
    const card = el('article', { class: `hb-card${done ? ' is-done' : ''}` });
    card.append(el('div', { class: 'hb-card-top' }, [
        el('h3', { class: 'hb-name', text: habit.title || 'عادة' }),
        run.count ? el('span', { class: 'hb-streak', text: run.count === 1 ? 'أول يوم' : `${dayWord(run.count)} على التوالي` }) : null,
    ]));
    card.append(habit.cue ? el('p', { class: 'hb-cue', text: habit.cue }) : el('p', { class: 'hb-cue is-empty', text: 'من غير وقت ومكان' }));
    if (habit.min) {
        const min = el('p', { class: 'hb-min' }, [el('span', { class: 'hb-min-label', text: 'أقل حاجة' })]);
        min.append(document.createTextNode(habit.min));
        card.append(min);
    }
    card.append(weekStrip(habit));
    const actions = el('div', { class: 'hb-actions' });
    actions.append(el('button', {
        type: 'button', class: `hb-main${done ? ' is-done' : ''}`, 'aria-pressed': done ? 'true' : 'false',
        onclick: () => writeCheck(habit.id, done ? null : 1),
    }, [el('span', { class: 'hb-main-icon', text: done ? '✓' : '○' }), el('span', { text: done ? 'تم النهاردة' : 'عملتها' })]));
    if (done) actions.append(el('button', { type: 'button', class: 'hb-ghost is-quiet', text: 'تراجع', onclick: () => writeCheck(habit.id, null) }));
    card.append(actions);
    card.append(el('p', { class: done ? 'hb-close-line' : 'hb-foot', text: done ? 'أقل حاجة تمت، والنهاردة محسوبة. تقدر تقفل وتكمل يومك.' : 'لسه ما اتسجلتش النهاردة' }));
    return card;
}

function taskRow(task) {
    const row = el('li', { class: 'hb-task' });
    row.append(el('button', {
        type: 'button', class: 'hb-task-check', 'aria-label': `خلصت ${task.title}`,
        onclick: () => completeTask(task),
    }, [el('span')]));
    const body = el('span', { class: 'hb-task-body' }, [el('span', { class: 'hb-task-title', text: task.title })]);
    row.append(body);
    row.append(el('button', { type: 'button', class: 'hb-ghost is-quiet', text: 'بعدين', onclick: () => parkTask(task) }));
    return row;
}

function renderToday() {
    const wrap = document.createDocumentFragment();
    const nextTask = state.tasks[0];
    const nextHabit = state.habits.find((h) => state.checks[h.id] == null);

    const next = el('div', { class: 'hb-next' + (nextTask || nextHabit ? '' : ' is-clear') });
    if (nextTask) {
        next.append(el('p', { class: 'hb-next-kicker', text: 'مهمة' }));
        next.append(el('p', { class: 'hb-next-title', text: nextTask.title }));
        next.append(el('div', { class: 'hb-actions' }, [
            el('button', { type: 'button', class: 'hb-main', text: 'خلصتها', onclick: () => completeTask(nextTask) }),
            el('button', { type: 'button', class: 'hb-ghost', text: 'بعدين', onclick: () => parkTask(nextTask) }),
        ]));
    } else if (nextHabit) {
        next.append(el('p', { class: 'hb-next-kicker', text: 'عادة' }));
        next.append(el('p', { class: 'hb-next-title', text: nextHabit.title }));
        if (nextHabit.min) next.append(el('p', { class: 'hb-min', text: `أقل حاجة: ${nextHabit.min}` }));
        if (nextHabit.cue) next.append(el('p', { class: 'hb-cue', text: nextHabit.cue }));
        next.append(el('div', { class: 'hb-actions' }, [
            el('button', { type: 'button', class: 'hb-main', text: 'عملتها', onclick: () => writeCheck(nextHabit.id, 1) }),
        ]));
    } else {
        next.append(el('p', { class: 'hb-next-title', text: 'مفيش حاجة مستنية منك دلوقتي' }));
        next.append(el('p', { class: 'hb-next-line', text: 'اليوم خلص. تقدر تقفل، وأي حاجة جديدة اكتبها تحت.' }));
    }
    wrap.append(el('section', {}, [el('p', { class: 'ws-label', text: 'الخطوة الجاية' }), el('h2', { class: 'ws-h2', text: 'الخطوة الجاية' }), next]));

    const tasksSection = el('section', {});
    tasksSection.append(el('p', { class: 'ws-label', text: 'مهام النهاردة' }));
    tasksSection.append(el('h2', { class: 'ws-h2', text: 'مهام النهاردة' }));
    if (state.tasks.length) {
        const list = el('ul', { class: 'hb-tasks' });
        state.tasks.forEach((task) => list.append(taskRow(task)));
        tasksSection.append(list);
    } else {
        tasksSection.append(el('p', { class: 'hb-line', text: 'مفيش مهام للنهاردة. حاجة واحدة كفاية لو حبيت تضيفها.' }));
    }
    const input = el('input', { class: 'file-field', type: 'text', placeholder: 'مكالمة، فاتورة، فكرة…', 'aria-label': 'اكتب أي حاجة في دماغك' });
    const add = el('button', { type: 'button', class: 'hb-main is-small', text: 'ضيف', onclick: async () => { await capture(input.value); input.value = ''; } });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); add.click(); } });
    tasksSection.append(el('div', { class: 'hb-capture' }, [input, add]));
    if (state.parked.length) {
        tasksSection.append(el('p', { class: 'hb-foot', text: `${ar(state.parked.length)} حاجات مركونة — بتظهر لما تفتحها` }));
        const parked = el('ul', { class: 'hb-tasks is-parked' });
        state.parked.forEach((task) => {
            const row = el('li', { class: 'hb-task' }, [el('span', { class: 'hb-task-body' }, [el('span', { class: 'hb-task-title', text: task.title })])]);
            row.append(el('button', { type: 'button', class: 'hb-ghost', text: 'هاتها النهاردة', onclick: () => pullToday(task) }));
            parked.append(row);
        });
        tasksSection.append(parked);
    }
    wrap.append(tasksSection);

    const habitsSection = el('section', {});
    habitsSection.append(el('p', { class: 'ws-label', text: 'عادات النهاردة' }));
    habitsSection.append(el('h2', { class: 'ws-h2', text: 'عادات النهاردة' }));
    const list = el('div', { class: 'hb-list' });
    state.habits.forEach((habit) => list.append(habitCard(habit)));
    habitsSection.append(list);
    wrap.append(habitsSection);
    return wrap;
}

function renderGate(message) {
    root.replaceChildren(el('div', { class: 'ws-gate' }, [
        el('h1', { class: 'ws-title', text: 'مساحتي' }),
        el('p', { class: 'ws-intro', text: 'النهاردة بس هي اللي قدامك. مهامك في مساحات، وعاداتك أقل حاجة، وملاحظاتك في حالها.' }),
        el('p', { class: 'ws-fact', text: message || 'ادخل بحسابك عشان بياناتك تتحفظ في مكانك.' }),
        el('button', {
            type: 'button', class: 'hb-main is-small', text: 'الدخول بجوجل',
            onclick: async () => {
                try { await signInWithPopup(auth, new GoogleAuthProvider()); }
                catch (error) { renderGate(`الدخول ما تمش: ${error.code || error.message}`); }
            },
        }),
    ]));
}

function render() {
    if (mode === 'cloud' && !state.uid) return;
    root.replaceChildren();
    root.append(el('header', {}, [
        el('h1', { class: 'ws-title', text: 'مساحتي' }),
        el('p', { class: 'ws-fact', text: arDate.format(state.today) }),
        el('p', { class: 'ws-intro', text: 'النهاردة بس هي اللي قدامك. مهامك في مساحات، وعاداتك أقل حاجة، وملاحظاتك في حالها.' }),
    ]));
    const tabs = [['today', 'النهاردة'], ['spaces', 'المساحات'], ['notes', 'ملاحظات'], ['music', 'موسيقى']];
    const nav = el('nav', { class: 'hb-tabs', 'aria-label': 'أقسام الصفحة' });
    tabs.forEach(([id, label]) => {
        nav.append(el('button', {
            type: 'button', class: `hb-tab${state.view === id ? ' is-current' : ''}`, text: label,
            onclick: async () => {
                state.view = id;
                if (id === 'spaces') { if (!stateExtra.projects.length) await loadProjects(); if (!state.habits.length) await loadToday(); }
                if (id === 'notes') await loadNotes();
                if (id === 'music') await loadPrefs();
                render();
            },
        }));
    });
    root.append(nav);
    if (state.view === 'spaces') root.append(renderSpaces());
    else if (state.view === 'notes') root.append(renderNotes());
    else if (state.view === 'music') root.append(renderMusic());
    else root.append(renderToday());
    if (state.notice) root.append(el('p', { class: 'ws-notice', text: state.notice }));
    const sync = el('div', { class: 'ws-sync' });
    if (mode === 'local') {
        sync.append(el('p', { class: 'ws-sync-note', text: 'بياناتك محفوظة على المتصفح ده بس. لو فعّلت المزامنة تبقى على حسابك وتفتحها من جهاز تاني.' }));
        sync.append(el('button', { type: 'button', class: 'hb-main is-small', text: 'زامن مع حسابك (جوجل)', onclick: signIn }));
    } else {
        sync.append(el('p', { class: 'ws-sync-note', text: 'متزامن مع حسابك على Firebase.' }));
        sync.append(el('button', { type: 'button', class: 'ws-signout', text: 'خروج من المزامنة', onclick: () => signOut(auth) }));
    }
    root.append(sync);
}

function signIn() {
    signInWithPopup(auth, new GoogleAuthProvider()).catch((error) => {
        const code = error.code || error.message || 'unknown';
        state.notice = code === 'auth/popup-blocked'
            ? 'المتصفح منع نافذة الدخول. جرّب تاني أو افتح الموقع في تاب لوحده.'
            : `الدخول ما تمش (${code}). بياناتك لسه محفوظة على المتصفح.`;
        render();
    });
}

// One-time upload of whatever is on this device into the signed-in account, then the
// device copy is cleared and the app reads from Firestore from then on.
async function uploadLocal() {
    const uid = state.uid;
    for (const p of local.projects) await setDoc(doc(db, 'users', uid, 'projects', p.id), { title: p.title || '', t: p.t || Date.now() });
    for (const h of local.habits) {
        await setDoc(doc(db, 'users', uid, 'habits', h.id), { title: h.title || '', min: h.min || '', cue: h.cue || '', project: h.project || '', t: h.t || Date.now() });
        const days = local.checks[h.id] || {};
        for (const [day, value] of Object.entries(days)) await setDoc(doc(db, 'users', uid, 'habits', h.id, 'checks', day), { v: value, t: Date.now() });
    }
    for (const t of local.tasks) await setDoc(doc(db, 'users', uid, 'tasks', t.id), { title: t.title || '', project: t.project || '', today: t.today ?? null, done: !!t.done, t: t.t || Date.now() });
    for (const g of local.goals) await setDoc(doc(db, 'users', uid, 'goals', g.id), { title: g.title || '', project: g.project || '', t: g.t || Date.now() });
    for (const n of local.notes) {
        await setDoc(doc(db, 'users', uid, 'notes', n.id), { title: n.title || '', t: n.t || Date.now() });
        if (n.body) await setDoc(doc(db, 'users', uid, 'notes', n.id, 'body', 'main'), { text: n.body });
    }
    if (local.playerPlaylistId) await setDoc(doc(db, 'users', uid), { playerPlaylistId: local.playerPlaylistId }, { merge: true });
    local = emptyLocal();
    writeLocal();
}

async function boot() {
    readLocal();
    mode = 'local';
    await loadToday();
    await loadProjects();
    await loadNotes();
    await loadPrefs();
    render();
}

setPersistence(auth, browserLocalPersistence).catch(() => {});
boot();
onAuthStateChanged(auth, async (user) => {
    if (!user) return; // no sign-in: the app already runs on the device copy
    try {
        mode = 'cloud';
        state.uid = user.uid;
        if (localHasData()) {
            await uploadLocal();
            state.notice = 'اترفع اللي كان على المتصفح على حسابك. بقيت متزامن.';
        }
        await Promise.all([loadToday(), loadPrefs()]);
        render();
    } catch (error) {
        mode = 'local';
        state.uid = null;
        state.notice = `مش قادر أوصل لحسابك (${error.code || error.message}). بياناتك لسه على المتصفح.`;
        await loadToday();
        render();
    }
});

/* ---------- spaces, goals, notes ---------- */
const stateExtra = { projects: [], goals: [], notes: [], openSpace: null, openNote: null, noteBody: '' };

async function loadProjects() {
    if (mode === 'local') { stateExtra.projects = local.projects.slice(); return; }
    const snap = await getDocs(query(col('projects'), limit(50)));
    stateExtra.projects = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function loadSpace(id) {
    if (mode === 'local') {
        stateExtra.tasks = local.tasks.filter((t) => !t.done && t.project === id);
        stateExtra.habits = local.habits.filter((h) => h.project === id);
        stateExtra.goals = local.goals.filter((g) => g.project === id);
        return;
    }
    const [tasksSnap, habitsSnap, goalsSnap] = await Promise.all([
        getDocs(query(col('tasks'), where('done', '==', false), limit(200))),
        getDocs(query(col('habits'), limit(60))),
        getDocs(query(col('goals'), limit(100))),
    ]);
    stateExtra.tasks = tasksSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((t) => t.project === id);
    stateExtra.habits = habitsSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((h) => h.project === id);
    stateExtra.goals = goalsSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((g) => g.project === id);
}

async function addHabit(title, min, cue, project) {
    const name = (title || '').trim();
    if (!name) return;
    if (mode === 'local') {
        local.habits.push({ id: localId(), title: name, min: (min || '').trim(), cue: (cue || '').trim(), project: project || '', t: Date.now() });
        writeLocal(); await loadToday(); render(); return;
    }
    await setDoc(doc(col('habits')), { title: name, min: (min || '').trim(), cue: (cue || '').trim(), project: project || '', t: Date.now() });
    await loadToday();
    render();
}

async function deleteHabit(id) {
    if (mode === 'local') {
        local.habits = local.habits.filter((h) => h.id !== id);
        delete local.checks[id];
        writeLocal(); await loadToday(); render(); return;
    }
    await deleteDoc(doc(db, 'users', state.uid, 'habits', id));
    await loadToday();
    render();
}

async function addProject(title) {
    const text = title.trim();
    if (!text) return;
    if (mode === 'local') {
        local.projects.push({ id: localId(), title: text, t: Date.now() });
        writeLocal(); await loadProjects(); render(); return;
    }
    await setDoc(doc(col('projects')), { title: text, t: Date.now() });
    await loadProjects();
    render();
}

async function addGoal(title, project) {
    const text = title.trim();
    if (!text) return;
    if (mode === 'local') {
        const goal = { id: localId(), title: text, project, t: Date.now() };
        local.goals.push(goal);
        (stateExtra.goals = stateExtra.goals || []).push(goal);
        writeLocal(); render(); return;
    }
    await setDoc(doc(col('goals')), { title: text, project, t: Date.now() });
    render();
}

async function loadNotes() {
    if (mode === 'local') { stateExtra.notes = local.notes.map((n) => ({ id: n.id, title: n.title, t: n.t })); return; }
    const snap = await getDocs(query(col('notes'), limit(50)));
    stateExtra.notes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function openNote(id) {
    stateExtra.openNote = id;
    if (mode === 'local') {
        const note = local.notes.find((n) => n.id === id);
        stateExtra.noteBody = note ? note.body || '' : '';
        render(); return;
    }
    const snap = await getDoc(doc(db, 'users', state.uid, 'notes', id, 'body', 'main'));
    stateExtra.noteBody = snap.exists() ? snap.data().text || '' : '';
    render();
}

async function saveNote(id, title, body) {
    if (mode === 'local') {
        const note = local.notes.find((n) => n.id === id);
        if (note) { note.title = title.trim() || 'بدون عنوان'; note.body = body; note.t = Date.now(); }
        writeLocal(); await loadNotes(); render(); return;
    }
    const noteRef = doc(db, 'users', state.uid, 'notes', id);
    await setDoc(noteRef, { title: title.trim() || 'بدون عنوان', t: Date.now() }, { merge: true });
    await setDoc(doc(db, 'users', state.uid, 'notes', id, 'body', 'main'), { text: body });
    await loadNotes();
    render();
}

async function addNote(title, body) {
    if (mode === 'local') {
        local.notes.push({ id: localId(), title: title.trim() || 'بدون عنوان', body: body || '', t: Date.now() });
        writeLocal(); await loadNotes(); render(); return;
    }
    const noteRef = doc(col('notes'));
    await setDoc(noteRef, { title: title.trim() || 'بدون عنوان', t: Date.now() });
    if (body.trim()) await setDoc(doc(db, 'users', state.uid, 'notes', noteRef.id, 'body', 'main'), { text: body });
    await loadNotes();
    render();
}

async function deleteNote(id) {
    if (mode === 'local') {
        local.notes = local.notes.filter((n) => n.id !== id);
        stateExtra.openNote = null;
        writeLocal(); await loadNotes(); render(); return;
    }
    await deleteDoc(doc(db, 'users', state.uid, 'notes', id, 'body', 'main')).catch(() => {});
    await deleteDoc(doc(db, 'users', self.uid ?? state.uid, 'notes', id)).catch(() => {});
    stateExtra.openNote = null;
    await loadNotes();
    render();
}

function renderSpaces() {
    const frag = document.createDocumentFragment();
    const space = stateExtra.openSpace;
    if (space) {
        const project = stateExtra.projects.find((p) => p.id === space);
        frag.append(el('button', { type: 'button', class: 'ws-signout', text: '‹ كل المساحات', onclick: () => { stateExtra.openSpace = null; render(); } }));
        frag.append(el('h2', { class: 'ws-h2', text: project ? project.title : 'مساحة' }));

        frag.append(el('p', { class: 'ws-label', text: 'المهام المفتوحة' }));
        const tasks = stateExtra.tasks || [];
        if (tasks.length) {
            const list = el('ul', { class: 'hb-tasks' });
            tasks.forEach((task) => list.append(taskRow(task)));
            frag.append(list);
        } else frag.append(el('p', { class: 'hb-line', text: 'مفيش مهام مفتوحة هنا.' }));
        const taskInput = el('input', { class: 'file-field', type: 'text', placeholder: 'حاجة تخص المساحة دي', 'aria-label': 'مهمة جديدة' });
        frag.append(el('div', { class: 'hb-capture' }, [taskInput, el('button', {
            type: 'button', class: 'hb-main is-small', text: 'ضيف',
            onclick: async () => { const v = taskInput.value; taskInput.value = ''; await captureInSpace(v, space); },
        })]));

        frag.append(el('p', { class: 'ws-label', text: 'الأهداف' }));
        const goals = stateExtra.goals || [];
        if (goals.length) {
            const list = el('ul', { class: 'hb-tasks' });
            goals.forEach((goal) => list.append(el('li', { class: 'hb-task' }, [el('span', { class: 'hb-task-body' }, [el('span', { class: 'hb-task-title', text: goal.title })])])));
            frag.append(list);
        } else frag.append(el('p', { class: 'hb-line', text: 'مفيش أهداف هنا لسه.' }));
        const goalInput = el('input', { class: 'file-field', type: 'text', placeholder: 'هدف، مش مهمة', 'aria-label': 'هدف جديد' });
        frag.append(el('div', { class: 'hb-capture' }, [goalInput, el('button', {
            type: 'button', class: 'hb-main is-small', text: 'ضيف',
            onclick: async () => { const v = goalInput.value; goalInput.value = ''; await addGoal(v, space); },
        })]));

        frag.append(el('p', { class: 'ws-label', text: 'عادات المساحة' }));
        const habits = stateExtra.habits || [];
        if (habits.length) {
            const list = el('ul', { class: 'hb-tasks' });
            habits.forEach((habit) => {
                const done = state.checks[habit.id] != null;
                const row = el('li', { class: 'hb-task' });
                row.append(el('button', {
                    type: 'button', class: `hb-task-check${done ? ' is-done' : ''}`, 'aria-label': `${habit.title}: ${done ? 'تم' : 'لسه'}`,
                    onclick: () => writeCheck(habit.id, done ? null : 1),
                }, [el('span')]));
                row.append(el('span', { class: 'hb-task-body' }, [
                    el('span', { class: 'hb-task-title', text: habit.title }),
                    habit.min ? el('span', { class: 'hb-task-project', text: `أقل حاجة: ${habit.min}` }) : null,
                ]));
                list.append(row);
            });
            frag.append(list);
        } else frag.append(el('p', { class: 'hb-line', text: 'مفيش عادات مربوطة بالمساحة دي.' }));
        return frag;
    }

    frag.append(el('h2', { class: 'ws-h2', text: 'المساحات' }));
    frag.append(el('p', { class: 'ws-intro', text: 'كل حاجة تحت مساحة: المحل، التطبيق، شخصي. المهمة بتروح لمساحتها، والعادة كمان.' }));
    const wrap = el('div', { class: 'hb-spaces' });
    stateExtra.projects.forEach((project) => {
        wrap.append(el('button', {
            type: 'button', class: 'hb-space',
            onclick: async () => { stateExtra.openSpace = project.id; await loadSpace(project.id); render(); },
        }, [el('span', { class: 'hb-space-title', text: project.title })]));
    });
    frag.append(wrap);
    const input = el('input', { class: 'file-field', type: 'text', placeholder: 'مثال: البيت', 'aria-label': 'مساحة جديدة' });
    frag.append(el('div', { class: 'hb-capture' }, [input, el('button', {
        type: 'button', class: 'hb-main is-small', text: 'ضيف',
        onclick: async () => { const v = input.value; input.value = ''; await addProject(v); },
    })]));

    frag.append(el('p', { class: 'ws-label', text: 'عاداتك' }));
    const habitList = el('ul', { class: 'hb-tasks' });
    state.habits.forEach((habit) => {
        const projectName = stateExtra.projects.find((p) => p.id === habit.project)?.title || 'بدون مساحة';
        const row = el('li', { class: 'hb-task' }, [
            el('span', { class: 'hb-task-body' }, [
                el('span', { class: 'hb-task-title', text: habit.title }),
                el('span', { class: 'hb-task-project', text: `${projectName}${habit.min ? ' · أقل حاجة: ' + habit.min : ''}` }),
            ]),
        ]);
        row.append(el('button', { type: 'button', class: 'hb-ghost is-quiet', text: 'احذف', onclick: () => deleteHabit(habit.id) }));
        habitList.append(row);
    });
    if (state.habits.length) frag.append(habitList);

    const hName = el('input', { class: 'file-field', type: 'text', placeholder: 'اسم العادة', 'aria-label': 'اسم العادة' });
    const hMin = el('input', { class: 'file-field', type: 'text', placeholder: 'أقل حاجة (مثال: صفحة واحدة)', 'aria-label': 'أقل حاجة' });
    const hCue = el('input', { class: 'file-field', type: 'text', placeholder: 'امتى وفين (مثال: بعد الفجر، على الترابيزة)', 'aria-label': 'امتى وفين' });
    const hProject = el('select', { class: 'file-field', 'aria-label': 'المساحة' });
    hProject.append(el('option', { value: '', text: 'بدون مساحة' }));
    stateExtra.projects.forEach((p) => hProject.append(el('option', { value: p.id, text: p.title })));
    frag.append(el('div', { class: 'hb-capture' }, [hName, hMin, hCue, hProject, el('button', {
        type: 'button', class: 'hb-main is-small', text: 'ضيف عادة',
        onclick: async () => {
            const n = hName.value, m = hMin.value, c = hCue.value, pr = hProject.value;
            hName.value = ''; hMin.value = ''; hCue.value = '';
            await addHabit(n, m, c, pr);
        },
    })]));
    return frag;
}

async function captureInSpace(title, project) {
    const text = (title || '').trim();
    if (!text) return;
    if (mode === 'local') {
        local.tasks.push({ id: localId(), title: text, project, today: null, done: false, t: Date.now() });
        writeLocal(); await loadSpace(project); render(); return;
    }
    await setDoc(doc(col('tasks')), { title: text, project, today: null, done: false, t: Date.now() });
    await loadSpace(project);
    render();
}

function renderNotes() {
    const frag = document.createDocumentFragment();
    if (stateExtra.openNote) {
        const note = stateExtra.notes.find((n) => n.id === stateExtra.openNote) || { id: stateExtra.openNote, title: '' };
        frag.append(el('button', { type: 'button', class: 'ws-signout', text: '‹ كل الملاحظات', onclick: () => { stateExtra.openNote = null; render(); } }));
        const titleInput = el('input', { class: 'file-field', type: 'text', value: note.title || '', 'aria-label': 'العنوان' });
        const bodyArea = el('textarea', { class: 'hb-note-body', rows: '12', 'aria-label': 'نص الملاحظة' });
        bodyArea.value = stateExtra.noteBody || '';
        frag.append(el('div', { class: 'hb-note-editor' }, [
            titleInput,
            bodyArea,
            el('div', { class: 'hb-edit-actions' }, [
                el('button', { type: 'button', class: 'hb-main is-small', text: 'حفظ', onclick: () => saveNote(note.id, titleInput.value, bodyArea.value) }),
                el('button', { type: 'button', class: 'hb-ghost is-quiet', text: 'احذف', onclick: () => deleteNote(note.id) }),
            ]),
        ]));
        return frag;
    }

    frag.append(el('h2', { class: 'ws-h2', text: 'ملاحظات' }));
    frag.append(el('p', { class: 'ws-intro', text: 'صفحات بتكتب فيها بحرية. عنوان ونص، وبس.' }));
    const list = el('ul', { class: 'hb-notes' });
    stateExtra.notes.forEach((note) => {
        list.append(el('li', {}, [el('button', {
            type: 'button', class: 'hb-note-row',
            onclick: () => openNote(note.id),
        }, [el('span', { class: 'hb-note-title', text: note.title || 'بدون عنوان' })])]));
    });
    frag.append(list);
    const titleInput = el('input', { class: 'file-field', type: 'text', placeholder: 'عنوان الملاحظة', 'aria-label': 'عنوان ملاحظة جديدة' });
    const bodyArea = el('textarea', { class: 'hb-note-body', rows: '6', 'aria-label': 'نص ملاحظة جديدة' });
    frag.append(el('div', { class: 'hb-note-editor' }, [
        titleInput, bodyArea,
        el('div', { class: 'hb-edit-actions' }, [el('button', {
            type: 'button', class: 'hb-main is-small', text: 'احفظ الملاحظة',
            onclick: async () => { await addNote(titleInput.value, bodyArea.value); },
        })]),
    ]));
    return frag;
}
