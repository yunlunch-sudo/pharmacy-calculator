/**
 * 처방전 계산기 메인 앱 (Alpine.js)
 */

// 약품 DB (drug_db.js에서 로드, 오프라인 지원)
let DRUG_DB = (typeof DRUG_DB_DATA !== 'undefined') ? DRUG_DB_DATA : [];

// 📷 처방전 OCR 백엔드 주소 (Render 배포)
const OCR_API_URL = 'https://prescription-ocr-uj3z.onrender.com';

// 달빛 협약 병원 — 베스트아이들병원(요양기관기호 31211283)만 달빛 적용.
// 다른 병원 처방전은 달빛 무조건 미적용.
const MOONLIGHT_HOSPITAL_CODES = ['31211283'];
const MOONLIGHT_HOSPITAL_NAMES = ['베스트아이들'];

// 약품코드를 9자리로 정규화 (DB에 앞 0 빠진 8자리 코드 호환)
function normCode(c) {
    const s = String(c || '').replace(/\D/g, '');
    if (!s) return '';
    return s.length < 9 ? s.padStart(9, '0') : s.slice(-9);
}

// 내 약국 개인 약품DB (localStorage) — 신규/누락 약품을 사용자가 한 번 입력하면 누적 학습
function loadLocalDrugDb() {
    let db;
    try { db = JSON.parse(localStorage.getItem('localDrugDb') || '{}'); }
    catch (e) { return {}; }
    // PC에 저장된 옛 약가가 심평원 새 약가를 가리지 않게, 보험약은 내장 목록 약가를 쓴다.
    // 단, 지금 목록을 쓰는 동안 직접 고친 약가(priceListVersion)는 존중한다 — 목록이 바뀌면 다시 목록 약가.
    for (const d of Object.values(db)) {
        if (d.coverageType !== 'insured' || d.priceListVersion === priceListVersion()) continue;
        const p = officialPrices().get(d.code);
        if (p) d.price = p;
    }
    return db;
}
function priceListVersion() {
    return typeof HIRA_DB_VERSION === 'undefined' ? '' : HIRA_DB_VERSION;
}
let _OFFICIAL_PRICES = null;
function officialPrices() {
    if (!_OFFICIAL_PRICES) _OFFICIAL_PRICES = new Map(typeof HIRA_DB_DATA === 'undefined' ? [] : HIRA_DB_DATA.map(r => [r[0], r[2]]));
    return _OFFICIAL_PRICES;
}
function saveLocalDrugDb(db) {
    try { localStorage.setItem('localDrugDb', JSON.stringify(db)); } catch (e) {}
}
function rememberDrug(row, priceEdited) {
    const code = normCode(row.code);
    if (!code || !row.name) return;
    const db = loadLocalDrugDb();
    const prev = db[code] || {};
    db[code] = {
        code: code,
        name: row.name,
        price: Number(row.unitPrice) || prev.price || 0,
        coverageType: row.coverageType || prev.coverageType || 'insured',
        isIncentive: !!row.isIncentive,
        priceListVersion: priceEdited ? priceListVersion() : prev.priceListVersion,
        updatedAt: Date.now()
    };
    saveLocalDrugDb(db);
}
// 키 호환 lookup: 정규화 코드 → 원본 코드 순으로 fallback
function lsGet(prefix, code) {
    if (!code) return null;
    const n = normCode(code);
    return localStorage.getItem(prefix + n) || localStorage.getItem(prefix + code);
}

// 초성 매핑
const CHOSUNG = [
    'ㄱ','ㄲ','ㄴ','ㄷ','ㄸ','ㄹ','ㅁ','ㅂ','ㅃ','ㅅ',
    'ㅆ','ㅇ','ㅈ','ㅉ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'
];

function getChosung(str) {
    let result = '';
    for (const ch of str) {
        const code = ch.charCodeAt(0) - 0xAC00;
        if (code >= 0 && code <= 11171) {
            result += CHOSUNG[Math.floor(code / 588)];
        } else {
            result += ch;
        }
    }
    return result;
}

function isAllChosung(str) {
    return /^[ㄱ-ㅎ]+$/.test(str);
}

// 심평원 전체 급여목록(drug_db_hira.js, 앱에 내장) — 서버 없이 즉시 검색. 기본DB에 없는 약만, 처음 쓸 때 한 번 만든다
let _HIRA_EXTRA = null;
function hiraExtra() {
    if (_HIRA_EXTRA) return _HIRA_EXTRA;
    if (typeof HIRA_DB_DATA === 'undefined') return (_HIRA_EXTRA = []);
    const own = new Set(DRUG_DB.map(d => normCode(d.code)));
    _HIRA_EXTRA = HIRA_DB_DATA
        .filter(r => !own.has(r[0]))
        .map(r => ({ code: r[0], name: r[1], price: r[2], route: r[3], ingr: r[4] || '',
                     note: '', searchName: r[1].toLowerCase(), _hira: true,
                     _base: r[1].split(/[(_]/)[0].length }));   // 정렬용: 괄호 속 성분·규격 뺀 이름 길이
    return _HIRA_EXTRA;
}

// 보험코드가 정확히 일치하는 약: 개인DB → 기본DB → 전체 급여목록 (8자리는 앞에 0을 붙여 본다)
function findByCode(code) {
    const c = normCode(code);
    if (!c) return null;
    const local = loadLocalDrugDb()[c];
    if (local && local.name) return local;
    return DRUG_DB.find(d => normCode(d.code) === c) || hiraExtra().find(d => d.code === c) || null;
}

function _searchHira(query) {
    const q = query.toLowerCase();
    const isNum = /^\d+$/.test(query), isCho = isAllChosung(query);
    if (isNum ? query.length < 4 : query.length < 2) return [];   // 한두 글자로 2만 건을 훑지 않게
    const out = hiraExtra().filter(d => {
        if (isNum) return d.code.includes(query);
        if (isCho) { if (d._cho === undefined) d._cho = getChosung(d.name); return d._cho.includes(query); }
        return d.searchName.includes(q) || (d.ingr && d.ingr.toLowerCase().includes(q));
    });
    // 이름이 검색어로 시작하는 약 → 이름 짧은 약 순 (리피토 → 리피토정이 리피토플러스정보다 먼저)
    const starts = d => (d.searchName.startsWith(q) || (d._cho !== undefined && d._cho.startsWith(query))) ? 0 : 1;
    out.sort((a, b) => starts(a) - starts(b) || a._base - b._base || (a.name < b.name ? -1 : 1));
    return out;
}

function searchDrugs(query) {
    if (!query || query.length < 1) return [];
    const q = query.toLowerCase();

    // 개인DB + 기본DB 합치기 (개인DB 우선, 코드 정규화 기준 중복 제거)
    const local = Object.values(loadLocalDrugDb()).map(d => ({
        ...d, _local: true, searchName: (d.name || '').toLowerCase()
    }));
    const seen = new Set(local.map(d => normCode(d.code)));
    const merged = local.concat(DRUG_DB.filter(d => !seen.has(normCode(d.code))));

    let results;
    if (/^\d+$/.test(query)) {
        // 숫자만 입력 → 보험코드 검색 (정규화 매칭 + 부분일치)
        const qn = normCode(query);
        results = merged.filter(d => normCode(d.code) === qn || (d.code || '').includes(query));
    } else if (isAllChosung(query)) {
        // 초성 검색
        results = merged.filter(d => getChosung(d.name).includes(query));
    } else {
        results = merged.filter(d =>
            d.name.toLowerCase().includes(q) ||
            (d.searchName || '').toString().includes(q)
        );
    }
    results = results.slice(0, 20);
    // 모자라면 앱에 내장된 전체 급여목록에서 채운다
    if (results.length < 20) {
        const have = new Set(results.map(d => normCode(d.code)));
        results = results.concat(_searchHira(query).filter(d => !have.has(d.code)).slice(0, 20 - results.length));
    }
    return results;
}

// 약품명 기반 자동 분류
const TOPICAL_KEYWORDS = ['크림', '연고', '로션', '로오션', '점안', '점이', '점비', '패치', '패취', '좌약', '좌제', '외용', '스프레이', '분무', '안연고', '엘립타', '할러', '디스커스', '레스피맷', '핸디헬러', '흡입', '네뷸', '가글', '함수'];
// '겔'은 외용 겔(페리톡겔 등)과 먹는 제산제(알마겔정·포타겔현탁액·겔포스 등)가 충돌 → 내복약 제형이 없을 때만 외용으로 판정
const TOPICAL_GEL_KEYWORD = '겔';
const ORAL_FORM_KEYWORDS = ['정', '캡슐', '시럽', '현탁액', '과립', '세립', '드롭스', '경구', '트로키', '환'];
// 자가투여주사 (환자가 직접 놓는 펜·프리필드·카트리지·성장호르몬·인슐린·GLP-1 등) → 외용제와 동일하게 F(16.20점) 적용
const SELF_INJECTION_KEYWORDS = [
    '펜주', '프리필드', '카트리지주', '자가투여', '자가주사',
    '인슐린', '란투스', '노보래피드', '휴물린', '휴마로그', '레버미어', '트레시바', '아피드라', '노보믹스',
    '유트로핀', '사이젠', '지노트로핀', '옴니트로프', '휴마트로프', '노디트로핀', '그로트로핀', '이지피프티',
    '빅토자', '트룰리시티', '오젬픽', '위고비', '삭센다', '마운자로',  // GLP-1
    '엔브렐', '휴미라', '심포니', '코센틱스', '스텔라라', '레미케이드',  // 생물학적제제 자가주사
];
// 약국조제 주사제(병원 투여용으로 약국에서 조제) → G(5.45점)
const INJECTION_KEYWORDS = ['주사'];
const NARCOTIC_KEYWORDS = ['졸피뎀', '트라마돌', '코데인', '펜타닐', '모르핀', '디아제팜', '알프라졸람', '로라제팜', '클로나제팜', '페노바르비탈', '미다졸람', '졸피담'];

// 약국 정보 (약제비 계산서·영수증·복약안내문 발행처). 윤약국은 영수증에 전화번호 미표기.
const PHARMACY_INFO = {
    name: '윤약국',
    owner: '윤중식',
    bizNo: '3020259468',  // 사업자등록번호 (영수증 표기: 하이픈 없음)
    address: '경기도 화성시 동탄지성로 18 금정프라자 101호',
};

// 약국 직인(원형 인감) — 영수증 성명란에 빨간색으로 날인
const STAMP_SVG = `<svg class="r-seal" width="34" height="34" viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg">`
    + `<circle cx="60" cy="60" r="56" fill="none" stroke="#C8102E" stroke-width="5"/>`
    + `<circle cx="60" cy="60" r="47" fill="none" stroke="#C8102E" stroke-width="1.5"/>`
    + `<text x="60" y="41" text-anchor="middle" fill="#C8102E" font-size="33" font-weight="800">윤</text>`
    + `<text x="38" y="85" text-anchor="middle" fill="#C8102E" font-size="33" font-weight="800">중</text>`
    + `<text x="82" y="85" text-anchor="middle" fill="#C8102E" font-size="33" font-weight="800">식</text>`
    + `</svg>`;

function classifyDrug(name, route) {
    const c = _classifyByName(name);
    // 이름 키워드로 못 잡아 '내복'으로 떨어진 약만 심평원 '투여' 구분(전체 급여목록)으로 보정.
    // 키워드로 잡힌 분류(자가주사·겔 예외 등)는 그대로 둔다.
    if (c === 'oral' && route === 't') return 'topical';
    if (c === 'oral' && route === 'i') return 'injection';
    return c;
}

function _classifyByName(name) {
    if (!name) return 'none';
    const n = name.toLowerCase();
    // 자가투여주사 (펜주·인슐린·성장호르몬 등) → 단독 처방일 때만 자가투여주사 조제료(F).
    // 경구·외용과 함께 처방되면 가산 미적용이므로 'topical'과 구분해 별도 분류한다.
    for (const kw of SELF_INJECTION_KEYWORDS) {
        if (n.includes(kw.toLowerCase())) return 'self_injection';
    }
    for (const kw of INJECTION_KEYWORDS) {
        if (n.includes(kw)) return 'injection';
    }
    for (const kw of TOPICAL_KEYWORDS) {
        if (n.includes(kw)) return 'topical';
    }
    // '겔': 외용 겔(페리톡겔 등)은 외용, 먹는 제산제(알마겔정·포타겔현탁액 등)는 내복으로 분류
    if (name.includes(TOPICAL_GEL_KEYWORD) && !ORAL_FORM_KEYWORDS.some(f => name.includes(f))) {
        return 'topical';
    }
    return 'oral';
}

function isNarcoticDrug(name) {
    if (!name) return false;
    for (const kw of NARCOTIC_KEYWORDS) {
        if (name.includes(kw)) return true;
    }
    return false;
}

// ── 시럽 라벨 (알리미팜 시럽 라벨과 같은 모양, 27×33mm) ─────────────────────
// 시럽 판정: 내복약이면서 이름에 시럽·현탁액·액제 류가 들어간 약. 아니면 라벨 목록에서 «포함» 체크로 넣는다.
const SYRUP_NAME_RE = /시럽|현탁|건조시럽|엘릭서|드롭스|내용액|액(?=[\d(_\s]|$)/;
function isSyrupDrug(d) {
    if (!d || !d.name) return false;
    return SYRUP_NAME_RE.test(d.name) && classifyDrug(d.name, d.route) === 'oral';
}
// 라벨용 약품명: 괄호 속 성분명 빼고, 규격(…mL)이 있으면 붙인다 — 예) 씨잘액(200mL)
function labelDrugName(name) {
    const n = String(name || '');
    const base = n.split(/[(_]/)[0].trim();
    const m = n.match(/\/\s*([\d.]+\s*mL)\)?\s*$/i) || n.match(/_\(([\d.]+\s*mL)\)/i);
    return m ? `${base}(${m[1].replace(/\s/g, '')})` : base;
}
function fmtNum(x) { return Number.isInteger(x) ? String(x) : String(Math.round(x * 10) / 10); }
function lsTry(fn, fallback) { try { return fn(); } catch (e) { return fallback; } }
function labelPref(kind, code) {   // kind: cat | store | on
    if (!code) return null;
    return lsTry(() => localStorage.getItem('syrupLabel_' + kind + '_' + normCode(code)), null);
}
function saveLabelPref(kind, code, v) {
    if (!code) return;
    lsTry(() => localStorage.setItem('syrupLabel_' + kind + '_' + normCode(code), v), null);
}

// ── 라벨 도우미 (카운터 PC 의 label_helper.py, Star TSP700II 에 직접 인쇄) ──
// 크롬 인쇄는 작업마다 라벨을 자르고 14mm 씩 밀려서(2026-11-21 실측) 쓰지 않는다.
const LABEL_HELPER_URL = 'http://127.0.0.1:8680';
const LABEL_W_MM = 27, LABEL_H_MM = 33;   // 초록 테두리 포함 라벨 한 칸 (테두리는 미리 인쇄돼 있음)

// rows: [{text, size(mm), bold, invert}] → 라벨 크기 캔버스에 위아래 고르게 배치 (미리보기 CSS와 같은 배치)
function drawLabelCanvas(rows, dpmm) {
    const W = Math.round(LABEL_W_MM * dpmm), H = Math.round(LABEL_H_MM * dpmm);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    const font = (r, px) => `${r.bold ? '800 ' : ''}${px}px "Malgun Gothic", "Apple SD Gothic Neo", sans-serif`;
    const maxW = (LABEL_W_MM - 4.4) * dpmm;           // 테두리 안쪽 폭
    const items = rows.map(r => {
        let px = r.size * dpmm;
        g.font = font(r, px);
        let w = g.measureText(r.text).width + (r.invert ? 2.4 * dpmm : 0);
        if (w > maxW) { px = px * maxW / w; g.font = font(r, px); w = maxW; }   // 넘치면 글자를 줄인다
        return { ...r, px, w };
    });
    const top = 2.0 * dpmm, bottom = H - 2.0 * dpmm;
    const total = items.reduce((s, it) => s + it.px * 1.1, 0);
    const gap = items.length > 1 ? Math.max(0, (bottom - top - total) / (items.length - 1)) : 0;
    let y = top;
    g.textAlign = 'center'; g.textBaseline = 'top';
    for (const it of items) {
        g.font = font(it, it.px);
        if (it.invert) {
            g.fillStyle = '#000';
            g.fillRect(W / 2 - it.w / 2, y - 0.05 * it.px, it.w, it.px * 1.15);
            g.fillStyle = '#fff';
        } else g.fillStyle = '#000';
        if (it.text) g.fillText(it.text, W / 2, y);
        y += it.px * 1.1 + gap;
    }
    return cv;
}

// 캔버스 → 1비트 줄 데이터 (왼쪽 비트가 MSB, 1=검정) → base64
function canvasToMono(cv) {
    const { width: w, height: h } = cv;
    const px = cv.getContext('2d').getImageData(0, 0, w, h).data;
    const rb = Math.ceil(w / 8), out = new Uint8Array(rb * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (px[i] * 0.3 + px[i + 1] * 0.59 + px[i + 2] * 0.11 < 140) out[y * rb + (x >> 3)] |= 0x80 >> (x & 7);
    }
    let bin = ''; for (let i = 0; i < out.length; i += 8192) bin += String.fromCharCode.apply(null, out.subarray(i, i + 8192));
    return { w, h, data: btoa(bin) };
}

// 위치 맞추기용 눈금 (인쇄 폭 전체 × 라벨 피치). x 숫자 = 왼쪽 끝에서 mm, y 숫자 = 시작점에서 mm
function drawRulerCanvas(dpmm, widthMm, heightMm, tag) {
    const W = Math.round(widthMm * dpmm), H = Math.round(heightMm * dpmm);
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.fillStyle = '#000';
    for (let x = 0; x <= widthMm; x += 1) {
        const X = Math.round(x * dpmm), long = x % 5 === 0;
        g.fillRect(X, 0, 1, long ? 3 * dpmm : 1.5 * dpmm);
        if (long) g.fillRect(X, 0, 1, H);
    }
    for (let y = 0; y <= heightMm; y += 1) {
        const Y = Math.round(y * dpmm), long = y % 5 === 0;
        g.fillRect(0, Y, long ? 4 * dpmm : 2 * dpmm, 1);
    }
    g.font = `bold ${2.6 * dpmm}px Arial, sans-serif`; g.textBaseline = 'top';
    for (let x = 5; x < widthMm; x += 5) for (let y = 5; y < heightMm - 3; y += 10) g.fillText(String(x), x * dpmm + 2, y * dpmm);
    for (let y = 5; y < heightMm; y += 5) { g.fillStyle = '#fff'; g.fillRect(4.3 * dpmm, y * dpmm - 2, 5 * dpmm, 2.8 * dpmm); g.fillStyle = '#000'; g.fillText('y' + y, 4.5 * dpmm, y * dpmm - 1); }
    g.font = `bold ${8 * dpmm}px Arial, sans-serif`; g.fillStyle = '#fff'; g.fillRect(13 * dpmm, 16 * dpmm, 7 * dpmm, 8.5 * dpmm); g.fillStyle = '#000'; g.fillText(tag, 14 * dpmm, 16.5 * dpmm);   // 번호는 라벨 안(14mm)에
    return cv;
}

function createEmptyDrug() {
    return {
        name: '',
        code: '',
        unitPrice: 0,
        dosePerTime: null,
        timesPerDay: null,
        totalDays: null,
        totalQty: 0,
        amount: 0,
        coverageType: 'insured', // insured: 보험, fullPay: 100/100, nonCovered: 비급여
        isIncentive: false, // 저가인센티브(저가약): 본인부담 별도 100원 올림
        route: '',          // 전체 급여목록에서 고른 약의 투여 구분 (o/t/i)
        codeNotFound: false, // 보험코드로 쳤는데 어디에도 없음
        suggestions: [],
        showSuggestions: false,
        suggestionIdx: -1,
        _rawEng: '',
    };
}

// 공휴일 목록 (2026~2027) — 해가 바뀌기 전에 다음 해를 추가할 것
const HOLIDAYS = {
    '2026-01-01': '신정',
    '2026-02-16': '설날 연휴',
    '2026-02-17': '설날',
    '2026-02-18': '설날 연휴',
    '2026-03-01': '삼일절',
    '2026-03-02': '대체공휴일(삼일절)',
    '2026-05-05': '어린이날',
    '2026-05-24': '부처님오신날',
    '2026-05-25': '대체공휴일(석가탄신일)',
    '2026-06-06': '현충일',
    '2026-08-15': '광복절',
    '2026-08-17': '대체공휴일(광복절)',
    '2026-09-24': '추석 연휴',
    '2026-09-25': '추석',
    '2026-09-26': '추석 연휴',
    '2026-10-03': '개천절',
    '2026-10-05': '대체공휴일(개천절)',
    '2026-10-09': '한글날',
    '2026-12-25': '성탄절',
    // 2027년 — 우주항공청 「2027년 월력요항」 원문과 대조함(2026-12-27)
    '2027-01-01': '신정',
    '2027-02-06': '설날 연휴',
    '2027-02-07': '설날',
    '2027-02-08': '설날 연휴',
    '2027-02-09': '대체공휴일(설날)',
    '2027-03-01': '삼일절',
    '2027-05-01': '노동절',
    '2027-05-03': '대체공휴일(노동절)',
    '2027-05-05': '어린이날',
    '2027-05-13': '부처님오신날',
    '2027-06-06': '현충일',
    '2027-07-17': '제헌절',
    '2027-07-19': '대체공휴일(제헌절)',
    '2027-08-15': '광복절',
    '2027-08-16': '대체공휴일(광복절)',
    '2027-09-14': '추석 연휴',
    '2027-09-15': '추석',
    '2027-09-16': '추석 연휴',
    '2027-10-03': '개천절',
    '2027-10-04': '대체공휴일(개천절)',
    '2027-10-09': '한글날',
    '2027-10-11': '대체공휴일(한글날)',
    '2027-12-25': '성탄절',
    '2027-12-27': '대체공휴일(성탄절)',
};

const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

function formatDateKey(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${dd}`;
}

function detectDayType(date) {
    const key = formatDateKey(date);
    if (HOLIDAYS[key]) return 'holiday';
    const dow = date.getDay();
    if (dow === 0) return 'holiday';
    if (dow === 6) return 'saturday';
    return 'weekday';
}

function prescriptionApp() {
    const now = new Date();
    const detectedDayType = detectDayType(now);
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');

    return {
        // 환자 정보
        patientName: '',
        nameKorean: true,        // 이름 칸: 영문 키로 쳐도 한글로 (false면 영문 그대로)
        _nameBuf: null,
        patientSex: '',          // 환자 라벨용 '남' | '여'
        patientLabelOn: true,    // 환자 이름 라벨 뽑기
        helper: null,            // 라벨 도우미 /health 응답 (없으면 null → 미리보기만)
        labelMsg: '',            // 라벨 인쇄 결과 안내
        labelBusy: false,
        rulerCount: 0,
        birthDate: '',
        age: null,

        isPremature: false, // 조산아 F016
        insuranceType: 'health', // health: 건강보험, medical1: 의료보호1종, medical2: 의료보호2종

        // 조제 정보 - 자동/수동 모드
        manualMode: false,
        autoNow: now,
        dayType: detectedDayType,
        dispensingTime: `${hh}:${mm}`,
        isMoonlight: false,
        isNonFaceToFace: false,
        noDispensingFee: false,

        // 약품 목록
        drugs: [createEmptyDrug()],

        // 조제 옵션
        isPowder: false,
        powderDays: 0,
        hasNarcotic: false,
        hasTopical: false,
        topicalOnly: false,
        injectionOnly: false,

        // 본인부담금
        copayManual: false,
        copayRate: 0.3,  // 수동 모드용

        // UI
        showDetail: false,

        // OCR (처방전 사진 입력)
        ocrLoading: false,
        ocrStatus: '',

        // 발행기관 (달빛 협약 판별용)
        issuingHospital: '',
        issuingHospitalCode: '',

        // 계산 결과
        calcResult: { items: [], totalFee: 0, appliedConditions: [] },

        init() {
            this.checkHelper();
            setInterval(() => this.tickNow(), 5000);
            document.addEventListener('visibilitychange', () => { if (!document.hidden) this.tickNow(); });
            window.addEventListener('focus', () => this.tickNow());
            // 약품 DB는 drug_db.js에서 전역 변수로 로드됨 (오프라인 지원)
            if (DRUG_DB.length === 0 && typeof DRUG_DB_DATA !== 'undefined') {
                DRUG_DB = DRUG_DB_DATA;
            }

            // 수동/자동 모드 전환 시
            this.$watch('manualMode', (val) => {
                if (!val) {
                    // 자동 모드로 전환: 현재 시간으로 갱신
                    this.refreshNow();
                }
                this.recalcAll();
            });

            // 반응형 계산
            this.$watch('dayType', () => this.recalcAll());
            this.$watch('dispensingTime', () => this.recalcAll());
            this.$watch('isMoonlight', () => this.recalcAll());
            this.$watch('isNonFaceToFace', () => this.recalcAll());
            this.$watch('isPowder', () => this.recalcAll());
            this.$watch('powderDays', () => this.recalcAll());
            this.$watch('hasNarcotic', () => this.recalcAll());
            this.$watch('hasTopical', () => this.recalcAll());
            this.$watch('topicalOnly', () => this.recalcAll());
            this.$watch('injectionOnly', () => this.recalcAll());
            this.$watch('copayRate', () => this.recalcAll());
            this.$watch('age', () => this.recalcAll());
        },

        // 이름 칸은 한/영 상태와 상관없이 한글로. 커서 위치에서 이어 친 영문 키만 모아 조합한다.
        onNameKeydown(e) {
            if (!this.nameKorean || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
            const el = e.target, pos = el.selectionStart, end = el.selectionEnd;
            let b = this._nameBuf;
            const live = b && pos === end && pos === b.head.length + b.kor.length && el.value === b.head + b.kor + b.tail;
            let eng;
            if (/^[a-zA-Z]$/.test(e.key)) {
                // Caps Lock이 켜져 있어도 Shift를 눌렀을 때만 쌍자음
                const up = e.key.toUpperCase();
                const ch = e.shiftKey && ENG_KEY_MAP[up] ? up : e.key.toLowerCase();
                if (!live) b = { head: el.value.slice(0, pos), tail: el.value.slice(end), eng: '', kor: '' };
                eng = b.eng + ch;
            } else if (e.key === 'Backspace' && live && b.eng) {
                eng = b.eng.slice(0, -1);
            } else return;
            e.preventDefault();
            const kor = engToKor(eng);
            const value = b.head + kor + b.tail;
            if (el.maxLength > 0 && value.length > el.maxLength) return;
            this._nameBuf = { head: b.head, tail: b.tail, eng, kor };
            el.value = value;
            this.patientName = value;
            el.setSelectionRange(b.head.length + kor.length, b.head.length + kor.length);
        },

        onBirthInput() {
            // 숫자만 허용, 6자리
            this.birthDate = this.birthDate.replace(/[^0-9]/g, '').slice(0, 6);
            this.calculateAge();
        },

        calculateAge() {
            if (!this.birthDate || this.birthDate.length !== 6) { this.age = null; return; }
            const yy = parseInt(this.birthDate.slice(0, 2));
            const m = parseInt(this.birthDate.slice(2, 4)) - 1;
            const d = parseInt(this.birthDate.slice(4, 6));
            // 00~29 → 2000년대, 30~99 → 1900년대
            const y = yy <= 29 ? 2000 + yy : 1900 + yy;
            if (m < 0 || m > 11 || d < 1 || d > 31) { this.age = null; return; }
            const today = new Date();
            let a = today.getFullYear() - y;
            const dm = today.getMonth() - m;
            if (dm < 0 || (dm === 0 && today.getDate() < d)) a--;
            this.age = Math.max(0, a);
        },

        // 달빛 협약 병원 여부 (베스트아이들병원만). 발행기관 정보 없으면(수동입력) 사용자 판단 허용.
        get moonlightAllowed() {
            if (!this.issuingHospital && !this.issuingHospitalCode) return true;
            if (MOONLIGHT_HOSPITAL_CODES.includes(this.issuingHospitalCode)) return true;
            if (this.issuingHospital && MOONLIGHT_HOSPITAL_NAMES.some(n => this.issuingHospital.indexOf(n) >= 0)) return true;
            return false;
        },

        // 자동 모드 표시용 computed
        get autoDateDisplay() {
            const d = this.autoNow;
            return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${DAY_NAMES[d.getDay()]})`;
        },

        get autoTimeDisplay() {
            const d = this.autoNow;
            return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        },

        get autoDayLabel() {
            const dt = detectDayType(this.autoNow);
            if (dt === 'holiday') return { text: '공휴일/일요일', cls: 'tag-red' };
            if (dt === 'saturday') return { text: '토요일', cls: 'tag-blue' };
            return { text: '평일', cls: 'tag-green' };
        },

        get autoHolidayName() {
            const key = formatDateKey(this.autoNow);
            return HOLIDAYS[key] || '';
        },

        refreshNow() {
            const now = new Date();
            this.autoNow = now;
            if (!this.manualMode) {
                this.dayType = detectDayType(now);
                const hh = String(now.getHours()).padStart(2, '0');
                const mm = String(now.getMinutes()).padStart(2, '0');
                this.dispensingTime = `${hh}:${mm}`;
            }
            if (this.birthDate) this.calculateAge(); // 날짜가 넘어가면 만 나이도 갱신
            this.recalcAll();
        },

        // 화면을 켜 둬도 날짜·시각·공휴일이 멈추지 않게 분이 바뀌면 갱신 (수동 입력 중에는 그대로)
        tickNow() {
            if (this.manualMode) return;
            const now = new Date();
            if (Math.floor(now / 60000) !== Math.floor(this.autoNow / 60000)) this.refreshNow();
        },

        get timeLabel() {
            const hour = this.currentHour;
            if (this.dayType !== 'weekday') {
                return { text: '휴일(종일가산)', cls: 'tag-orange' };
            }
            if (hour >= 9 && hour < 18) {
                return { text: '주간', cls: 'tag-green' };
            }
            if (hour >= 20 && this.age !== null && this.age < 6) {
                return { text: '소아심야', cls: 'tag-red-bold' };
            }
            return { text: '시간외', cls: 'tag-orange' };
        },

        get currentHour() {
            const parts = this.dispensingTime.split(':');
            return parseInt(parts[0]) || 10;
        },

        // 최대 투약일수 (처방 내역에서 자동 추출)
        get maxDays() {
            let max = 0;
            for (const d of this.drugs) {
                if (d.totalDays > max) max = d.totalDays;
            }
            return max || 3; // 기본 3일
        },

        get drugTotal() {
            // 급여 약가합계는 10원 절사 (약국 프로그램 청구 기준: 원단위 버림). 본인부담·공단청구 계산용.
            return this.insuredDrugTotalTrunc + this.fullPayDrugTotal + this.nonCoveredDrugTotal;
        },
        // 표시용: 약가 총합을 원 단위 그대로 (10원 절사 안 함). 화면 약품비합계·총액 표시에만 사용.
        get drugTotalRaw() {
            return this.insuredDrugTotal + this.fullPayDrugTotal + this.nonCoveredDrugTotal;
        },
        get grandTotalRaw() {
            const fee = this.noDispensingFee ? 0 : this.calcResult.totalFee;
            return this.drugTotalRaw + fee;
        },

        // 보험 유형별 약품비 분리
        get insuredDrugTotal() {
            return this.drugs.filter(d => d.coverageType === 'insured').reduce((s, d) => s + (d.amount || 0), 0);
        },
        // 저가인센티브 약가 합 (본인부담 별도 100원 올림 대상)
        get insuredDrugIncentiveTotal() {
            return this.drugs.filter(d => d.coverageType === 'insured' && d.isIncentive)
                             .reduce((s, d) => s + (d.amount || 0), 0);
        },
        // 일반(인센티브 제외) 보험약가
        get insuredDrugMainTotal() {
            return this.insuredDrugTotal - this.insuredDrugIncentiveTotal;
        },
        // 급여 약가합계 10원 절사 (청구 기준, 인센티브 포함)
        get insuredDrugTotalTrunc() {
            return Math.floor(this.insuredDrugTotal / 10) * 10;
        },
        // 본인부담 약가분 계산용 품목별 약가 목록 (copayInfo에서 품목별 10원 끝수 → 합산 → 100원 끝수)
        get insuredMainGroupSums() {
            return this.drugs
                .filter(d => d.coverageType === 'insured' && !d.isIncentive && (d.name || d.amount))
                .map(d => d.amount || 0);
        },
        get fullPayDrugTotal() {
            return this.drugs.filter(d => d.coverageType === 'fullPay').reduce((s, d) => s + (d.amount || 0), 0);
        },
        get nonCoveredDrugTotal() {
            return this.drugs.filter(d => d.coverageType === 'nonCovered').reduce((s, d) => s + (d.amount || 0), 0);
        },

        get grandTotal() {
            const fee = this.noDispensingFee ? 0 : this.calcResult.totalFee;
            return this.drugTotal + fee;
        },

        // 보험 적용 총액 (보험약 + 처방조제료). 비급여만 있으면 조제료도 비급여
        get insuredTotal() {
            if (this.noDispensingFee) return 0;
            const hasInsuredDrugs = this.drugs.some(d => d.name && (d.coverageType === 'insured' || d.coverageType === 'fullPay'));
            if (hasInsuredDrugs) {
                return this.insuredDrugTotalTrunc + this.calcResult.totalFee;
            }
            // 비급여만 있거나 약품 없음 → 조제료도 비보험
            return 0;
        },

        // 비급여(전액본인부담) 합계: 100/100 약가 + 비급여 약가 (+ 비급여만일 때 조제료)
        get extraPayTotal() {
            const fullPay = this.fullPayDrugTotal;
            const nonCovered = this.nonCoveredDrugTotal;
            const nonCoveredFee = (!this.noDispensingFee && nonCovered > 0 && this.insuredDrugTotal === 0 && fullPay === 0)
                ? this.calcResult.totalFee : 0;
            return fullPay + nonCovered + nonCoveredFee;
        },

        // 본인부담금 자동 계산 (보험유형+나이+총액 기반)
        get copayInfo() {
            const fullPay = this.fullPayDrugTotal;
            const extraPay = this.extraPayTotal;

            if (this.copayManual) {
                const base = Math.floor(this.grandTotal * this.copayRate / 10) * 10;
                return { amount: base, desc: '수동 설정', rate: this.copayRate };
            }

            // 자동차보험/산재보험/기타: 전액 본인부담
            if (this.insuranceType === 'auto' || this.insuranceType === 'industrial' || this.insuranceType === 'etc') {
                const labels = { auto: '자동차보험', industrial: '산재보험', etc: '기타' };
                return { amount: this.grandTotal, desc: labels[this.insuranceType] + ' → 100%', rate: 1.0 };
            }

            // 보험 적용 부분의 본인부담 계산
            const insured = this.insuredTotal;
            let insuredCopay = 0;
            let desc = '';

            if (this.insuranceType === 'subHealth') {
                insuredCopay = insured > 0 ? 500 : 0;
                desc = '차상위 → 500원';
            } else if (this.insuranceType === 'medical1') {
                insuredCopay = 0;
                desc = '의료급여 1종 → 0원';
            } else if (this.insuranceType === 'medical2') {
                insuredCopay = insured > 0 ? 500 : 0;
                desc = '의료급여 2종 → 500원';
            } else {
                // 건강보험: 본인부담률 적용. 약국 프로그램 방식 →
                // 조제료분과 약품비분(10원 절사)을 각각 100원 올림 후 합산 (구간 판정은 총액 기준)
                const total = insured; // insuredTotal (보험약 절사 + 조제료)
                const age = this.age;
                const feeForCopay = this.noDispensingFee ? 0 : this.calcResult.totalFee;
                const feeInsured = (this.insuredDrugTotal > 0 || fullPay > 0) ? feeForCopay : 0;
                const mainGroups = this.insuredMainGroupSums;           // 품목별 약가 목록
                const incentive = this.insuredDrugIncentiveTotal;       // 저가인센티브분(별도)
                // 일반·6세미만: 총약제비 × 부담률 → 100원 미만 버림 (copayFloor100).
                // 조산아·65세이상은 실측 전이라 아래 종전 방식(R3) 유지.
                const copayBase = this.insuredDrugTotalTrunc + feeInsured;
                // 끝수처리 (R3, 2026-06-06 실측 5케이스 확정: single 3,600 / 4종 3,400 / 5종 3,500 / caseA 9,300 / caseB 2,600):
                //  - 조제료분 = 100원 반올림
                //  - 약가분 = 약품별로 10원 내림 → 합산 → 100원 내림
                const feeR100  = x => Math.round(x / 100) * 100;
                const drugR10  = x => Math.floor(x / 10) * 10;
                const drugR100 = x => Math.floor(x / 100) * 100;
                const pct = (rate) => feeR100(feeInsured * rate)
                                    + drugR100(mainGroups.reduce((s, g) => s + drugR10(g * rate), 0))
                                    + drugR100(drugR10(incentive * rate));

                if (this.isPremature) {
                    // 조산아(F016) 5%: 항목별 반올림 (성인과 동일 끝수처리)
                    insuredCopay = pct(0.05);
                    desc = '조산아 F016 → 5%';
                } else if (age !== null && age >= 65) {
                    if (total <= 10000) {
                        insuredCopay = total > 0 ? 1000 : 0;
                        desc = '65세이상 / 1만원이하 → 정액';
                    } else if (total <= 12000) {
                        insuredCopay = pct(0.2);
                        desc = '65세이상 / 1~1.2만원 → 20%';
                    } else {
                        insuredCopay = pct(0.3);
                        desc = '65세이상 / 1.2만원초과 → 30%';
                    }
                } else if (age !== null && age < 6) {
                    insuredCopay = copayFloor100(copayBase, 21);
                    desc = '6세미만 → 21%';
                } else {
                    insuredCopay = copayFloor100(copayBase, 30);
                    desc = '일반 → 30%';
                }
            }

            const totalCopay = insuredCopay + extraPay;
            if (extraPay > 0) {
                desc += ' + 비보험 ₩' + extraPay.toLocaleString();
            }
            return { amount: totalCopay, desc: desc, rate: null };
        },

        get copayAmount() {
            return this.copayInfo.amount;
        },

        get insuranceAmount() {
            return this.grandTotal - this.copayAmount;
        },

        // 셀 네비게이션
        focusCell(row, field) {
            this.$nextTick(() => {
                const el = document.querySelector(`[data-row="${row}"][data-field="${field}"]`);
                if (el) { el.focus(); el.select && el.select(); }
            });
        },

        onNameEnter(idx) {
            const d = this.drugs[idx];
            // 숫자(보험코드)면 정확히 일치하는 약으로 — 8자리 코드도 여기서 잡힌다
            if (/^\d+$/.test(d.name) && !(d.showSuggestions && d.suggestionIdx >= 0)) {
                const hit = findByCode(d.name);
                if (hit) { this.selectDrug(idx, hit); return; }
                d.codeNotFound = true;
                return;
            }
            // 자동완성 선택 처리
            if (d.showSuggestions && d.suggestions.length > 0) {
                if (d.suggestionIdx >= 0) {
                    this.selectDrug(idx, d.suggestions[d.suggestionIdx]);
                } else if (d.suggestions.length === 1) {
                    this.selectDrug(idx, d.suggestions[0]);
                }
            }
            // 약품명이 있으면 다음 필드로 이동
            if (d.name) {
                this.focusCell(idx, 'dosePerTime');
            }
        },

        onLastFieldEnter(idx) {
            // 마지막 필드(총일수)에서 엔터 → 다음 행의 약품명으로 이동
            const nextIdx = idx + 1;
            if (nextIdx >= this.drugs.length) {
                this.addDrugRow();
            }
            this.focusCell(nextIdx, 'name');
        },

        onCellNav(idx, field, dir, event) {
            const fields = ['name', 'dosePerTime', 'timesPerDay', 'totalDays'];
            const curIdx = fields.indexOf(field);

            if (field === 'name') {
                // 약품명에서는 오른쪽 화살표만 (커서가 끝에 있을 때)
                const input = event.target;
                if (dir === 'right' && input.selectionStart === input.value.length) {
                    event.preventDefault();
                    this.focusCell(idx, fields[curIdx + 1]);
                }
                return;
            }

            if (dir === 'right' && curIdx < fields.length - 1) {
                event.preventDefault();
                this.focusCell(idx, fields[curIdx + 1]);
            } else if (dir === 'left' && curIdx > 0) {
                event.preventDefault();
                this.focusCell(idx, fields[curIdx - 1]);
            }
        },

        // 약품 급여 유형 순환 (보험 → 100/100 → 비급여), 개인DB에도 저장
        cycleCoverage(idx) {
            const order = ['insured', 'fullPay', 'nonCovered'];
            const cur = order.indexOf(this.drugs[idx].coverageType);
            const next = order[(cur + 1) % 3];
            this.drugs[idx].coverageType = next;
            const d = this.drugs[idx];
            if (d.code) {
                localStorage.setItem('drugCoverage_' + normCode(d.code), next);
                // 비급여로 전환 시 저장해둔 비급여 단가 복원 (selectDrug과 동일) → 0원/보험가로 덮이는 것 방지
                if (next === 'nonCovered') {
                    const saved = lsGet('nonCoveredPrice_', d.code);
                    if (saved) d.unitPrice = Number(saved);
                }
            }
            if (d.code && d.name) rememberDrug(d);
            this.recalcDrug(idx);  // 약품비(amount) 재계산 포함 (recalcAll만으론 amount 미갱신)
        },

        // 저가인센티브 토글, 개인DB에도 저장
        toggleIncentive(idx) {
            const next = !this.drugs[idx].isIncentive;
            this.drugs[idx].isIncentive = next;
            const d = this.drugs[idx];
            if (d.code) localStorage.setItem('drugIncentive_' + normCode(d.code), next ? '1' : '0');
            if (d.code && d.name) rememberDrug(d);
            this.recalcAll();
        },

        // 약품 관련 — 영타→한타 자동 변환 (keydown에서 영문 가로채기)
        onDrugKeydown(idx, event) {
            if (event.ctrlKey || event.metaKey || event.altKey) return;   // 붙여넣기 등 단축키는 그대로
            const drug = this.drugs[idx];
            if (!drug._rawEng) drug._rawEng = '';
            const key = event.key;

            // 영문 알파벳이고 한글 키보드 매핑에 있는 키
            if (key.length === 1 && /[a-zA-Z]/.test(key) && ENG_KEY_MAP[key]) {
                event.preventDefault();
                drug._rawEng += key;
                const converted = engToKor(drug._rawEng);
                drug.name = converted;
                event.target.value = converted;
                this._updateDrugSuggestions(idx, converted);
                return;
            }

            // Backspace: 영문 버퍼에서 한 글자 제거 후 재변환
            if (key === 'Backspace' && drug._rawEng.length > 0) {
                event.preventDefault();
                drug._rawEng = drug._rawEng.slice(0, -1);
                const converted = drug._rawEng ? engToKor(drug._rawEng) : '';
                drug.name = converted;
                event.target.value = converted;
                this._updateDrugSuggestions(idx, converted);
                return;
            }
        },

        // 한글 IME 또는 숫자 직접 입력 시 (keydown에서 가로채지 않은 입력)
        onDrugInput(idx, event) {
            const value = event.target.value;
            const drug = this.drugs[idx];
            const prev = drug.name;

            // 한글 IME나 숫자 등으로 직접 입력된 경우 영문 버퍼 초기화
            drug._rawEng = '';
            drug.name = value;
            this._updateDrugSuggestions(idx, value);
            if (!value && prev) this.autoDetectOptions();
        },

        _updateDrugSuggestions(idx, value) {
            const drug = this.drugs[idx];
            drug.route = ''; drug.codeNotFound = false;   // 이름을 다시 치면 이전에 고른 약 정보는 버린다
            // 보험코드 9자리를 다 치면 그 코드의 약으로 바로 바꾸고 1회량 칸으로
            if (/^\d{9}$/.test(value)) {
                const hit = findByCode(value);
                if (hit) { this.selectDrug(idx, hit); return; }
                drug.codeNotFound = true;
                // 이전에 고른 약의 코드·약가가 남아 합계에 들어가지 않게 비운다
                drug.code = ''; drug.unitPrice = 0; this.recalcDrug(idx);
            }
            if (value.length >= 1) {
                drug.suggestions = searchDrugs(value);  // 로컬(311+개인): 즉시
                drug.showSuggestions = true;
                drug.suggestionIdx = -1;
                // 전체 급여목록이 앱에 없을 때만 서버(HIRA 22k)에 묻는다
                if (value.length >= 2 && OCR_API_URL && typeof HIRA_DB_DATA === 'undefined') this._backendSearch(idx, value);
            } else {
                drug.suggestions = [];
                drug.showSuggestions = false;
            }
        },

        _backendSearch(idx, query) {
            if (this._searchTimer) clearTimeout(this._searchTimer);
            this._searchTimer = setTimeout(async () => {
                if (!this.drugs[idx] || this.drugs[idx].name !== query) return;
                try {
                    const url = OCR_API_URL.replace(/\/$/, '') + '/api/drug-search?q=' + encodeURIComponent(query) + '&limit=20';
                    const res = await fetch(url);
                    if (!res.ok) return;
                    const out = await res.json();
                    if (!this.drugs[idx] || this.drugs[idx].name !== query) return;
                    const local = this.drugs[idx].suggestions || [];
                    const localCodes = new Set(local.map(d => normCode(d.code)));
                    const newOnes = (out.drugs || [])
                        .filter(d => !localCodes.has(normCode(d.code)))
                        .map(d => ({ code: d.code, name: d.name, price: d.price, note: '', searchName: d.name, _hira: true }));
                    this.drugs[idx].suggestions = local.concat(newOnes).slice(0, 30);
                } catch (e) { /* 무시 */ }
            }, 300);
        },

        onDrugFocus(idx) {
            if (this.drugs[idx].name.length >= 1) {
                this.drugs[idx].suggestions = searchDrugs(this.drugs[idx].name);
                this.drugs[idx].showSuggestions = true;
            }
        },

        closeSuggestions(idx) {
            this.drugs[idx].showSuggestions = false;
            // 포커스 벗어날 때 옵션 재감지
            this.autoDetectOptions();
        },

        moveSuggestion(idx, dir) {
            const d = this.drugs[idx];
            if (!d.suggestions.length) return;
            d.suggestionIdx = Math.max(-1, Math.min(d.suggestions.length - 1, d.suggestionIdx + dir));
        },

        selectSuggestionByKey(idx) {
            const d = this.drugs[idx];
            if (d.suggestionIdx >= 0 && d.suggestionIdx < d.suggestions.length) {
                this.selectDrug(idx, d.suggestions[d.suggestionIdx]);
            } else if (d.suggestions.length === 1) {
                this.selectDrug(idx, d.suggestions[0]);
            }
        },

        selectDrug(idx, drug) {
            this.drugs[idx].name = drug.name;
            this.drugs[idx].code = drug.code;
            this.drugs[idx].route = drug.route || '';
            this.drugs[idx].codeNotFound = false;
            this.drugs[idx]._rawEng = '';
            // 저장된 coverage 우선 → 개인DB의 coverageType → DB note 기반
            const savedCoverage = lsGet('drugCoverage_', drug.code);
            this.drugs[idx].coverageType = savedCoverage
                || drug.coverageType
                || ((drug.note === '비보험') ? 'nonCovered' : 'insured');
            this.drugs[idx].isIncentive = lsGet('drugIncentive_', drug.code) === '1' || !!drug.isIncentive;
            const isNonCovered = this.drugs[idx].coverageType === 'nonCovered';
            if (isNonCovered) {
                const saved = lsGet('nonCoveredPrice_', drug.code);
                this.drugs[idx].unitPrice = saved ? Number(saved) : drug.price;
            } else {
                this.drugs[idx].unitPrice = drug.price;
            }
            this.drugs[idx].showSuggestions = false;
            this.drugs[idx].suggestions = [];
            this.recalcDrug(idx);
            this.autoDetectOptions();
            this.focusCell(idx, 'dosePerTime');
        },

        // 📷 처방전 사진 → OCR 백엔드 호출 → 약품/나이 자동 채움
        async runOcr(event) {
            const input = event.target;
            const file = input.files && input.files[0];
            if (!file) return;
            if (!OCR_API_URL) {
                this.ocrStatus = '인식 실패: OCR 서버 주소(OCR_API_URL)가 설정되지 않았습니다.';
                input.value = '';
                return;
            }
            this.ocrLoading = true;
            // 사진 인식 서버(Render)는 무료 요금제라 15분 넘게 안 쓰면 잠든다 — 처음 한 번은 깨어나는 데
            // 30초~1분 걸린다(2026-11-26 비용 절감으로 Free 전환). 기다리는 동안 안내를 바꾸고,
            // 깨어나는 중에 끊기면(네트워크 오류·5xx) 한 번 다시 보낸다.
            this.ocrStatus = '처방전 분석 중... (보통 5~15초 · 한동안 안 썼으면 처음엔 최대 1분)';
            const wakeTimer = setTimeout(() => {
                if (this.ocrLoading) this.ocrStatus = '사진 인식 서버를 깨우는 중이에요... 잠시만 기다려 주세요 (최대 1분)';
            }, 15000);
            const send = () => {
                const fd = new FormData();
                fd.append('file', file);
                return fetch(OCR_API_URL.replace(/\/$/, '') + '/api/ocr-prescription', { method: 'POST', body: fd });
            };
            try {
                let res;
                try {
                    res = await send();
                    if (res.status >= 500) throw new Error('server ' + res.status);
                } catch (first) {
                    this.ocrStatus = '서버가 막 깨어났어요 — 한 번 더 보내는 중...';
                    res = await send();
                }
                if (!res.ok) {
                    let detail = res.status;
                    try { detail = (await res.json()).detail || detail; } catch (e) {}
                    throw new Error(detail);
                }
                const data = await res.json();
                await this.applyOcr(data);
                const n = (data.drugs || []).length;
                const unmatched = this.drugs.filter(d => d.name && !d.unitPrice).length;
                this.ocrStatus = `✓ ${n}개 약품 인식${unmatched ? ` · 약가 미확인 ${unmatched}개(직접 확인)` : ''} — 가산조건 확인 후 계산하세요`;
            } catch (err) {
                this.ocrStatus = '인식 실패: ' + (err.message || err) + ' — 잠시 뒤 다시 찍어 주세요';
            } finally {
                clearTimeout(wakeTimer);
                this.ocrLoading = false;
                input.value = '';
            }
        },

        // OCR 결과(JSON)를 폼에 반영. 미매칭 약품은 백엔드 HIRA DB에서 자동 조회.
        async applyOcr(data) {
            // 환자 이름 (있으면 자동 채움)
            if (data.patient_name && data.patient_name.trim()) {
                this.patientName = data.patient_name.trim();
            }
            // 가루약조제 표시 → 가루약가산 자동 체크 (6세미만 1~2일분은 recalcAll에서 자동 해제됨)
            this.isPowder = !!data.is_powder;
            // 나이 (주민번호 앞 6자리)
            if (data.birth_6 && /^\d{6}$/.test(data.birth_6)) {
                this.birthDate = data.birth_6;
                this.calculateAge();
            }
            // 발행기관 → 달빛 협약 판별 (베스트아이들병원만 달빛, 그 외 강제 OFF)
            this.issuingHospital = (data.hospital_name || '').trim();
            this.issuingHospitalCode = (data.hospital_code || '').trim();
            if (this.issuingHospital || this.issuingHospitalCode) {
                this.isMoonlight = this.moonlightAllowed;
            }
            // 약품
            const localDb = loadLocalDrugDb();
            const rows = [];
            for (const d of (data.drugs || [])) {
                const row = createEmptyDrug();
                row.name = (d.name || '').trim();
                row.code = (d.code || '').trim();
                row.dosePerTime = d.dose_per_time || null;
                row.timesPerDay = d.times_per_day || null;
                row.totalDays = d.total_days || null;
                // 매칭 순서: 개인DB(코드) → 기본DB(코드 정규화) → 이름 정확 → 이름 부분
                const code9 = normCode(row.code);
                let hit = null;
                let hitNote = '';
                if (code9 && localDb[code9]) {
                    hit = localDb[code9];
                }
                if (!hit && code9) {
                    const dbHit = DRUG_DB.find(x => normCode(x.code) === code9);
                    if (dbHit) { hit = dbHit; hitNote = dbHit.note || ''; }
                }
                if (!hit && row.name) {
                    const exact = DRUG_DB.find(x => x.name === row.name);
                    if (exact) { hit = exact; hitNote = exact.note || ''; }
                    else {
                        const partial = DRUG_DB.find(x => x.name.includes(row.name) || row.name.includes(x.name));
                        if (partial) { hit = partial; hitNote = partial.note || ''; }
                    }
                }
                if (hit) {
                    // 코드를 9자리로 통일 + 약품명을 DB의 정확한 명칭으로 교체 (OCR 오타 보정)
                    row.code = normCode(hit.code) || code9 || row.code;
                    if (hit.name) row.name = hit.name;
                    const sc = lsGet('drugCoverage_', row.code);
                    row.coverageType = sc
                        || hit.coverageType
                        || (hitNote === '비보험' ? 'nonCovered' : 'insured');
                    row.isIncentive = lsGet('drugIncentive_', row.code) === '1' || !!hit.isIncentive;
                    if (row.coverageType === 'nonCovered') {
                        const saved = lsGet('nonCoveredPrice_', row.code);
                        row.unitPrice = saved ? Number(saved) : (hit.price || 0);
                    } else {
                        row.unitPrice = hit.price || 0;
                    }
                } else if (code9) {
                    // DB 미매칭이지만 코드 있음 → 사용자가 이전에 저장한 값 복원
                    row.code = code9;
                    const sc = lsGet('drugCoverage_', code9);
                    if (sc) row.coverageType = sc;
                    row.isIncentive = lsGet('drugIncentive_', code9) === '1';
                    const savedPrice = row.coverageType === 'nonCovered'
                        ? lsGet('nonCoveredPrice_', code9) : null;
                    if (savedPrice) row.unitPrice = Number(savedPrice);
                }
                rows.push(row);
            }
            if (rows.length) this.drugs = rows;

            // 미매칭(약가 0 + 코드 있음) → 먼저 앱 내장 전체 급여목록에서
            this.drugs.forEach(d => {
                if (!d.code || d.unitPrice) return;
                const h = hiraExtra().find(x => x.code === normCode(d.code));
                if (h) { d.code = h.code; d.name = h.name; d.unitPrice = h.price || 0; d.route = h.route || ''; }
            });
            // 그래도 없으면 백엔드 HIRA DB(~22,000개) 조회
            const missed = this.drugs
                .filter(d => d.code && !d.unitPrice)
                .map(d => normCode(d.code))
                .filter(c => c);
            if (missed.length && OCR_API_URL) {
                try {
                    const url = OCR_API_URL.replace(/\/$/, '') + '/api/drug-lookup?codes=' + encodeURIComponent(missed.join(','));
                    const res = await fetch(url);
                    if (res.ok) {
                        const out = await res.json();
                        const found = out.drugs || {};
                        this.drugs.forEach(d => {
                            if (!d.code || d.unitPrice) return;
                            const c9 = normCode(d.code);
                            const hira = found[c9];
                            if (hira) {
                                d.code = c9;
                                if (hira.name) d.name = hira.name;
                                d.unitPrice = hira.price || 0;
                                rememberDrug(d);  // 개인DB에 누적 (다음부턴 즉시)
                            }
                        });
                    }
                } catch (e) {
                    console.warn('HIRA 조회 실패:', e);
                }
            }

            this.drugs.forEach((_, i) => this.recalcDrug(i));
            this.autoDetectOptions();
            this.recalcAll();
        },

        // 통합 약가 변경 핸들러 — 보험/비급여 구분 없이 변경 시 자동 저장 (개인DB 누적)
        onPriceChange(idx) {
            const d = this.drugs[idx];
            const price = parseInt(d.unitPrice) || 0;
            d.unitPrice = price;
            if (d.code) {
                const code9 = normCode(d.code);
                if (d.coverageType === 'nonCovered') {
                    localStorage.setItem('nonCoveredPrice_' + code9, price);
                }
                if (d.name && price > 0) rememberDrug(d, true);  // 개인DB에 누적
            }
            this.recalcDrug(idx);
        },
        // 호환: 기존 onNonCoveredPriceChange 호출 보존
        onNonCoveredPriceChange(idx) { this.onPriceChange(idx); },

        recalcDrug(idx) {
            const d = this.drugs[idx];
            d.totalQty = Math.round((d.dosePerTime || 0) * (d.timesPerDay || 0) * (d.totalDays || 0) * 100) / 100;
            d.amount = Math.round(d.unitPrice * d.totalQty);
            this.recalcAll();
        },

        printCounseling() {
            // 약품명이 있는 약만 필터
            const activeDrugs = this.drugs.filter(d => d.name && d.name.trim());
            if (activeDrugs.length === 0) {
                alert('처방 약품을 먼저 입력해 주세요.');
                return;
            }

            const today = new Date();
            const dateStr = `${today.getFullYear()}년 ${today.getMonth()+1}월 ${today.getDate()}일`;
            const esc = (s) => String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
            const patientName = (this.patientName || '').trim();
            const ageStr = (this.age !== null && this.age !== undefined) ? ` (${this.age}세)` : '';
            const nameHtml = patientName ? `<div class="patient-name">${esc(patientName)}${ageStr} 님</div>` : '';

            // 약제비 계산서·영수증 [별지 제11호 서식] — 윤약국 정식 양식
            const won = (n) => (Math.round(n) || 0).toLocaleString() + ' 원';
            const pad = (n) => String(n).padStart(2, '0');
            const ymd = `${today.getFullYear()}-${pad(today.getMonth()+1)}-${pad(today.getDate())}`;
            const ymd8 = `${today.getFullYear()}${pad(today.getMonth()+1)}${pad(today.getDate())}`;
            // 영수증번호: YYYYMMDD + 당일 일련번호(4자리), localStorage로 매일 1부터 누적
            const serialKey = 'receiptSerial_' + ymd8;
            let serial = parseInt(localStorage.getItem(serialKey) || '0', 10) + 1;
            try { localStorage.setItem(serialKey, String(serial)); } catch (e) {}
            const receiptNo = ymd8 + String(serial).padStart(4, '0');
            const extra = this.extraPayTotal;                       // ③ 비급여 및 전액본인부담금
            const copay = this.copayAmount;                         // 총수납금액(①+③)
            const insuredCopay = Math.max(0, copay - extra);        // ① 본인부담금
            const gongdan = this.insuranceAmount;                   // ② 보험자부담금
            const grand = this.grandTotal;                          // 약제비총액(①+②+③)
            const days = this.maxDays;
            const hr = this.currentHour;
            const isNight = (hr >= 18 || hr < 9);                    // 야간(시간외)
            const isHolidayDay = (this.dayType === 'holiday');      // 공휴일
            const chk = (on) => on ? '√' : '&nbsp;&nbsp;';
            const receiptHtml = `
  <div class="receipt">
    <div class="r-title">약제비 계산서·영수증 <span class="r-form">[별지 제11호 서식]</span></div>
    <table class="r-grid"><tr>
      <td class="r-col">
        <table class="rt">
          <tr><th>영수증번호</th><td colspan="2">${receiptNo}</td></tr>
          <tr><td colspan="3" class="r-date">${ymd} &nbsp;&nbsp; 야간(${chk(isNight)}) &nbsp; 공휴일(${chk(isHolidayDay)})</td></tr>
          <tr><th>환자성명</th><td colspan="2">${esc(patientName) || '-'}</td></tr>
          <tr><th>투약일수</th><td colspan="2">${days ? days + ' 일' : '-'}</td></tr>
          <tr><th>약제비총액<span class="r-sup">①+②+③</span></th><td colspan="2">${won(grand)}</td></tr>
          <tr><th>본인부담금 ①</th><td colspan="2">${won(insuredCopay)}</td></tr>
          <tr><th>보험자부담금 ②</th><td colspan="2">${won(gongdan)}</td></tr>
        </table>
      </td>
      <td class="r-col">
        <table class="rt">
          <tr><th colspan="2">비급여및전액본인부담금③</th><td>${won(extra)}</td></tr>
          <tr><th rowspan="4" class="r-vlabel">총수납금액<br>(①+③)</th><th>카드</th><td>&nbsp;</td></tr>
          <tr><th>현금영수증</th><td>&nbsp;</td></tr>
          <tr><th>현금</th><td>&nbsp;</td></tr>
          <tr><th>합계</th><td class="r-pay">${won(copay)}</td></tr>
          <tr><th rowspan="2" class="r-vlabel">현금영수증</th><th>신분확인번호</th><td>-</td></tr>
          <tr><th>현금승인번호</th><td>&nbsp;</td></tr>
        </table>
      </td>
      <td class="r-col">
        <table class="rt">
          <tr><th>사업자등록번호</th><td>${esc(PHARMACY_INFO.bizNo)}</td></tr>
          <tr><th>사업자소재지</th><td>${esc(PHARMACY_INFO.address)}</td></tr>
          <tr><th>상호</th><td>${esc(PHARMACY_INFO.name)}</td></tr>
          <tr><th>성명</th><td class="r-stamp-cell">${esc(PHARMACY_INFO.owner)}${STAMP_SVG}</td></tr>
          <tr><th>발행일</th><td>${ymd}</td></tr>
        </table>
      </td>
    </tr></table>
    <div class="r-notes">
      <p>* 이 계산서/영수증은 소득세법상 의료비 또는 조세특례제한법에 의한 현금영수증(현금영수증 번호가 기재된 경우) 공제신청에 사용할 수 있습니다. 다만, 지출증빙용으로 발급된 현금영수증(지출증빙)은 공제신청에 사용할 수 없습니다.</p>
      <p>* 이 계산서 영수증에 대한 세부내역을 요구할 수 있습니다.</p>
      <p>* 전액본인부담금이란 국민건강보험법 시행규칙 별표5의 규정에 의한 요양급여비용의 본인전액부담항목 비용을 말합니다.</p>
    </div>
  </div>`;

            // 카드 HTML 생성
            const cardColors = ['#1d6fad','#2d7f3a','#a3440e','#6b2fa0','#a0522d','#1a7a7a','#8b1a1a'];
            // 코드로 DB의 정확한 약품명을 찾아 표시 (입력/OCR 오타 보정)
            const counselLocalDb = loadLocalDrugDb();
            const resolveDrugName = (drug) => {
                const c9 = normCode(drug.code || '');
                if (c9) {
                    if (counselLocalDb[c9] && counselLocalDb[c9].name) return counselLocalDb[c9].name;
                    const dbHit = DRUG_DB.find(x => normCode(x.code) === c9);
                    if (dbHit && dbHit.name) return dbHit.name;
                }
                return drug.name;
            };
            const cards = activeDrugs.map((drug, i) => {
                const displayName = resolveDrugName(drug);
                const c = findCounseling(displayName) || findCounseling(drug.name);
                const color = cardColors[i % cardColors.length];
                const imgFile = (typeof PILL_IMAGES !== 'undefined') ? PILL_IMAGES[normCode(drug.code || '')] : null;
                const doseDesc = drug.dosePerTime && drug.timesPerDay && drug.totalDays
                    ? `1회 ${drug.dosePerTime}개(정/포/ml)씩, 1일 ${drug.timesPerDay}회, ${drug.totalDays}일분`
                    : '';
                return `
                <div class="drug-card">
                    <div class="card-header" style="background:${color}">
                        <span class="card-name">${displayName.replace(/\(.*?\)/g,'').replace(/_\(.*?\)/g,'').trim()}</span>
                        ${c ? `<span class="card-ingredient">${c.name}</span>` : ''}
                    </div>
                    <div class="card-body">
                        ${imgFile ? `<div style="text-align:center;margin-bottom:3px"><img src="pills/${imgFile}" style="max-height:55px;max-width:85%;border:1px solid #ddd;border-radius:3px" onerror="this.style.display='none'"></div>` : ''}
                        ${c ? `
                        <table class="info-table">
                            <tr><th>효&nbsp;&nbsp;&nbsp;능</th><td>${c.efficacy}</td></tr>
                            <tr><th>성분/함량</th><td>${c.ingredient}</td></tr>
                            <tr><th>모&nbsp;&nbsp;&nbsp;양</th><td>${c.shape}</td></tr>
                            ${doseDesc ? `<tr><th>복 용 량</th><td><strong>${doseDesc}</strong></td></tr>` : ''}
                            <tr><th>복 용 법</th><td>${c.method}</td></tr>
                            <tr><th>보 관 법</th><td>${c.storage}</td></tr>
                            <tr><th>부 작 용</th><td>${c.sideEffects}</td></tr>
                        </table>
                        <div class="precautions">
                            <span class="prec-label">⚠ 주의사항</span> ${c.precautions}
                        </div>
                        ` : `
                        <div class="no-data">
                            ${doseDesc ? `<p><strong>${doseDesc}</strong></p>` : ''}
                            <p style="color:#888;font-size:10px">복약지도 정보를 준비 중입니다.</p>
                        </div>
                        `}
                    </div>
                </div>`;
            }).join('');

            const html = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="UTF-8">
<base href="${location.href}">
<title>복약안내문</title>
<style>
  @page { size: A4 portrait; margin: 8mm 8mm 8mm 8mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif; }
  body { font-size: 10px; color: #222; }
  .page-header { text-align: center; margin-bottom: 5mm; padding-bottom: 3mm; border-bottom: 2px solid #333; }
  .page-header h1 { font-size: 16px; font-weight: bold; letter-spacing: 4px; }
  .page-header .patient-name { font-size: 14px; font-weight: bold; color: #1d6fad; margin-top: 3px; }
  .page-header .sub { font-size: 10px; color: #555; margin-top: 2px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; }
  .drug-card { border: 1px solid #ccc; border-radius: 3px; overflow: hidden; page-break-inside: avoid; }
  .card-header { padding: 3px 6px; display: flex; align-items: baseline; gap: 5px; }
  .card-name { font-size: 11px; font-weight: bold; color: #fff; flex-shrink: 0; }
  .card-ingredient { font-size: 9px; color: rgba(255,255,255,0.85); }
  .card-body { padding: 4px 5px; }
  .info-table { width: 100%; border-collapse: collapse; font-size: 9px; }
  .info-table th { width: 52px; color: #444; font-weight: 600; text-align: left; padding: 1.5px 3px; white-space: nowrap; vertical-align: top; }
  .info-table td { padding: 1.5px 3px; color: #222; vertical-align: top; line-height: 1.4; }
  .info-table tr:nth-child(odd) td, .info-table tr:nth-child(odd) th { background: #f9f9f9; }
  .precautions { margin-top: 3px; background: #fff8e8; border-left: 3px solid #f0a500; padding: 3px 5px; font-size: 9px; line-height: 1.4; color: #555; }
  .prec-label { font-weight: bold; color: #c07000; }
  .no-data { padding: 6px; color: #666; font-size: 9px; }
  .receipt { margin-top: 6mm; border: 2px solid #1a1a1a; page-break-inside: avoid; }
  .receipt .r-title { text-align: center; font-size: 13px; font-weight: bold; letter-spacing: 2px; padding: 4px 0; border-bottom: 2px solid #1a1a1a; }
  .receipt .r-title .r-form { font-size: 11px; font-weight: bold; letter-spacing: 0; margin-left: 4px; }
  .receipt .r-grid { width: 100%; border-collapse: collapse; table-layout: fixed; }
  .receipt .r-grid > tbody > tr > .r-col { border-right: 2px solid #1a1a1a; padding: 0; vertical-align: top; }
  .receipt .r-grid > tbody > tr > .r-col:last-child { border-right: none; }
  .receipt .r-grid > tbody > tr > .r-col:nth-child(1) { width: 38%; }
  .receipt .r-grid > tbody > tr > .r-col:nth-child(2) { width: 34%; }
  .receipt .r-grid > tbody > tr > .r-col:nth-child(3) { width: 28%; }
  .receipt .rt { width: 100%; height: 100%; border-collapse: collapse; font-size: 10px; }
  .receipt .rt th, .receipt .rt td { border: 0.7px solid #777; padding: 3px 5px; text-align: center; vertical-align: middle; line-height: 1.3; }
  .receipt .rt th { background: #fafafa; color: #222; font-weight: 600; white-space: nowrap; }
  .receipt .rt td { text-align: right; }
  .receipt .r-date { text-align: center !important; font-weight: 600; }
  .receipt .r-sup { font-size: 8px; color: #555; margin-left: 2px; vertical-align: middle; }
  .receipt .r-vlabel { writing-mode: horizontal-tb; white-space: normal; font-size: 9px; }
  .receipt .r-pay { color: #c00; font-weight: bold; font-size: 12px; }
  .receipt .rt .r-col3 td, .receipt .r-grid .r-col:nth-child(3) .rt td { text-align: left; font-size: 9px; }
  .receipt .r-stamp-cell { white-space: nowrap; }
  .receipt .r-seal { display: inline-block; width: 34px; height: 34px; vertical-align: middle; margin-left: 4px; transform: rotate(-7deg); -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .receipt .r-notes { padding: 4px 8px; font-size: 8.5px; color: #333; line-height: 1.5; border-top: 1px solid #999; }
  .receipt .r-notes p { margin: 1px 0; }
  .page-footer { margin-top: 5mm; text-align: center; font-size: 9px; color: #888; border-top: 1px solid #ccc; padding-top: 2mm; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style>
</head>
<body>
  <div class="page-header">
    <h1>복 약 안 내 문</h1>
    ${nameHtml}
    <div class="sub">${esc(PHARMACY_INFO.name)} &nbsp;|&nbsp; 발행일: ${dateStr} &nbsp;|&nbsp; 총 ${activeDrugs.length}가지 약품</div>
  </div>
  <div class="grid">${cards}</div>
  ${receiptHtml}
  <div class="page-footer">본 복약안내문은 복약지도를 보조하기 위한 자료입니다. 궁금한 사항은 약사에게 문의하세요.</div>
  <script>window.onload = function(){ window.print(); }<\/script>
</body>
</html>`;

            const w = window.open('', '_blank');
            w.document.write(html);
            w.document.close();
        },

        addDrugRow() {
            this.drugs.push(createEmptyDrug());
        },

        removeDrugRow() {
            if (this.drugs.length > 1) {
                this.drugs.pop();
                this.autoDetectOptions();
            }
        },

        clearAllDrugs() {
            this.drugs = [createEmptyDrug()];
            this.autoDetectOptions();
        },

        // 약품 목록 기반 조제 옵션 자동 감지
        autoDetectOptions() {
            const named = this.drugs.filter(d => d.name);
            if (named.length === 0) {
                this.hasNarcotic = false;
                this.hasTopical = false;
                this.topicalOnly = false;
                this.injectionOnly = false;
                this.recalcAll();
                return;
            }

            // 마약류 감지
            this.hasNarcotic = named.some(d => isNarcoticDrug(d.name));

            // 약품 유형별 분류
            const categories = named.map(d => classifyDrug(d.name, d.route));
            const hasOral = categories.includes('oral');
            const hasTopical = categories.includes('topical');          // 진짜 외용제(크림·연고·패치·점안 등)
            const hasInjection = categories.includes('injection');      // 약국조제 주사제
            const hasSelfInj = categories.includes('self_injection');   // 자가투여주사

            if (!hasOral && hasTopical && !hasInjection) {
                // 외용제만 (자가주사 동반해도 단독 F로 동일 처리)
                this.topicalOnly = true;
                this.injectionOnly = false;
                this.hasTopical = false;
            } else if (!hasOral && !hasTopical && hasSelfInj && !hasInjection) {
                // 자가주사제만 단독 → 자가투여주사 조제료(F, 외용단일과 동일)
                this.topicalOnly = true;
                this.injectionOnly = false;
                this.hasTopical = false;
            } else if (!hasOral && !hasTopical && !hasSelfInj && hasInjection) {
                // 약국조제 주사제만
                this.injectionOnly = true;
                this.topicalOnly = false;
                this.hasTopical = false;
            } else if (hasOral && hasTopical) {
                // 내복약 + 외용제 → 외용제 포함(H가산). 자가주사가 끼어도 자가주사분은 미가산
                this.hasTopical = true;
                this.topicalOnly = false;
                this.injectionOnly = false;
            } else {
                // 내복약만, 또는 내복약+자가주사(자가주사 미가산) 등
                this.hasTopical = false;
                this.topicalOnly = false;
                this.injectionOnly = false;
            }

            this.recalcAll();
        },

        recalcAll() {
            // 만6세미만 + 1~2일분 → 가루약가산 자동 해제
            if (this.age !== null && this.age < 6 && this.maxDays > 0 && this.maxDays <= 2) {
                if (this.isPowder) this.isPowder = false;
            }

            const hour = this.currentHour;
            const age = this.age !== null ? this.age : 30;

            const inp = {
                date: feeDateKey(),
                days: this.maxDays,
                age: age,
                hour: hour,
                isHoliday: this.dayType === 'holiday',
                isSaturday: this.dayType === 'saturday',
                isPowder: this.isPowder,
                powderDays: this.powderDays || 0,
                hasNarcotic: this.hasNarcotic,
                hasTopical: this.hasTopical,
                hasInjection: false,
                topicalOnly: this.topicalOnly,
                injectionOnly: this.injectionOnly,
                isNonFaceToFace: this.isNonFaceToFace,
                isMoonlightPharmacy: this.isMoonlight,
            };

            this.calcResult = calculate(inp);
        },

        // 전체 초기화 (새 처방)
        // ── 환자 이름 라벨 (알리미팜 왼쪽 샘플: 이름 / 9세 / 남 / 1일 2회(30일분) / 날짜 / 윤약국 / 전화) ──
        // 용법은 시럽을 뺀 내복약 기준: 1일 횟수·일수 중 가장 큰 값
        get patientLabel() {
            const oral = this.drugs.filter(d => d.name && !isSyrupDrug(d) && !this.labelOn(d)
                                              && classifyDrug(d.name, d.route) === 'oral');
            const n = Math.max(0, ...oral.map(d => Number(d.timesPerDay) || 0));
            const days = Math.max(0, ...oral.map(d => Number(d.totalDays) || 0));
            const t = new Date();
            const ageSex = [this.age !== null ? `${this.age}세` : '', this.patientSex].filter(Boolean).join(' / ');
            return {
                show: this.drugs.some(d => d.name),
                name: (this.patientName || '').trim(),
                ageSex,
                freq: (n && days) ? `1일 ${n}회(${days}일분)` : '',
                date: `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`,
            };
        },

        // ── 라벨 도우미 연결·인쇄 ──
        async checkHelper() {
            try {
                const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 1500);
                const r = await fetch(LABEL_HELPER_URL + '/health', { signal: ctl.signal });
                clearTimeout(t);
                const j = await r.json();
                this.helper = (j && j.app === 'yoon-label-helper') ? j : null;
            } catch (e) { this.helper = null; }
        },
        // 인쇄할 라벨 그림들 (환자 라벨 → 시럽 라벨 순)
        labelImages() {
            const dpmm = (this.helper && this.helper.dots_per_mm) || 8;
            const imgs = [];
            const P = this.patientLabel;
            if (P.show && this.patientLabelOn) {
                imgs.push(canvasToMono(drawLabelCanvas([
                    { text: P.name || '', size: 4.2, bold: true },
                    { text: P.ageSex, size: 2.6 }, { text: P.freq, size: 2.6 }, { text: P.date, size: 2.6 },
                    { text: '윤약국', size: 3.0, bold: true, invert: true }, { text: 'T.03180779975', size: 2.6 },
                ], dpmm)));
            }
            for (const r of this.labelRows) {
                if (!this.labelOn(r.d)) continue;
                const L = this.labelLines(r.d);
                imgs.push(canvasToMono(drawLabelCanvas([
                    { text: L.name, size: 4.2, bold: true }, { text: L.cat, size: 2.6 }, { text: L.drug, size: 2.6 },
                    { text: L.freq, size: 2.6 }, { text: L.dose, size: 3.4, bold: true },
                    { text: L.store, size: 2.6 }, { text: L.date, size: 2.6 },
                ], dpmm)));
            }
            return imgs;
        },
        async sendLabels(labels, raw) {
            const r = await fetch(LABEL_HELPER_URL + '/print', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ labels, raw: !!raw }),
            });
            const j = await r.json().catch(() => ({}));
            if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
            return j;
        },
        // «완료 (새 처방)»: 도우미가 있는 PC면 라벨을 뽑고 다음 처방으로
        async completeRx() {
            if (this.labelBusy) return;
            await this.checkHelper();
            const named = this.drugs.some(d => d.name);
            if (this.helper && named) {
                const missing = this.labelRows.filter(r => this.labelOn(r.d) && !(r.d.dosePerTime && r.d.timesPerDay && r.d.totalDays));
                if (missing.length && !confirm(`1회량·횟수·일수가 빈 시럽이 ${missing.length}개 있습니다.\n그래도 라벨을 뽑고 완료할까요?`)) return;
                const imgs = this.labelImages();
                if (imgs.length) {
                    this.labelBusy = true;
                    try {
                        await this.sendLabels(imgs, false);
                        this.labelMsg = `✓ 라벨 ${imgs.length}장 인쇄 보냄`;
                    } catch (e) {
                        this.labelBusy = false;
                        if (!confirm('라벨 인쇄 실패: ' + e.message + '\n\n라벨 없이 다음 처방으로 넘어갈까요?')) return;
                        this.labelMsg = '⚠ 라벨 인쇄 실패: ' + e.message;
                    }
                    this.labelBusy = false;
                }
            }
            const msg = this.labelMsg;
            this.resetAll();
            this.labelMsg = msg;
            setTimeout(() => { if (this.labelMsg === msg) this.labelMsg = ''; }, 6000);
        },
        // 위치 맞추기용 눈금 1장 (보정 없이 그대로)
        async printRuler() {
            await this.checkHelper();
            if (!this.helper) { alert('이 PC에서 라벨 도우미가 켜져 있지 않습니다.'); return; }
            this.rulerCount += 1;
            const dpmm = this.helper.dots_per_mm || 8;
            const cv = drawRulerCanvas(dpmm, this.helper.print_width_mm || 72, 38.5, String(this.rulerCount));
            try { await this.sendLabels([canvasToMono(cv)], true); this.labelMsg = `✓ 눈금 ${this.rulerCount}번 보냄`; }
            catch (e) { this.labelMsg = '⚠ 눈금 인쇄 실패: ' + e.message; }
        },

        // ── 시럽 라벨 ──
        // 라벨 대상 = 시럽으로 판정된 약 + «포함»을 직접 켠 약 (끈 약은 목록에 남기되 회색)
        get labelRows() {
            return this.drugs
                .map((d, idx) => ({ d, idx }))
                .filter(({ d }) => d.name && (isSyrupDrug(d) || this.labelOn(d) === true));
        },
        labelOn(d) {
            if (d.labelOn !== undefined) return d.labelOn;
            const v = labelPref('on', d.code);
            return v === null ? isSyrupDrug(d) : v === '1';
        },
        setLabelOn(d, on) { d.labelOn = on; saveLabelPref('on', d.code, on ? '1' : '0'); },
        labelCat(d) {
            if (d.labelCat !== undefined) return d.labelCat;
            return labelPref('cat', d.code) || '';
        },
        setLabelCat(d, v) { d.labelCat = v; saveLabelPref('cat', d.code, v); },
        labelStore(d) {
            if (d.labelStore !== undefined) return d.labelStore;
            return labelPref('store', d.code) || '실온';
        },
        setLabelStore(d, v) { d.labelStore = v; saveLabelPref('store', d.code, v); },
        labelLines(d) {
            const n = Number(d.timesPerDay) || 0, days = Number(d.totalDays) || 0, dose = Number(d.dosePerTime) || 0;
            const t = new Date();
            const date = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
            return {
                name: (this.patientName || '').trim(),
                cat: this.labelCat(d),
                drug: labelDrugName(d.name),
                freq: (n && days) ? `1일 ${n}회(${days}일분)` : '',
                dose: dose ? `1회 ${fmtNum(dose)}ml씩` + ((n && days) ? `(${fmtNum(Math.round(dose * n * days * 100) / 100)})` : '') : '',
                store: this.labelStore(d),
                date,
            };
        },

        resetAll() {
            this.patientName = '';
            this.nameKorean = true;
            this.patientSex = '';
            this.patientLabelOn = true;
            this.labelMsg = '';
            this.birthDate = '';
            this.age = null;
            this.ocrStatus = '';
            this.issuingHospital = '';
            this.issuingHospitalCode = '';
            this.isPremature = false;
            this.insuranceType = 'health';
            this.isMoonlight = false;
            this.isNonFaceToFace = false;
            this.noDispensingFee = false;
            this.drugs = [createEmptyDrug()];
            this.isPowder = false;
            this.powderDays = 0;
            this.hasNarcotic = false;
            this.hasTopical = false;
            this.topicalOnly = false;
            this.injectionOnly = false;
            this.copayManual = false;
            this.copayRate = 0.3;
            this.showDetail = false;
            this.refreshNow();
            this.recalcAll();
            // 스크롤 맨 위로 + 첫 약품명에 포커스
            window.scrollTo(0, 0);
            this.focusCell(0, 'name');
        },
    };
}
