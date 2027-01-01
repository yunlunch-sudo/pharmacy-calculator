"""심평원 약제급여목록 엑셀 → 계산기 약가 4개 파일 일괄 갱신.

사용: python scripts/update_prices.py <엑셀파일> <기준일 예: 2027.1.1>
다운로드: https://www.hira.or.kr/bbsDummy.do?pgmid=HIRAA030014050000 (공개용)

- web/js/drug_db_hira.js, ocr-backend/data/drug_db.json : 전체 목록을 새로 만든다 (산정불가 제외)
- web/js/drug_db.js, web/data/drugs.json : 목록에 있는 약의 price만 바꾼다 (비급여 note는 그대로)
실행 후 web/index.html 의 ?v= 와 web/sw.js 의 CACHE 를 올릴 것.
"""
import json
import re
import sys
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parent.parent
ROUTE = {"내복": "o", "외용": "t", "주사": "i"}


def read_list(path):
    ws = openpyxl.load_workbook(path, read_only=True, data_only=True).worksheets[0]
    it = ws.iter_rows(values_only=True)
    head = [str(h or "").replace("\n", "") for h in next(it)]
    col = {k: next(i for i, h in enumerate(head) if k in h) for k in ("투여", "주성분명", "제품코드", "제품명", "상한금액")}
    out = []
    for r in it:
        code = str(r[col["제품코드"]] or "").strip()
        price = r[col["상한금액"]]
        if not code.isdigit() or not isinstance(price, (int, float)):
            continue
        out.append([code.zfill(9), str(r[col["제품명"]]).strip(), int(price),
                    ROUTE.get(r[col["투여"]], ""), str(r[col["주성분명"]] or "").strip()])
    return out


def main():
    rows = read_list(sys.argv[1])
    version = sys.argv[2]
    assert len(rows) > 15000, f"행이 너무 적음: {len(rows)}"
    dump = lambda x: json.dumps(x, ensure_ascii=False, separators=(",", ":"))
    (ROOT / "web/js/drug_db_hira.js").write_text(
        "// 자동생성 — scripts/update_prices.py. 손으로 고치지 말 것.\n"
        "// [보험코드, 제품명, 상한금액, 투여(o내복/t외용/i주사), 주성분]\n"
        f'const HIRA_DB_VERSION = "{version}";\n'
        f"const HIRA_DB_DATA = {dump(sorted(rows, key=lambda r: (r[1], r[0])))};\n", encoding="utf-8")
    (ROOT / "ocr-backend/data/drug_db.json").write_text(
        dump([{"code": r[0], "name": r[1], "price": r[2]} for r in rows]), encoding="utf-8")

    price = {r[0]: r[2] for r in rows}
    for rel in ("web/js/drug_db.js", "web/data/drugs.json"):
        p = ROOT / rel
        changed = []

        def sub(m):
            new = price.get(m[2].zfill(9))
            if new is None or m[5] in ("비보험", "비급여") or float(m[4]) == new:
                return m[0]
            changed.append((m[2], m[4], new))
            return f"{m[1]}{m[2]}{m[3]}{new}{m[0][m.end(4) - m.start():]}"

        text = re.sub(r'("code": ")([^"]*)(",\s*"price": )([\d.]+)(?:,\s*"note": "([^"]*)")?', sub, p.read_text(encoding="utf-8"))
        p.write_text(text, encoding="utf-8")
        print(rel, len(changed), changed)
    print("전체", len(rows))


if __name__ == "__main__":
    main()
