#!/usr/bin/env python3
"""전 과목 확인문제(data/drill/*.json)만 A4 한 권 PDF로 만든다.
   python3 tools/make-drill-book.py           → 문제·정답 분리판: books/drills.pdf + ../인쇄용_책/전과목_확인문제.pdf
   python3 tools/make-drill-book.py --filled  → 정답 채움판(노란 상자·빨간 글씨): books/drills-filled.pdf + ../인쇄용_책/전과목_확인문제_정답채움.pdf
   구성: 표지 → 과목별 확인문제(빈칸·O/X·짧은 답, 2단) [→ 분리판은 과목별 정답]
"""
import html, json, re, shutil, subprocess, sys, tempfile
import unicodedata as ud
from pathlib import Path

FILLED = '--filled' in sys.argv
ROOT = Path(__file__).resolve().parent.parent
OUT_SITE = ROOT / 'books' / ('drills-filled.pdf' if FILLED else 'drills.pdf')
OUT_BOOK = ROOT.parent / '인쇄용_책' / ('전과목_확인문제_정답채움.pdf' if FILLED else '전과목_확인문제.pdf')
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
BLANK = re.compile(r'\[\[(.+?)\]\]')

exam = json.loads((ROOT / 'data/exam.json').read_text())


def inline(t):
    t = html.escape(t)
    t = re.sub(r'\*\*(.+?)\*\*', r'<b>\1</b>', t)
    return t.replace('\n', '<br>')


def q_html(it):
    t = it['q']
    if FILLED:
        if it['k'] == 'blank':
            chunks = []
            pos = 0
            for m in BLANK.finditer(t):
                chunks.append(inline(t[pos:m.start()]))
                raw_ans = m.group(1)
                ans_txt = inline(raw_ans)
                cls = 'bl-ans bl-short' if len(raw_ans) <= 12 else 'bl-ans'
                chunks.append(f'<span class="{cls}">{ans_txt}</span>')
                pos = m.end()
            chunks.append(inline(t[pos:]))
            t = ''.join(chunks)
        else:
            t = inline(t)
        extra = ''
        if it['k'] == 'ox':
            ans_ox = html.escape(it.get('a', ''))
            why = f'<span class="ox-why">{inline(it["why"])}</span>' if it.get('why') else ''
            extra = f'<div class="ox-ans"><span class="bl-ans ox-badge">{ans_ox}</span>{why}</div>'
        elif it['k'] == 'qa':
            ans_qa = inline(it.get('a', ''))
            why = f'<div class="qa-why">{inline(it["why"])}</div>' if it.get('why') else ''
            extra = f'<div class="qa-ans">{ans_qa}{why}</div>'
        return t, extra

    if it['k'] == 'blank':
        t = BLANK.sub(lambda m: '\u0000' + str(max(4, min(14, len(m.group(1))))) + '\u0001', t)
        t = inline(t)
        t = re.sub('\u0000(\\d+)\u0001', lambda m: f'<span class="bl" style="min-width:{int(m.group(1)) * 1.05 + 1.5:.1f}em"></span>', t)
    else:
        t = inline(t)
    extra = ''
    if it['k'] == 'ox':
        extra = '<div class="ox">( O / X )</div>'
    elif it['k'] == 'qa':
        extra = '<div class="lines"><i></i><i></i></div>'
    return t, extra


def a_html(it):
    if it['k'] == 'blank':
        body = ' / '.join(BLANK.findall(it['q']))
    else:
        body = it.get('a', '')
    s = f'<b>{inline(body)}</b>' if it['k'] == 'blank' else inline(body)
    if it.get('why'):
        s += f'<span class="why"> — {inline(it["why"])}</span>'
    return s


parts_q, parts_a, toc = [], [], []
total = 0
for subj in exam['subjects']:
    data = json.loads((ROOT / f"data/drill/{subj['code']}.json").read_text())
    titles = {d['file'].replace('　', ' '): d.get('title', '') for d in subj.get('docs', [])}
    titles = {ud.normalize('NFC', k): v for k, v in titles.items()}
    n = 0
    qs, ans = [], []
    for file, sets in data['docs'].items():
        doc_title = titles.get(ud.normalize('NFC', file), Path(file).stem)
        qs.append(f'<h3 class="doc">{inline(doc_title)}</h3>')
        ans.append(f'<h4 class="doc">{inline(doc_title)}</h4>')
        for s in sets:
            items = s.get('items') or []
            if not items:
                continue
            st = s.get('title') or s.get('label') or ''
            if st:
                qs.append(f'<div class="set">{inline(st)}</div>')
            for it in items:
                n += 1
                t, extra = q_html(it)
                qs.append(f'<div class="q"><b class="no">{n}.</b><div class="body">{t}{extra}</div></div>')
                if not FILLED:
                    ans.append(f'<div class="a"><b class="no">{n}.</b> {a_html(it)}</div>')
    total += n
    toc.append((subj['subject'], n))
    sh_tag = '<span class="tag tag-filled">정답 채움</span>' if FILLED else '<span class="tag">확인문제</span>'
    sh_desc = f'빈칸 채우기 · O/X · 짧은 답 — {n}문제 · 빈칸에 정답 바로 표시' if FILLED else f'빈칸 채우기 · O/X · 짧은 답 — {n}문제 · 정답은 책 뒤쪽'
    parts_q.append(f'''<section class="subj"><header class="sh">{sh_tag}<h1>{subj["subject"]}</h1><p>{sh_desc}</p></header>
<div class="cols">{"".join(qs)}</div></section>''')
    if not FILLED:
        parts_a.append(f'<section class="ans"><h2>{subj["subject"]} 정답 <small>{n}문제</small></h2><div class="cols3">{"".join(ans)}</div></section>')

toc_html = ''.join(f'<li><span>{s}</span><span>{n}문제</span></li>' for s, n in toc)
page_title = '전 과목 확인문제 (정답 채움)' if FILLED else '전 과목 확인문제'
cover_h1 = '전 과목 확인문제'
cover_badge = '<p class="cover-badge">정답 채움판 · 암기·복습용</p>' if FILLED else ''
cover_sub = '빈칸 채우기 · O/X · 짧은 답 — 노란 상자 안에 빨간색 정답 표시' if FILLED else '빈칸 채우기 · O/X · 짧은 답 — 정답은 책 뒤쪽'
ansbook_html = '' if FILLED else f'<section class="ansbook"><header><span class="tag">정답</span><h1>확인문제 정답</h1></header>{"".join(parts_a)}</section>'

doc = f'''<!doctype html><html lang="ko"><meta charset="utf-8"><title>{page_title}</title><style>
@page {{ size: A4; margin: 13mm 12mm 14mm; @bottom-center {{ content: counter(page); font-size: 8.5pt; color: #777; }} }}
@page cover {{ margin: 0; @bottom-center {{ content: none; }} }}
* {{ box-sizing: border-box; }}
body {{ font-family: "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; color: #111; margin: 0; font-size: 9.6pt; line-height: 1.58; -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
.cover {{ page: cover; height: 297mm; padding: 55mm 24mm 0; position: relative; }}
.cover .k {{ font-size: 12pt; color: #555; letter-spacing: .05em; margin: 0; }}
.cover h1 {{ font-size: 40pt; margin: 6mm 0 2mm; letter-spacing: -.03em; }}
.cover .cover-badge {{ display: inline-block; margin: 0 0 4mm; padding: 2mm 4.5mm; background: #fff3a1; border: 1.2pt solid #d9a404; border-radius: 4pt; color: #c62828; font-size: 12.5pt; font-weight: 700; }}
.cover .sub {{ font-size: 13.5pt; margin: 0 0 16mm; color: #333; }}
.cover ol {{ list-style: none; padding: 0; margin: 0; width: 110mm; border-top: 1.6pt solid #111; }}
.cover li {{ display: flex; justify-content: space-between; padding: 3.2mm 1mm; border-bottom: .5pt solid #bbb; font-size: 13pt; }}
.cover li span:last-child {{ color: #555; font-variant-numeric: tabular-nums; }}
.cover .tot {{ margin-top: 5mm; font-size: 11pt; color: #444; }}
.cover .name {{ position: absolute; left: 24mm; bottom: 40mm; display: flex; gap: 4mm; align-items: flex-end; font-size: 12pt; }}
.cover .name i {{ display: block; width: 70mm; border-bottom: 1pt solid #111; height: 7mm; }}
.subj, .ansbook {{ break-before: page; }}
.sh {{ border-bottom: 2pt solid #111; padding-bottom: 2.5mm; margin-bottom: 4mm; }}
.tag {{ display: inline-block; background: #111; color: #fff; font-size: 8.5pt; font-weight: 700; padding: 1pt 7pt; border-radius: 3pt; }}
.tag.tag-filled {{ background: #fff3a1; color: #c62828; border: .8pt solid #d9a404; }}
.sh h1 {{ font-size: 22pt; margin: 2mm 0 1mm; letter-spacing: -.02em; }}
.sh p {{ margin: 0; color: #555; font-size: 9pt; }}
.cols {{ column-count: 2; column-gap: 7mm; column-rule: .5pt solid #ccc; }}
h3.doc {{ font-size: 11pt; margin: 3mm 0 1.5mm; padding: 1.2mm 2.5mm; background: #f1f1f1; border-left: 2.5pt solid #111; break-after: avoid; break-inside: avoid; }}
h3.doc:first-child {{ margin-top: 0; }}
.set {{ font-size: 8.8pt; font-weight: 700; color: #333; margin: 2.5mm 0 1.2mm; border-bottom: .5pt dashed #999; break-after: avoid; }}
.q {{ display: grid; grid-template-columns: 7mm 1fr; break-inside: avoid; margin: 0 0 2.4mm; }}
.no {{ font-weight: 700; }}
.bl {{ display: inline-block; border-bottom: .8pt solid #111; height: 1.1em; vertical-align: -0.25em; margin: 0 1pt; }}
.bl-ans {{ display: inline; background: #fff3a1; color: #c62828; font-weight: 700; border: .65pt solid #d9a404; border-radius: 2.2pt; padding: 0.4pt 3.2pt; margin: 0 1pt; box-decoration-break: clone; -webkit-box-decoration-break: clone; }}
.bl-short {{ display: inline-block; white-space: nowrap; line-height: 1.28; padding: 0.3pt 3.2pt; }}
.ox {{ text-align: right; color: #444; font-size: 9pt; }}
.ox-ans {{ margin-top: 1mm; font-size: 8.8pt; line-height: 1.45; }}
.ox-badge {{ display: inline-block; min-width: 1.6em; text-align: center; margin-right: 4pt; }}
.ox-why {{ color: #444; }}
.qa-ans {{ margin-top: 1.2mm; background: #fff3a1; color: #c62828; font-weight: 600; border: .65pt solid #d9a404; border-radius: 2.5pt; padding: 1.2mm 2.2mm; font-size: 8.9pt; line-height: 1.48; }}
.qa-ans b {{ color: #b71c1c; font-weight: 800; }}
.qa-why {{ color: #444; font-weight: 400; margin-top: .8mm; font-size: 8.4pt; }}
.lines i {{ display: block; border-bottom: .5pt solid #aaa; height: 6.5mm; }}
.ansbook > header {{ border-bottom: 2pt solid #111; margin-bottom: 4mm; padding-bottom: 2mm; }}
.ansbook > header h1 {{ font-size: 22pt; margin: 2mm 0 0; }}
.ans {{ margin-bottom: 5mm; }}
.ans h2 {{ font-size: 13pt; margin: 0 0 2mm; padding: 1mm 2.5mm; background: #111; color: #fff; break-after: avoid; }}
.ans h2 small {{ font-size: 9pt; font-weight: 400; opacity: .8; }}
.cols3 {{ column-count: 2; column-gap: 6mm; font-size: 8.6pt; line-height: 1.45; }}
h4.doc {{ font-size: 9pt; margin: 2mm 0 1mm; color: #333; border-bottom: .5pt solid #999; break-after: avoid; }}
.a {{ break-inside: avoid; margin: 0 0 1.1mm; }}
.why {{ color: #444; }}
</style><body>
<section class="cover"><p class="k">{html.escape(exam.get("title", ""))}</p><h1>{cover_h1}</h1>{cover_badge}<p class="sub">{cover_sub}</p>
<ol>{toc_html}</ol><p class="tot">모두 {total}문제</p><div class="name"><span>이름</span><i></i></div></section>
{"".join(parts_q)}
{ansbook_html}
</body></html>'''

tmp = Path(tempfile.mkdtemp(prefix='drillbook-'))
src = tmp / 'drills.html'
src.write_text(doc)
pdf = tmp / 'drills.pdf'
subprocess.run([CHROME, '--headless=new', '--disable-gpu', f'--user-data-dir={tmp}/p', '--no-pdf-header-footer',
                f'--print-to-pdf={pdf}', src.as_uri()], check=True, capture_output=True, timeout=180)
OUT_SITE.parent.mkdir(exist_ok=True)
OUT_BOOK.parent.mkdir(exist_ok=True)
shutil.copy(pdf, OUT_SITE)
shutil.copy(pdf, OUT_BOOK)
if '--keep-html' in sys.argv:
    shutil.copy(src, OUT_BOOK.with_suffix('.html'))
shutil.rmtree(tmp, ignore_errors=True)
print(f'{total}문제 · {OUT_SITE.stat().st_size / 1048576:.2f}MB → {OUT_SITE} , {OUT_BOOK}')
