from pathlib import Path
import xml.etree.ElementTree as ET
import json
root=Path(__file__).parent
# Fixed source-grounded visual model. Six nodes and six edges, no invented topology.
palettes={
'light':dict(bg='#F5F7F9',paper='#FFFFFF',ink='#142C35',muted='#465C64',edge='#526D76',accent='#176B60',accent_bg='#E0F2ED',accent_edge='#3E8378',line='#B9C9CB'),
'dark':dict(bg='#101C21',paper='#182A30',ink='#E8F4F1',muted='#B2C7C5',edge='#94B1B3',accent='#86E0CB',accent_bg='#1D3C37',accent_edge='#62B4A3',line='#415C62')
}
labels={'A':'User-supplied export','B':'Offline importer','C':'Preserved source evidence','D':'Derived archive and indexes','E':'Validation','F':'Local queries and exports'}
connections={'A>B':'M180 110 V131','B>C':'M180 181 V202','C>D':'M180 270 V294','C>E':'M48 241 H12 V406 H25','D>E':'M104 362 V380','D>F':'M256 362 V380'}
def svg(p):
 def txt(x,y,text,size=14,weight=400,fill=None,anchor='start'):
  return f'<text x="{x}" y="{y}" text-anchor="{anchor}" font-size="{size}" font-weight="{weight}" fill="{fill or p["ink"]}">{text}</text>'
 def rect(x,y,w,h,fill,stroke,rx=8):
  return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}"/>'
 def stage(id,x,y,w,h,title,sub,highlight=False):
  fill=p['accent_bg'] if highlight else p['paper']; border=p['accent_edge'] if highlight else p['line']
  return f'<g id="{id}">'+rect(x,y,w,h,fill,border)+txt(x+14,y+20,title,15,700)+txt(x+14,y+40,sub,13,400,p['muted'])+'</g>'
 items=[f'<svg xmlns="http://www.w3.org/2000/svg" width="432" height="566.4" viewBox="0 0 360 472" role="img" aria-labelledby="title description" font-family="Arial, Helvetica, sans-serif"><title id="title">ChatArchive offline processing</title><desc id="description">A user-supplied export enters the offline importer. Preserved source evidence produces the derived archive and indexes. Validation receives both source evidence and the derived archive. Local queries and exports use the derived archive.</desc><rect width="360" height="472" rx="12" fill="{p["bg"]}"/>',
 txt(26,22,'CHATARCHIVE / OFFLINE',13,700,p['accent']),txt(26,45,'From export to archive',20,700),
 '<defs><marker id="arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto" markerUnits="userSpaceOnUse"><path d="M0 0 L7 3.5 L0 7 Z" fill="'+p['edge']+'"/></marker></defs>']
 # All arrowheads terminate at destination boundaries. C -> E uses its own distinct track.
 for edge,d in connections.items():items.append(f'<path data-edge="{edge.replace(">","&gt;")}" d="{d}" stroke="{p["edge"]}" stroke-width="1.7" fill="none" stroke-linejoin="round" marker-end="url(#arrow)"/>')
 items+=[stage('A',48,60,264,50,labels['A'],'Local input'),
 stage('B',48,131,264,50,labels['B'],'Import'),
 '<g id="C">'+rect(48,202,264,68,p['accent_bg'],p['accent_edge'])+txt(62,222,'SOURCE EVIDENCE',13,700,p['accent'])+txt(62,243,labels['C'],15,700)+txt(62,259,'Retained for reconciliation',13,400,p['muted'])+'</g>',
 '<g id="D">'+rect(48,294,264,68,p['paper'],p['line'])+txt(62,314,'DERIVED DATA',13,700,p['muted'])+txt(62,335,labels['D'],15,700)+txt(62,352,'Reproducible projections',13,400,p['muted'])+'</g>',
 '<g id="E">'+rect(25,380,155,72,p['paper'],p['accent_edge'])+txt(37,402,'Validation',15,700)+txt(37,420,'Reconcile source',13,400,p['muted'])+txt(37,436,'and derived data',13,400,p['muted'])+'</g>',
 '<g id="F">'+rect(192,380,143,72,p['paper'],p['line'])+txt(204,402,'Local queries',15,700)+txt(204,420,'and exports',15,700)+'</g>','</svg>']
 return ''.join(items)
def luminance(h):
 c=[int(h[i:i+2],16)/255 for i in [1,3,5]]
 c=[x/12.92 if x<=.04045 else ((x+.055)/1.055)**2.4 for x in c]
 return sum(a*b for a,b in zip(c,[.2126,.7152,.0722]))
def contrast(a,b):
 x,y=sorted([luminance(a),luminance(b)])
 return (y+.05)/(x+.05)
rows=[]
for theme,p in palettes.items():
 text=svg(p)
 tree=ET.fromstring(text);ns='{http://www.w3.org/2000/svg}'
 assert {n.attrib['id'] for n in tree.iter(ns+'g')}==set(labels)
 assert {n.attrib['data-edge'] for n in tree.iter(ns+'path') if 'data-edge' in n.attrib}==set(connections)
 # All displayed text colors checked against their actual backgrounds.
 ratios={a+'/'+b:contrast(p[a],p[b]) for a,b in [('ink','paper'),('ink','accent_bg'),('ink','bg'),('muted','paper'),('muted','accent_bg'),('accent','accent_bg'),('accent','bg'),('muted','bg'),('edge','bg')]}
 assert min(v for k,v in ratios.items() if not k.startswith('edge/'))>=4.5
 assert ratios['edge/bg']>=3
 (root/f'offline-processing-{theme}.svg').write_text(text,encoding='utf-8')
 rows.append({'theme':theme,'ratios':ratios,'nodes':list(labels),'edges':list(connections)})
print(json.dumps(rows,indent=2))
