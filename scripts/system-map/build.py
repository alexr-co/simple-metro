import math, json, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import *
def bends(a,b):
    k=(mid(a),mid(b))
    if k in BENDS: return BENDS[k]
    if (k[1],k[0]) in BENDS: return list(reversed(BENDS[(k[1],k[0])]))
    return []
# lines per station pair (dedupe Silver branches)
seg_lines={}
for r,codes in ROUTES.items():
    for a,b in zip(codes,codes[1:]):
        key=frozenset((mid(a),mid(b)))
        seg_lines.setdefault(key,set()).add(LINE_OF[r])
def seg_offset(line,a,b):
    ls=sorted(seg_lines[frozenset((mid(a),mid(b)))], key=RANK.index)
    return (ls.index(line)-(len(ls)-1)/2)*PITCH
def inter(p1,d1,p2,d2):
    # intersect lines p1+t*d1 and p2+s*d2
    den=d1[0]*d2[1]-d1[1]*d2[0]
    if abs(den)<1e-9: return None
    t=((p2[0]-p1[0])*d2[1]-(p2[1]-p1[1])*d2[0])/den
    return (p1[0]+t*d1[0], p1[1]+t*d1[1])
def offset_route(r):
    codes=ROUTES[r]; line=LINE_OF[r]
    pts=[]; subs=[]   # base points with station code or None; per sub-segment offset
    for i,c in enumerate(codes):
        pts.append((P(c),c))
        if i<len(codes)-1:
            d=seg_offset(line,c,codes[i+1])
            for bp in bends(c,codes[i+1]): subs.append(d); pts.append((bp,None))
            subs.append(d)
    out=[]
    for i,(p,c) in enumerate(pts):
        segs=[]
        if i>0: segs.append((pts[i-1][0],p,subs[i-1]))
        if i<len(pts)-1: segs.append((p,pts[i+1][0],subs[i]))
        lines=[]
        for a,b,d in segs:
            dx,dy=b[0]-a[0],b[1]-a[1]; L=math.hypot(dx,dy); nx,ny=-dy/L,dx/L
            lines.append(((a[0]+nx*d,a[1]+ny*d),(dx,dy),(nx,ny),d))
        if len(lines)==1:
            (q,_,n,d)=lines[0]; out.append((round(p[0]+n[0]*d,2),round(p[1]+n[1]*d,2),c))
        else:
            x=inter(lines[0][0],lines[0][1],lines[1][0],lines[1][1])
            if x is None:   # collinear: jog if offsets differ
                for (q,_,n,d) in lines:
                    pt=(round(p[0]+n[0]*d,2),round(p[1]+n[1]*d,2),c)
                    if not out or out[-1][:2]!=pt[:2]: out.append(pt)
            else: out.append((round(x[0],2),round(x[1],2),c))
    return out
OFF={r:offset_route(r) for r in ROUTES}
# stations: lines and neighbor pairs
info={}
for r,codes in ROUTES.items():
    for i,c in enumerate(codes):
        m=mid(c); s=info.setdefault(m,{'lines':set(),'pairs':set(),'codes':set()})
        s['lines'].add(LINE_OF[r]); s['codes'].add(c)
        s['pairs'].add((mid(codes[i-1]) if i else None, mid(codes[i+1]) if i<len(codes)-1 else None))
pos_by_line={}
for r,v in OFF.items():
    for x,y,c in v:
        if c: pos_by_line.setdefault(mid(c),{})[LINE_OF[r]]=(x,y)
def marker(m):
    s=info[m]; pts=list(pos_by_line[m].values()); bx,by=P(m)
    ring = len(s['codes'])>1 or len(set(s['pairs']))>1 and len(s['lines'])>1
    if len(s['lines'])==1 and not ring:
        return {'kind':'dot','x':pts[0][0],'y':pts[0][1],'r':5.5}
    cx=sum(p[0] for p in pts)/len(pts); cy=sum(p[1] for p in pts)/len(pts)
    spread=max(math.hypot(p[0]-cx,p[1]-cy) for p in pts)
    if ring:
        r=16 if m=='A01' else max(12, spread+2.5+4)
        return {'kind':'ring','x':round(cx,2),'y':round(cy,2),'r':r}
    # pill perpendicular to track: direction between farthest pair of line points
    far=max(((a,b) for a in pts for b in pts), key=lambda ab: math.hypot(ab[0][0]-ab[1][0],ab[0][1]-ab[1][1]))
    ang=math.degrees(math.atan2(far[1][1]-far[0][1], far[1][0]-far[0][0]))
    length=2*spread+12
    return {'kind':'pill','x':round(cx,2),'y':round(cy,2),'len':round(length,2),'ang':round(ang,1)}
MK={m:marker(m) for m in info}
CW=6.9; CH=8; LH=13
def extent(mk):   # half-size of marker for label clearance
    if mk['kind']=='dot': return 6.5
    if mk['kind']=='ring': return mk['r']+1.5
    return mk['len']/2+1
SIDES={'E':(1,0),'W':(-1,0),'N':(0,-1),'S':(0,1),'NE':(1,-1),'NW':(-1,-1),'SE':(1,1),'SW':(-1,1)}
def label(m):
    name,bx,by,side=ST[m]; mk=MK[m]; lines=name.split('\n'); w=max(len(l) for l in lines)*CW; h=CH+LH*(len(lines)-1)
    if m in LABEL_AT:
        x,y,anchor=LABEL_AT[m]; x0={'start':x,'end':x-w,'middle':x-w/2}[anchor]
        return {'x':x,'y':y,'anchor':anchor,'lines':lines,'box':(x0,y-CH,x0+w,y-CH+h)}
    ex=extent(mk); cx,cy=mk['x'],mk['y']; sx,sy=SIDES[side]
    if side in('E','W'):
        x=cx+sx*(ex+5); anchor='start' if sx>0 else 'end'; ytop=cy-h/2
    elif side in('N','S'):
        x=cx; anchor='middle'; ytop= cy-ex-5-h if sy<0 else cy+ex+5
    else:
        x=cx+sx*(ex*0.75+3); anchor='start' if sx>0 else 'end'; ytop= cy-ex*0.75-3-h if sy<0 else cy+ex*0.75+3
    x0={'start':x,'end':x-w,'middle':x-w/2}[anchor]
    return {'x':round(x,1),'y':round(ytop+CH,1),'anchor':anchor,'lines':lines,'box':(x0,ytop,x0+w,ytop+h)}
LB={m:label(m) for m in ST}
def segs_all():
    for r,v in OFF.items():
        for a,b in zip(v,v[1:]): yield r,(a[0],a[1]),(b[0],b[1])
def box_seg(box,a,b,pad):
    x0,y0,x1,y1=box[0]-pad,box[1]-pad,box[2]+pad,box[3]+pad
    for i in range(41):
        t=i/40; x=a[0]+(b[0]-a[0])*t; y=a[1]+(b[1]-a[1])*t
        if x0<=x<=x1 and y0<=y<=y1: return True
    return False
def place_box(text,x,y):
    w=len(text)*(PLACE_SIZE*0.66+PLACE_TRACK); return (x-w/2,y-PLACE_SIZE*0.75,x+w/2,y)
def check():
    bad=[]
    for text,x,y in PLACES:
        box=place_box(text,x,y)
        hit={LINE_OF[r] for r,a,b in segs_all() if box_seg(box,a,b,6)}
        if hit: bad.append(f'place {text} x line {sorted(hit)}')
        for m,l in LB.items():
            b=l['box']
            if box[0]<b[2]+4 and b[0]<box[2]+4 and box[1]<b[3]+4 and b[1]<box[3]+4: bad.append(f'place {text} x label {m}')
    items=list(LB.items())
    for i,(m,l) in enumerate(items):
        for m2,l2 in items[i+1:]:
            a,b=l['box'],l2['box']
            if a[0]<b[2]+3 and b[0]<a[2]+3 and a[1]<b[3]+2 and b[1]<a[3]+2: bad.append(f'label {m} x label {m2}')
        hit=set()
        for r,a,b in segs_all():
            if box_seg(l['box'],a,b,3.5): hit.add(LINE_OF[r])
        if hit: bad.append(f'label {m} ({ST[m][0]!r}) x line {sorted(hit)}')
        for m2,mk in MK.items():
            if m2==m: continue
            e=extent(mk); bx=l['box']
            if bx[0]-2<mk['x']+e and mk['x']-e<bx[2]+2 and bx[1]-2<mk['y']+e and mk['y']-e<bx[3]+2: bad.append(f'label {m} x marker {m2}')
    return bad
TEMPLATE="/* Schematic map of the whole Metro system, in map units. GENERATED by\n   scripts/system-map/build.py; edit that, not this.\n\n   Lines run at 0°/45°/90°, shared track is drawn as parallel lines 7 units\n   apart, and downtown matches the original desktop design. Station ids are\n   WMATA platform codes; transfer stations use their first code (MAP_ALIAS\n   maps the second one). */\nimport type {{ LineCode }} from './metro-data';\n\nexport const VIEW = {view};\n\n/** Second platform code at transfer stations → the map's station id. */\nexport const MAP_ALIAS: Record<string, string> = {alias};\n\nexport interface MapRoute {{\n  line: LineCode;\n  /** Platform codes in GTFS direction 0 order. */\n  stations: string[];\n  /** The line's own (offset) track: [x, y, platform code or null at a bend]. */\n  path: [number, number, string | null][];\n}}\n/** One per service pattern (Silver has two eastern ends). */\nexport const ROUTES: MapRoute[] = {routes};\n\nexport type Marker =\n  | {{ id: string; kind: 'dot' | 'ring'; x: number; y: number; r: number }}\n  | {{ id: string; kind: 'pill'; x: number; y: number; len: number; ang: number }};\nexport const MARKERS: Marker[] = {markers};\n\nexport interface MapLabel {{\n  id: string; x: number; y: number; anchor: 'start' | 'middle' | 'end';\n  lines: string[]; terminal: boolean;\n}}\nexport const LABELS: MapLabel[] = {labels};\n\n/** Station coordinates [lat, lon] from WMATA, used to place trains between stations. */\nexport const LATLON: Record<string, [number, number]> = {lat};\n"

def emit(path):
    import json, os
    here=os.path.dirname(os.path.abspath(__file__))
    ll=json.load(open(os.path.join(here,'latlon.json')))
    M=40
    xs=[b for l in LB.values() for b in (l['box'][0],l['box'][2])]+[p[0] for v in OFF.values() for p in v]
    ys=[b for l in LB.values() for b in (l['box'][1],l['box'][3])]+[p[1] for v in OFF.values() for p in v]
    x0,y0,x1,y1=min(xs)-M,min(ys)-M,max(xs)+M,max(ys)+M
    r=lambda v: round(v,1)
    TERM={'A15','B11','K08','D13','G05','N12','J03','C15','F11','E10'}
    routes=[{'line':LINE_OF[k],'stations':ROUTES[k],'path':[[r(x),r(y),c] for x,y,c in OFF[k]]} for k in ROUTES]
    markers=[]
    for m,k in sorted(MK.items()):
        d={'id':m,'kind':k['kind'],'x':r(k['x']),'y':r(k['y'])}
        if k['kind']=='pill': d.update(len=r(k['len']),ang=k['ang'])
        else: d['r']=r(k['r'])
        markers.append(d)
    labels=[{'id':m,'x':l['x'],'y':l['y'],'anchor':l['anchor'],'lines':l['lines'],'terminal':m in TERM} for m,l in sorted(LB.items())]
    codes=set(c for v in ROUTES.values() for c in v)
    missing=sorted(c for c in codes if c not in ll); assert not missing, missing
    lat={c:ll[c] for c in sorted(codes|set(ALIAS)|set(ALIAS.values())) if c in ll}
    J=lambda o: json.dumps(o,ensure_ascii=False,separators=(',',':'))
    ts=TEMPLATE.format(view=J({'x':r(x0),'y':r(y0),'w':r(x1-x0),'h':r(y1-y0)}),alias=J(ALIAS),routes=J(routes),
        markers=J(markers),labels=J(labels),lat=J(lat))
    import geo
    pairs=[((ll[c][1],ll[c][0]),(v[1],v[2])) for c,v in sorted(ST.items()) if c in ll]
    pairs+=[((lon,lat),xy) for (lat,lon),xy in GEO_PINS]
    pad=450   # past the view, so zoomed-out and panned edges are still filled
    backdrop=geo.backdrop(pairs,(x0-pad,y0-pad,x1+pad,y1+pad))
    backdrop.update(places=[{'text':t,'x':x,'y':y} for t,x,y in PLACES],
        waterNames=[{'text':t,'x':x,'y':y,'angle':a} for t,x,y,a in WATER])
    ts+='''
/** Real geography under the lines (US Census TIGER data, bent onto the
    schematic by scripts/system-map/geo.py) as SVG path data, plus place and
    river names. */
export const BACKDROP: {
  dc: string; water: string; parks: string; roads: string;
  places: { text: string; x: number; y: number }[];
  waterNames: { text: string; x: number; y: number; angle: number }[];
} = '''+J(backdrop)+';\n'
    open(path,'w').write(ts)
    print('wrote',path,len(markers),'stations')

if __name__=='__main__':
    import os
    bad=check()
    if bad:
        print(len(bad),'label conflicts:'); print('\n'.join(bad)); sys.exit(1)
    emit(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','src','lib','system-map.ts'))
