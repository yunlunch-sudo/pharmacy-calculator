/**
 * 일반약 판매 기록 (비상용) — 알리미팜 포스가 안 될 때 판매를 적어 두고, 복구 후 포스에 옮긴다.
 * 모든 자료는 이 PC의 브라우저(IndexedDB)에만 저장한다. 서버로 보내지 않는다.
 * 여러 PC는 «합치기 파일»(JSON)로 합친다: 판매 id 기준이라 같은 파일을 두 번 넣어도 겹치지 않는다.
 */
const PAY_METHODS = ['카드', '현금', '기타'];
const DB_NAME = 'yoonSales';

function openSalesDb() {
    return new Promise((res, rej) => {
        const r = indexedDB.open(DB_NAME, 1);
        r.onupgradeneeded = () => {
            r.result.createObjectStore('products', { keyPath: 'key' });
            r.result.createObjectStore('sales', { keyPath: 'id' });
        };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
    });
}
let salesDbPromise = null;
const salesDb = () => (salesDbPromise = salesDbPromise || openSalesDb());

async function dbAll(store) {
    const db = await salesDb();
    return new Promise((res, rej) => {
        const r = db.transaction(store).objectStore(store).getAll();
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
    });
}
// 한 트랜잭션으로 저장 — 다 되거나 전혀 안 되거나
async function dbPut(store, rows, clearFirst) {
    const db = await salesDb();
    return new Promise((res, rej) => {
        const tx = db.transaction(store, 'readwrite');
        const os = tx.objectStore(store);
        if (clearFirst) os.clear();
        rows.forEach(r => os.put(JSON.parse(JSON.stringify(r))));
        tx.oncomplete = () => res();
        tx.onerror = tx.onabort = () => rej(tx.error);
    });
}

// ── 공용 약 목록 (data/otc_products.json) — 모든 PC가 같은 목록을 쓴다 ──
// 앱과 저장소가 공개라서 목록은 비밀번호로 암호화해 둔다 (PBKDF2-SHA256 → AES-256-GCM).
// 파일: { version, salt, iter, iv, data }  풀면: [[바코드, 이름, 규격, 판매가], ...]. 파일이 없으면 null.
const KDF_ITER = 600000;
const MIN_PASSWORD = 10;
const toB64 = buf => { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s); };
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function deriveKey(password, salt, iter) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    return toB64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(salt), iterations: iter }, base, 256));
}
const aesKey = k => crypto.subtle.importKey('raw', fromB64(k), 'AES-GCM', false, ['encrypt', 'decrypt']);
// 비밀번호가 틀리면 예외가 난다
async function decryptCatalog(c, key) {
    const buf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(c.iv) }, await aesKey(key), fromB64(c.data));
    return JSON.parse(new TextDecoder().decode(buf));
}
// 지금 배포된 목록과 비밀번호가 같으면 salt를 그대로 써서, 다른 PC에서 다시 묻지 않게 한다
async function encryptCatalog(products, password, current, version) {
    let salt = null, iter = KDF_ITER, key = null;
    if (current) {
        const k = await deriveKey(password, current.salt, current.iter);
        try { await decryptCatalog(current, k); salt = current.salt; iter = current.iter; key = k; } catch (e) { /* 비밀번호를 바꾸는 경우 */ }
    }
    if (!key) { salt = toB64(crypto.getRandomValues(new Uint8Array(16))); key = await deriveKey(password, salt, iter); }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const rows = products.map(p => [p.barcode, p.name, p.spec || '', p.price]);
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(key), new TextEncoder().encode(JSON.stringify(rows)));
    return { version, salt, iter, iv: toB64(iv), data: toB64(data) };
}
async function fetchCatalog() {
    try {
        const r = await fetch('data/otc_products.json', { cache: 'no-cache' });
        if (!r.ok) return null;
        const c = await r.json();
        return c && c.version && c.salt && c.iter && c.iv && c.data ? c : null;
    } catch (e) { return null; }
}
// 공용 목록으로 통일하되, 이 PC에서 «목록에 없는 약»으로 직접 등록한 것(local)은 남긴다
function unifyProducts(rows, mine) {
    const map = new Map();
    for (const [barcode, name, spec, price] of rows) {
        const key = productKey(barcode, name + (spec ? ' ' + spec : ''));
        map.set(key, { key, barcode, name, spec, price });
    }
    mine.filter(p => p.local && !map.has(p.key)).forEach(p => map.set(p.key, p));
    return [...map.values()];
}

const pad2 = n => String(n).padStart(2, '0');
const dateKeyOf = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const timeOf = d => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const newId = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
const productKey = (barcode, name) => barcode ? 'b:' + barcode : 'n:' + name;
const squash = s => String(s || '').toLowerCase().replace(/\s+/g, '');

function parseWon(v) {
    if (typeof v === 'number') return isFinite(v) ? Math.round(v) : null;
    const s = String(v == null ? '' : v).replace(/[^0-9.\-]/g, '');
    if (!s || isNaN(Number(s))) return null;
    return Math.round(Number(s));
}
// 엑셀에서 8.80E+12 로 뭉개진 바코드는 되살릴 수 없으므로 bad 로 알린다
function parseBarcode(v) {
    if (v == null || v === '') return { code: '' };
    if (typeof v === 'number') return { code: Number.isInteger(v) ? String(v) : '' };
    const s = String(v).trim();
    if (/^\d(\.\d+)?e\+?\d+$/i.test(s)) return { code: '', bad: true };
    return { code: s.replace(/[\s\-']/g, '') };
}

const HEADER_GUESS = {
    barcode: [/바코드|barcode|ean/i, /상품코드|제품코드|약품코드|품목코드/],
    name: [/상품명|제품명|약품명|품목명|품명/, /이름|명칭/],
    price: [/판매단?가|판매가격|판매금액|판가/, /소비자가?|소매가/, /^단가$|^가격$|price/i],
    spec: [/규격|포장|용량/],
};
function guessColumns(headers) {
    const out = {};
    for (const f in HEADER_GUESS) {
        out[f] = -1;
        for (const re of HEADER_GUESS[f]) {
            const i = headers.findIndex(h => re.test(String(h || '').replace(/\s/g, '')));
            if (i >= 0) { out[f] = i; break; }
        }
    }
    return out;
}
// 제목 줄 찾기: 위 30줄 중 약 이름·바코드·가격 제목이 가장 많이 맞는 줄
function findHeaderRow(rows) {
    let best = 0, score = -1;
    rows.slice(0, 30).forEach((r, i) => {
        const g = guessColumns(Array.from(r || []));
        const n = ['barcode', 'name', 'price'].filter(f => g[f] >= 0).length;
        if (n > score) { best = i; score = n; }
    });
    return best;
}
function rowsToProducts(rows, headerRow, col) {
    const map = new Map();
    let skipped = 0, badBarcode = 0, duplicated = 0;
    for (const r of rows.slice(headerRow + 1)) {
        if (!r || !r.some(c => c != null && c !== '')) continue;
        const name = String(r[col.name] == null ? '' : r[col.name]).trim();
        const price = parseWon(r[col.price]);
        if (!name || price == null || price < 0) { skipped++; continue; }
        const bc = col.barcode >= 0 ? parseBarcode(r[col.barcode]) : { code: '' };
        if (bc.bad) badBarcode++;
        const spec = col.spec >= 0 && r[col.spec] != null ? String(r[col.spec]).trim() : '';
        const key = productKey(bc.code, name + (spec ? ' ' + spec : ''));
        if (map.has(key)) duplicated++;
        map.set(key, { key, barcode: bc.code, name, spec, price });
    }
    return { products: [...map.values()], skipped, badBarcode, duplicated };
}

function cleanSale(s) {
    if (!s || typeof s.id !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.date) || !Array.isArray(s.items) || !s.items.length) return null;
    const items = s.items.map(i => ({
        barcode: String(i.barcode || ''), name: String(i.name || ''), spec: String(i.spec || ''),
        price: Number(i.price), qty: Number(i.qty),
    }));
    if (items.some(i => !i.name || !isFinite(i.price) || !(i.qty > 0))) return null;
    return {
        id: s.id, date: s.date, time: String(s.time || ''), device: String(s.device || ''),
        pay: PAY_METHODS.includes(s.pay) ? s.pay : '기타', memo: String(s.memo || ''), items,
        total: items.reduce((a, i) => a + i.price * i.qty, 0),
        voided: !!s.voided, posted: !!s.posted, updatedAt: Number(s.updatedAt) || 0,
    };
}
// 같은 판매: 나중에 고친 쪽을 따르되, 한 번 취소된 판매는 되살아나지 않는다
function mergeSales(mine, theirs) {
    const map = new Map(mine.map(s => [s.id, s]));
    const changed = [];
    let added = 0;
    for (const t of theirs) {
        const m = map.get(t.id);
        if (!m) { map.set(t.id, t); changed.push(t); added++; continue; }
        const newer = t.updatedAt > m.updatedAt ? t : m;
        const merged = { ...newer, voided: m.voided || t.voided };
        if (JSON.stringify(merged) !== JSON.stringify(m)) { map.set(t.id, merged); changed.push(merged); }
    }
    return { changed, added };
}

function downloadBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function salesApp() {
    const today = dateKeyOf(new Date());
    return {
        tab: 'sell', ready: false, error: '',
        products: [], sales: [], byBarcode: new Map(), catalogVersion: '',
        locked: false, unlockPw: '', unlockMsg: '', newPw: '', newPw2: '', busy: false,
        device: localStorage.getItem('salesDevice') || '',
        query: '', active: 0,
        cart: [], memo: '', msg: '', saving: false,
        form: null,               // 새 약 등록 { barcode, name, price }
        from: today, to: today, lastToday: today,
        imp: null, impReplace: false, settingMsg: '',
        PAY_METHODS,

        async init() {
            try {
                await this.reload();
                await this.syncCatalog();
                this.cart = JSON.parse(localStorage.getItem('salesCart') || '[]');
            } catch (e) {
                this.error = '이 브라우저에 저장할 수 없습니다. 시크릿 창이 아닌지 확인해 주세요. (' + (e && e.message) + ')';
                return;
            }
            this.$watch('cart', v => localStorage.setItem('salesCart', JSON.stringify(v)));
            this.$watch('device', v => localStorage.setItem('salesDevice', v.trim()));
            this.$watch('query', () => { this.active = 0; });
            if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
            document.addEventListener('visibilitychange', () => { if (!document.hidden) this.reload().then(() => this.syncCatalog()).catch(() => {}); });
            if (!this.products.length && !this.locked) this.tab = 'setting';
            this.ready = true;
            this.focusScan();
        },
        async syncCatalog() {
            const c = await fetchCatalog();
            if (!c) { this.catalogVersion = this.products.length ? localStorage.getItem('salesCatalog') || '' : ''; return; }
            if (localStorage.getItem('salesCatalog') !== c.version || !this.products.length) {
                const key = localStorage.getItem('salesKey');
                let rows = null;
                if (key) { try { rows = await decryptCatalog(c, key); } catch (e) { /* 비밀번호가 바뀜 */ } }
                if (!rows) { this.locked = true; return; }
                await this.applyCatalog(c, rows);
            }
            this.locked = false;
            this.catalogVersion = c.version;
        },
        async applyCatalog(c, rows) {
            await dbPut('products', unifyProducts(rows, this.products), true);
            localStorage.setItem('salesCatalog', c.version);
            this.setProducts(await dbAll('products'));
        },
        async unlock() {
            if (this.busy) return;
            this.busy = true;
            this.unlockMsg = '확인하는 중입니다…';
            const c = await fetchCatalog();
            if (!c) this.unlockMsg = '⚠ 약 목록을 받지 못했습니다. 인터넷 연결을 확인해 주세요.';
            else {
                try {
                    const key = await deriveKey(this.unlockPw, c.salt, c.iter);
                    const rows = await decryptCatalog(c, key).catch(() => null);
                    if (!rows) this.unlockMsg = '⚠ 비밀번호가 맞지 않습니다.';
                    else {
                        await this.applyCatalog(c, rows);
                        localStorage.setItem('salesKey', key);
                        this.catalogVersion = c.version;
                        this.locked = false;
                        this.unlockPw = this.unlockMsg = '';
                        this.focusScan();
                    }
                } catch (e) { this.unlockMsg = '⚠ 저장하지 못했습니다: ' + (e && e.message); }
            }
            this.busy = false;
        },
        // 관리용: 이 PC의 약 목록을 잠근 파일로 만든다 → 저장소의 web/data/otc_products.json 으로 배포
        async makeCatalog() {
            if (this.busy) return;
            if (this.newPw.length < MIN_PASSWORD) { this.settingMsg = `⚠ 비밀번호는 ${MIN_PASSWORD}자 이상으로 정해 주세요`; return; }
            if (this.newPw !== this.newPw2) { this.settingMsg = '⚠ 두 비밀번호가 서로 다릅니다'; return; }
            this.busy = true;
            try {
                const d = new Date();
                const file = await encryptCatalog(this.products, this.newPw, await fetchCatalog(), `${dateKeyOf(d)} ${timeOf(d)}`);
                downloadBlob(new Blob([JSON.stringify(file)], { type: 'application/json' }), 'otc_products.json');
                this.settingMsg = `✔ 약 ${this.products.length.toLocaleString()}개를 잠근 파일(otc_products.json)로 저장했습니다`;
                this.newPw = this.newPw2 = '';
            } catch (e) { this.settingMsg = '⚠ 만들지 못했습니다: ' + (e && e.message); }
            this.busy = false;
        },
        async reload() {
            const [p, s] = await Promise.all([dbAll('products'), dbAll('sales')]);
            this.setProducts(p);
            this.sales = s;
            const t = dateKeyOf(new Date());
            if (t !== this.lastToday) {           // 자정이 지나면 «오늘» 보기도 따라간다
                if (this.from === this.lastToday && this.to === this.lastToday) this.from = this.to = t;
                this.lastToday = t;
            }
        },
        setProducts(p) {
            this.products = p;
            this.byBarcode = new Map(p.filter(x => x.barcode).map(x => [x.barcode, x]));
        },
        go(tab) {
            this.tab = tab;
            this.msg = '';
            this.reload().catch(() => {});
            if (tab === 'sell') this.focusScan();
        },
        focusScan() { this.$nextTick(() => { if (this.tab === 'sell' && this.$refs.scan) this.$refs.scan.focus(); }); },
        won(n) { return (Number(n) || 0).toLocaleString() + '원'; },

        // ── 판매 ──
        get suggestions() {
            const q = squash(this.query);
            if (!q || /^\d{7,}$/.test(q)) return [];
            const starts = [], has = [];
            for (const p of this.products) {
                const n = squash(p.name);
                if (n.startsWith(q)) starts.push(p);
                else if (n.includes(q)) has.push(p);
                if (starts.length >= 12) break;
            }
            return starts.concat(has).slice(0, 12);
        },
        enter() {
            const raw = this.query.trim();
            if (!raw) return;
            const hit = this.byBarcode.get(raw.replace(/[\s\-]/g, ''));
            if (hit) return this.add(hit);
            const list = this.suggestions;
            if (list.length) return this.add(list[Math.min(this.active, list.length - 1)]);
            this.openForm(raw);
        },
        openForm(raw) {
            const isCode = /^\d{7,}$/.test(raw);
            this.form = { barcode: isCode ? raw : '', name: isCode ? '' : raw, price: '' };
            this.query = '';
            this.$nextTick(() => (isCode ? this.$refs.formName : this.$refs.formPrice).focus());
        },
        async saveForm() {
            const name = this.form.name.trim(), price = parseWon(this.form.price);
            if (!name || !(price > 0)) { alert('약 이름과 판매가격을 넣어 주세요.'); return; }
            const barcode = parseBarcode(this.form.barcode).code;
            const p = { key: productKey(barcode, name), barcode, name, spec: '', price, local: true };
            try { await dbPut('products', [p]); } catch (e) { alert('저장하지 못했습니다: ' + e.message); return; }
            this.setProducts(this.products.filter(x => x.key !== p.key).concat(p));
            this.form = null;
            this.add(p);
        },
        add(p) {
            const line = this.cart.find(c => c.key === p.key);
            if (line) line.qty = (Number(line.qty) || 0) + 1;
            else this.cart.push({ key: p.key, barcode: p.barcode, name: p.name, spec: p.spec || '', price: p.price, qty: 1 });
            this.query = '';
            this.msg = '';
            this.focusScan();
        },
        step(line, n) { line.qty = Math.max(1, (Number(line.qty) || 0) + n); this.focusScan(); },
        remove(i) { this.cart.splice(i, 1); this.focusScan(); },
        lineTotal(c) { return (Number(c.price) || 0) * (Number(c.qty) || 0); },
        get cartTotal() { return this.cart.reduce((a, c) => a + this.lineTotal(c), 0); },
        async complete(pay) {
            if (this.saving || !this.cart.length) return;
            const bad = this.cart.find(c => !Number.isInteger(Number(c.qty)) || Number(c.qty) < 1
                                         || c.price === '' || !Number.isInteger(Number(c.price)) || Number(c.price) < 0);
            if (bad) { alert(`«${bad.name}»의 가격과 수량을 확인해 주세요.`); return; }
            const free = this.cart.find(c => Number(c.price) === 0);
            if (free && !confirm(`«${free.name}»의 가격이 0원입니다. 이대로 기록할까요?`)) return;
            this.saving = true;
            const now = new Date();
            const sale = cleanSale({
                id: newId(), date: dateKeyOf(now), time: timeOf(now), device: this.device.trim(), pay, memo: this.memo.trim(),
                items: this.cart, updatedAt: now.getTime(),
            });
            try {
                await dbPut('sales', [sale]);
                this.sales.push(sale);
                this.cart = []; this.memo = '';
                this.msg = `✔ ${sale.time} ${pay} ${this.won(sale.total)} 기록했습니다`;
            } catch (e) {
                alert('저장하지 못했습니다. 판매 목록은 그대로 있으니 다시 눌러 주세요.\n' + (e && e.message));
            }
            this.saving = false;
            this.focusScan();
        },

        // ── 내역 ──
        get listed() {
            return this.sales.filter(s => s.date >= this.from && s.date <= this.to)
                .sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time) || (b.id > a.id ? 1 : -1));
        },
        get valid() { return this.listed.filter(s => !s.voided); },
        get total() { return this.valid.reduce((a, s) => a + s.total, 0); },
        payTotal(m) { return this.valid.filter(s => s.pay === m).reduce((a, s) => a + s.total, 0); },
        get unposted() { return this.valid.filter(s => !s.posted).length; },
        get itemSummary() {
            const map = new Map();
            for (const s of this.valid) for (const i of s.items) {
                const k = productKey(i.barcode, i.name + i.spec) + '|' + i.price;
                const r = map.get(k) || { k, barcode: i.barcode, name: i.name, spec: i.spec, price: i.price, qty: 0 };
                r.qty += i.qty;
                map.set(k, r);
            }
            return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
        },
        async patch(sale, change) {
            const next = { ...sale, ...change, updatedAt: Date.now() };
            try { await dbPut('sales', [next]); } catch (e) { alert('저장하지 못했습니다: ' + e.message); return; }
            this.sales = this.sales.map(s => s.id === sale.id ? next : s);
        },
        voidSale(s) {
            if (confirm(`${s.time} ${this.won(s.total)} 판매를 취소할까요?\n기록은 남고 합계에서 빠집니다. 되돌릴 수 없습니다.`)) this.patch(s, { voided: true });
        },
        exportExcel() {
            const rows = [['날짜', '시간', 'PC', '결제', '바코드', '약 이름', '규격', '판매가', '수량', '금액', '상태', '포스에 옮김', '메모']];
            for (const s of [...this.listed].reverse()) for (const i of s.items) {
                rows.push([s.date, s.time, s.device, s.pay, i.barcode, i.name, i.spec, i.price, i.qty, i.price * i.qty,
                           s.voided ? '취소' : '', s.posted ? 'O' : '', s.memo]);
            }
            const sum = [['바코드', '약 이름', '규격', '판매가', '수량', '금액']];
            this.itemSummary.forEach(r => sum.push([r.barcode, r.name, r.spec, r.price, r.qty, r.price * r.qty]));
            sum.push([], ['', '합계', '', '', '', this.total]);
            PAY_METHODS.forEach(m => sum.push(['', m, '', '', '', this.payTotal(m)]));
            const wb = XLSX.utils.book_new();
            const a = XLSX.utils.aoa_to_sheet(rows), b = XLSX.utils.aoa_to_sheet(sum);
            a['!cols'] = [11, 7, 10, 7, 16, 28, 10, 9, 6, 10, 6, 11, 20].map(wch => ({ wch }));
            b['!cols'] = [16, 28, 10, 9, 6, 10].map(wch => ({ wch }));
            XLSX.utils.book_append_sheet(wb, b, '품목별 합계');
            XLSX.utils.book_append_sheet(wb, a, '판매 내역');
            XLSX.writeFile(wb, `일반약판매_${this.from}${this.to !== this.from ? '~' + this.to : ''}.xlsx`);
        },

        // ── 약 목록 올리기 ──
        async pickList(ev) {
            const file = ev.target.files[0];
            ev.target.value = '';
            if (!file) return;
            this.settingMsg = '';
            try {
                const buf = await file.arrayBuffer();
                let wb;
                if (/\.(csv|txt)$/i.test(file.name)) {
                    let text;
                    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
                    catch (e) { text = new TextDecoder('euc-kr').decode(buf); }
                    wb = XLSX.read(text, { type: 'string', raw: true });
                } else wb = XLSX.read(buf, { type: 'array' });
                const sheets = wb.SheetNames.map(n => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }));
                const rows = sheets.sort((a, b) => b.length - a.length)[0] || [];
                if (rows.length < 2) throw new Error('내용이 있는 표를 찾지 못했습니다');
                const headerRow = findHeaderRow(rows);
                const width = Math.max(...rows.slice(0, 50).map(r => r.length));
                const headers = Array.from({ length: width }, (_, i) => String(rows[headerRow][i] == null ? '' : rows[headerRow][i]).trim() || `${i + 1}번째 칸`);
                const col = guessColumns(headers);
                this.imp = { file: file.name, headerRow, headers, barcode: String(col.barcode), name: String(col.name), price: String(col.price), spec: String(col.spec) };
                this._rows = rows;
            } catch (e) { this.settingMsg = '⚠ 파일을 읽지 못했습니다: ' + (e && e.message); }
        },
        get impResult() {
            if (!this.imp || this.imp.name === '-1' || this.imp.price === '-1') return null;
            const c = {};
            ['barcode', 'name', 'price', 'spec'].forEach(f => { c[f] = Number(this.imp[f]); });
            return rowsToProducts(this._rows, this.imp.headerRow, c);
        },
        async applyList() {
            const r = this.impResult;
            if (!r || !r.products.length) return;
            try { await dbPut('products', r.products, this.impReplace); } catch (e) { this.settingMsg = '⚠ 저장하지 못했습니다: ' + e.message; return; }
            this.imp = null;
            this._rows = null;
            await this.reload();
            this.settingMsg = `✔ ${r.products.length.toLocaleString()}개를 저장했습니다. 지금 등록된 약: ${this.products.length.toLocaleString()}개`;
        },

        // ── 여러 PC 합치기 ──
        exportMerge() {
            const data = { type: 'yoon-sales', version: 1, device: this.device, savedAt: new Date().toISOString(), products: this.products, sales: this.sales };
            const tag = (this.device || 'PC').replace(/[^0-9A-Za-z가-힣_-]/g, '');
            const d = new Date();
            downloadBlob(new Blob([JSON.stringify(data)], { type: 'application/json' }), `판매합치기_${tag}_${dateKeyOf(d)}_${timeOf(d).replace(':', '')}.json`);
        },
        async importMerge(ev) {
            const file = ev.target.files[0];
            ev.target.value = '';
            if (!file) return;
            try {
                const data = JSON.parse(await file.text());
                if (data.type !== 'yoon-sales' || !Array.isArray(data.sales) || !Array.isArray(data.products)) throw new Error('판매 합치기 파일이 아닙니다');
                await this.reload();
                const sales = data.sales.map(cleanSale).filter(Boolean);
                const { changed, added } = mergeSales(this.sales, sales);
                const have = new Set(this.products.map(p => p.key));
                const fresh = data.products.filter(p => p && (p.local || !this.catalogVersion) && p.name && p.price >= 0 && !have.has(productKey(p.barcode, p.name)) && !have.has(p.key))
                    .map(p => ({ key: String(p.key), barcode: String(p.barcode || ''), name: String(p.name), spec: String(p.spec || ''), price: Number(p.price), local: !!p.local }));
                await dbPut('sales', changed);
                await dbPut('products', fresh);
                await this.reload();
                const bad = data.sales.length - sales.length;
                this.settingMsg = `✔ «${data.device || '이름 없는 PC'}» 파일: 새 판매 ${added}건, 바뀐 판매 ${changed.length - added}건, 새 약 ${fresh.length}개를 합쳤습니다`
                    + (bad ? ` (⚠ 읽을 수 없는 판매 ${bad}건 제외)` : '');
            } catch (e) { this.settingMsg = '⚠ 합치지 못했습니다: ' + (e && e.message); }
        },
    };
}
