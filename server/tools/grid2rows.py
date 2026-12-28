# usage: grid2rows.py <grid json from get_spreadsheet> <out.jsonl>  ; appends rows as [rowNumber, [cells]]
import json, sys, re
src, out = sys.argv[1], sys.argv[2]
d = json.load(open(src))
d = d.get('content', d)
NUMLIKE = re.compile(r'^[-+]?[\d,]*\.?\d*(E[-+]?\d+)?%?$')
def conv(c):
    ev = c.get('effectiveValue')
    if not ev: return ''
    if 'stringValue' in ev: return ev['stringValue']
    if 'boolValue' in ev: return ev['boolValue']
    if 'errorValue' in ev: return c.get('formattedValue', '#ERROR!')
    n = ev.get('numberValue')
    f = (c.get('formattedValue') or '').strip()
    if f and not NUMLIKE.match(f.replace(' ', '')) and (re.search(r'[/:]', f) or re.search(r'[A-Za-z]{3}', f)) and not re.match(r'^[^\d]*[\d,.]+$', f):
        return {'d': round((n - 25569) * 86400000) - 8 * 3600000}
    if f.endswith('%'): return n
    return n
n = 0
import os
for sh in d['sheets']:
    title = sh.get('properties', {}).get('title')
    dest = os.path.join(out, title + '.jsonl') if os.path.isdir(out) else out
    with open(dest, 'a') as o:
        for blk in sh.get('data', []):
            r0 = blk.get('startRow', 0)
            for i, row in enumerate(blk.get('rowData', [])):
                vals = [conv(c) for c in row.get('values', [])]
                while vals and vals[-1] == '': vals.pop()
                if vals:
                    o.write(json.dumps([r0 + i + 1, vals], ensure_ascii=False) + '\n'); n += 1
print(n, 'rows')
