#!/usr/bin/env python3
"""Generate combined groups and a set of scenes for the living-room layout.

Usage:  python3 tools/build_room_scenes.py [exported.json] [output.json]
        (defaults: ~/Downloads/projection-map.json → ~/Downloads/projection-map-scenes.json)

Export the project from the editor (Export), run this, then Import… the output file.
The original groups are looked up by id (G below), so it only works with that layout.
Media is referenced by file name in the app's media/ folder.

Rules (from testing on the projector), checked at the end of the scene list:
- video/photo only on Wall wide, Wall medium, Door inside, Door inside center (or the wide+medium pair),
  except fire.mp4 on the Wallswitch area: now and then the switch is on fire;
- no beat/audio effects, tints or reduced opacity on media (it makes them dull);
- at most 3 different videos per scene (more drops the frame rate).
"""
import copy, json, os, random, string, sys

SRC = os.path.expanduser(sys.argv[1] if len(sys.argv) > 1 else '~/Downloads/projection-map.json')
DST = os.path.expanduser(sys.argv[2] if len(sys.argv) > 2 else '~/Downloads/projection-map-scenes.json')
p = json.load(open(SRC))

LOOK_KEYS = ['effect', 'colorA', 'colorB', 'speed', 'intensity', 'audio', 'border', 'hidden', 'media', 'fit', 'span',
             'videoFx', 'fxDepth', 'tail', 'blend', 'opacity', 'audioBand', 'direction', 'image']
DEFAULTS = dict(effect='solid', colorA='#ffffff', colorB='#000000', speed=1, intensity=1, audio=0, border=6, hidden=False,
                audioBand='off', blend='normal', opacity=1, media=None, image=None, fit='cover', span='shape',
                videoFx='none', fxDepth=0.8, tail=0.35, direction='cw')
rnd = random.Random(7)
def nid(prefix): return prefix + ''.join(rnd.choice(string.ascii_lowercase + string.digits) for _ in range(7))

# ---- existing groups (short names)
G = {
    'W1': 'gz6ombpy',  # Wall wide        (left strip 1)
    'W2': 'gyf9tezr',  # Wall narrow      (strip 2)
    'W3': 'g8k8rsoy',  # Wall medium      (strip 3)
    'W4': 'g1emwpjl',  # Wall very narrow (strip 4)
    'WD': 'g9js92no',  # Wall around door
    'DF': 'g3jylj5h',  # Door Frame
    'DI': 'gcbumhwr',  # Door inside
    'DC': 'g01teryf',  # Door inside center
    'CL': 'gpk812rm',  # General ceiling area
    'LH': 'grngccnf',  # Ceiling lights halos
    'SW': 'g8m8rm8f',  # Wallswitch area above
}
assert {g['id'] for g in p['groups']} >= set(G.values()), 'project changed'
shapes_of = lambda gid: [s for s in p['shapes'] if s['group'] == gid]

# ---- combined groups: copies of the original shapes (a shape belongs to one group only),
# placed behind the originals so originals can be layered on top (outlines, tints).
def combined(key, name, members):
    g = dict(DEFAULTS, id=nid('g'), name=name, hidden=True)
    p['groups'].append(g)
    for m in members:
        for s in shapes_of(G[m]):
            p['shapes'].append({'id': nid('s'), 'name': f"{s['name']} ({key})" if s['name'].startswith('Shape') else s['name'],
                                'group': g['id'], 'hidden': False, 'verts': copy.deepcopy(s['verts'])})
    G[key] = g['id']

combined('PAIR', 'Wall wide + medium · media pair', ['W1', 'W3'])
combined('ACC', 'Accent strips · left to right', ['W2', 'W4', 'WD'])
combined('NARROW', 'Narrow strips', ['W2', 'W4'])
# give the copied shapes readable names
names = {'W1': 'Wall wide', 'W2': 'Wall narrow', 'W3': 'Wall medium', 'W4': 'Wall very narrow', 'WD': 'Wall around door',
         'DF': 'Door frame', 'DI': 'Door inside', 'DC': 'Door inside center', 'CL': 'Ceiling', 'LH': 'Ceiling light', 'SW': 'Wallswitch area'}
orig = [s for s in p['shapes'] if s['group'] in {G[k] for k in names}]
gname = {G[k]: v for k, v in names.items()}
for gk in ('PAIR', 'ACC', 'NARROW'):
    for s in shapes_of(G[gk]):
        o = next(o for o in orig if o['verts'] == s['verts'])
        s['name'] = gname[o['group']] + ('' if o['group'] != G['LH'] else (' left' if o['verts'][0][0] < 0.2 else ' right'))

ORIGINAL_LOOK = {g['id']: {k: copy.deepcopy(g.get(k, DEFAULTS[k])) for k in LOOK_KEYS} for g in p['groups']}

def folder(name): return {'type': 'folder', 'name': name}

UNUSED = {'CL'}  # General ceiling area: doesn't work well on the real ceiling, hidden in every scene

def halo(look):
    """Ceiling light halos are rough polygons: only Rings or Edge Tracer look good on them.
    Beat effects become Rings (same colour and speed); steady ones become a slow Edge Tracer."""
    if look['effect'] in ('rings', 'tracer'):
        return look
    keep = {k: look[k] for k in ('audio', 'audioBand') if k in look}
    a = look.get('colorA', WH)
    if look['effect'] in ('pulse', 'strobe', 'alternate', 'chase'):
        return dict(effect='rings', colorA=a, colorB=BK, speed=look.get('speed', 1), **keep)
    return dict(effect='tracer', colorA=a, colorB=look.get('colorB', BK) if look['effect'] == 'alternate' else BK,
                border=5, speed=0.5, tail=0.5, **keep)

# Now and then the wall switch is on fire (Ron's idea): the fire video on the Wallswitch area.
# Mostly in scenes that already show fire.mp4 (same file = no extra decoder), plus a few surprises.
BURNING = {'Accent Chase', 'Bass Room', 'Fireplace', 'Wall of Fire', 'Blackout Door', 'Scanner', 'Party Strobe'}

def scene(name, looks):
    """looks: {groupKey: {..settings..}}; groups not mentioned are hidden."""
    if name in BURNING:
        # Lighten: the clip's black background disappears, only the flames show over what's underneath.
        looks = dict(looks, SW=dict(effect='video', media=folder('fire.mp4'), fit='cover', blend='lighten'))
    if 'LH' in looks: looks = dict(looks, LH=halo(looks['LH']))
    else:  # the ceiling would be dark (General ceiling area is unused): a slow tracer in the door frame's colour
        looks = dict(looks, LH=halo(dict(effect='solid', colorA=looks.get('DF', {}).get('colorA', WH))))
    groups = {}
    for g in p['groups']:
        key = next(k for k, v in G.items() if v == g['id'])
        if key in looks and key not in UNUSED:
            groups[g['id']] = {k: copy.deepcopy(DEFAULTS[k]) for k in LOOK_KEYS}
            groups[g['id']].update(copy.deepcopy(looks[key]))
            groups[g['id']]['hidden'] = False
        else:
            groups[g['id']] = dict({k: copy.deepcopy(DEFAULTS[k]) for k in LOOK_KEYS}, hidden=True)
    return {'id': nid('sc'), 'name': name, 'groups': groups,
            'shapes': {s['id']: {'hidden': False} for s in p['shapes']}}

scenes = []
add = lambda name, looks: scenes.append(scene(name, looks))

# 0. Ron's own look, kept as the first scene
first = {'id': nid('sc'), 'name': 'Room Outline (original)',
         'groups': {gid: dict(look, hidden=(look['hidden'] or gid in {G[k] for k in ('PAIR', 'ACC', 'NARROW', *UNUSED)}))
                    for gid, look in ORIGINAL_LOOK.items()},
         'shapes': {s['id']: {'hidden': bool(s.get('hidden'))} for s in p['shapes']}}
scenes.append(first)

CY, MG, WH, BK = '#00e5ff', '#ff2bd6', '#ffffff', '#000000'
strips = ['W1', 'W2', 'W3', 'W4']

# ---------- Rules (Ron): media only on Wall wide / Wall medium / Door inside / Door inside center
# (or the Wall wide + medium pair); no beat/audio effects or tints on media; at most 3 videos per scene.
V = lambda name: dict(effect='video', media=folder(name), fit='cover')
P = lambda name: dict(effect='photo', image=folder(name), fit='cover')
SPAN = lambda d: dict(d, span='group')
fx = lambda keys, **kw: {k: dict(kw) for k in keys}
NAR, ACCK = ['W2', 'W4'], ['W2', 'W4', 'WD']

add('Neon Blueprint', {
    'W1': P('NY 2007.jpg'), 'W3': P('NY 2004.jpg'), 'DI': V('IMG_6868.mov'),
    **fx(ACCK, effect='outline', colorA=CY, border=3, speed=0.5),
    'DF': dict(effect='tracer', colorA=MG, colorB=CY, border=5, speed=0.5, tail=0.5),
    'CL': dict(effect='scan', colorA=CY, colorB=BK, speed=0.25, opacity=0.6),
    'LH': dict(effect='pulse', colorA=WH, speed=1, opacity=0.5),
})
add('Edge Runners', {
    'W1': V('GOPR0175_walk around house.MP4'), 'W3': P('NY 2002.jpg'), 'DI': V('IMG_4671.MOV'),
    'W2': dict(effect='tracer', colorA=CY, colorB=MG, border=6, speed=1, tail=0.4, direction='cw'),
    'W4': dict(effect='tracer', colorA=MG, colorB=CY, border=6, speed=1, tail=0.4, direction='ccw'),
    'WD': dict(effect='tracer', colorA='#7cff4f', colorB=CY, border=6, speed=0.5, tail=0.25),
    'DF': dict(effect='tracer', colorA=WH, colorB=MG, border=8, speed=2, tail=0.3, direction='ccw'),
    'CL': dict(effect='tracer', colorA=WH, colorB=CY, border=5, speed=0.5, tail=0.15),
    'LH': dict(effect='outline', colorA=WH, border=4),
})
add('Blackout Door', {
    'DI': V('IMG_3646.MOV'), 'W3': P('NY 2006.jpg'),
    'DF': dict(effect='tracer', colorA=WH, colorB='#3b82f6', border=6, speed=0.25, tail=0.6),
    'LH': dict(effect='outline', colorA='#3b82f6', border=3, speed=0.25, opacity=0.5),
})
add('Scanner', {
    'W1': V('GOPR8264_ski.MP4'), 'W3': V('GOPR1431_mountains.MP4'), 'DI': P('NY 2015.png'),
    **fx(ACCK, effect='scan', colorA='#ff1a1a', colorB=BK, speed=0.5),
    'DF': dict(effect='outline', colorA='#ff1a1a', border=4),
    'CL': dict(effect='strobe', colorA='#ff1a1a', speed=1, opacity=0.35),
})
add('Accent Chase', {
    'W1': P('NY 2021.jpg'), 'W3': P('NY 2012.jpg'), 'DI': V('fire.mp4'),
    'ACC': dict(effect='chase', colorA=CY, colorB=BK, speed=1),
    'DF': dict(effect='outline', colorA=MG, border=4, speed=1),
    'CL': dict(effect='pulse', colorA=CY, speed=1, opacity=0.6),
    'LH': dict(effect='pulse', colorA=WH, speed=2),
})
add('Full Sweep', {
    'PAIR': SPAN(P('NY 2008.jpg')), 'DI': V('IMG_4774.MOV'),
    'ACC': dict(effect='chase', colorA=MG, colorB='#14001f', speed=2),
    'DF': dict(effect='tracer', colorA=WH, colorB=MG, border=6, speed=2, tail=0.3),
    'CL': dict(effect='alternate', colorA=MG, colorB=CY, speed=1, opacity=0.6),
    'LH': dict(effect='strobe', colorA=WH, speed=2),
})
add('Stripes & Rings', {
    'W1': V('DXOE7886.MP4'), 'W3': V('IMG_1681.MP4'), 'DI': P('NY 2007.jpg'), 'DC': P('NY 2004.jpg'),
    'W2': dict(effect='stripes', colorA=CY, colorB=BK, speed=1),
    'W4': dict(effect='stripes', colorA=MG, colorB=BK, speed=1),
    'WD': dict(effect='rings', colorA=CY, colorB='#0a0a2a', speed=1),
    'DF': dict(effect='outline', colorA=CY, border=5),
    'LH': dict(effect='pulse', colorA=MG),
})
add('Alternate Pop', {
    'W1': P('NY 2022.jpg'), 'W3': P('NY 2025.jpg'), 'DI': V('JJKG6166.MP4'),
    'W2': dict(effect='alternate', colorA='#ffd400', colorB=MG, speed=1),
    'W4': dict(effect='alternate', colorA=MG, colorB='#ffd400', speed=1),
    'WD': dict(effect='pulse', colorA='#4b0082', speed=1),
    'DF': dict(effect='outline', colorA='#ffd400', border=5),
    'CL': dict(effect='alternate', colorA=MG, colorB='#ffd400', speed=0.5),
    'LH': dict(effect='alternate', colorA='#ffd400', colorB=MG, speed=1),
})
add('Party Strobe', {
    'W1': V('GOPR8264_ski.MP4'), 'W3': P('NY 2019.jpg'), 'DI': V('GOPR0175_walk around house.MP4'),
    'NARROW': dict(effect='strobe', colorA=WH, speed=2),
    'WD': dict(effect='rainbow', speed=2),
    'DF': dict(effect='tracer', colorA=CY, colorB=MG, border=8, speed=4, tail=0.3),
    'LH': dict(effect='strobe', colorA=WH, speed=4),
    'CL': dict(effect='strobe', colorA=WH, speed=2),
})
add('Rainbow Room', {
    'W1': P('NY 2018.jpg'), 'W3': P('NY 2014.jpg'), 'DI': P('NY 2002.jpg'), 'DC': V('IMG_5695.MOV'),
    **fx(ACCK + ['CL'], effect='rainbow', speed=0.25),
    'DF': dict(effect='outline', colorA=WH, border=4, speed=0.5),
})
add('Bass Room', {  # audio reacts only on the effect surfaces
    'W1': V('IMG_3646.MOV'), 'W3': P('NY 2011.jpg'), 'DI': V('fire.mp4'),
    'W2': dict(effect='pulse', colorA=MG, speed=1, audio=1, audioBand='bass'),
    'W4': dict(effect='pulse', colorA='#ff5e00', speed=1, audio=1, audioBand='bass'),
    'WD': dict(effect='solid', colorA='#2a0a4a', audio=0.8, audioBand='mid'),
    'DF': dict(effect='outline', colorA=CY, border=5, audio=1, audioBand='high'),
    'CL': dict(effect='solid', colorA=WH, audio=1, audioBand='high', opacity=0.7),
    'LH': dict(effect='solid', colorA=WH, audio=1, audioBand='high'),
})
add('Calm Ocean', {
    'PAIR': SPAN(V('GOPR1431_mountains.MP4')), 'DI': P('NY 2023.jpg'),
    **fx(ACCK, effect='gradient', colorA='#003049', colorB='#00a6a6', speed=0.25),
    'CL': dict(effect='gradient', colorA='#00a6a6', colorB='#001d3d', speed=0.25, opacity=0.6),
    'LH': dict(effect='solid', colorA='#7fdbff', opacity=0.3),
    'DF': dict(effect='outline', colorA='#7fdbff', border=2, speed=0.25, opacity=0.7),
})
add('Sunset', {
    'PAIR': SPAN(P('NY 2009.jpg')), 'DI': P('NY 2024.jpg'),
    **fx(ACCK, effect='gradient', colorA='#ff5e00', colorB='#8a0f6e', speed=0.25),
    'CL': dict(effect='gradient', colorA='#ffb347', colorB='#ff2b6e', speed=0.25),
    'LH': dict(effect='solid', colorA='#ffd59e', opacity=0.6),
    'DF': dict(effect='border', colorA='#ffd59e', border=3),
})
add('Fireplace', {
    'DI': V('fire.mp4'), 'W1': P('NY 2001.jpg'), 'W3': P('NY 2003.jpg'),
    **fx(ACCK, effect='gradient', colorA='#3a0500', colorB='#a32a00', speed=0.25),
    'DF': dict(effect='outline', colorA='#ff7a00', border=6, speed=0.5),
    'CL': dict(effect='solid', colorA='#ff7a00', opacity=0.25, audio=0.6, audioBand='bass'),
    'LH': dict(effect='pulse', colorA='#ffb000', speed=0.5),
})
add('Wall of Fire', {  # one video file on three surfaces = one decoder
    'W1': V('fire.mp4'), 'W3': V('fire.mp4'), 'DI': V('fire.mp4'),
    **fx(NAR, effect='pulse', colorA='#ff5e00', speed=1),
    'WD': dict(effect='gradient', colorA='#2a0300', colorB='#7a1500', speed=0.5),
    'DF': dict(effect='tracer', colorA='#ffd000', colorB='#ff2200', border=6, speed=1, tail=0.5),
    'CL': dict(effect='pulse', colorA='#ff3300', speed=1),
    'LH': dict(effect='strobe', colorA='#ffb000', speed=1),
})
add('Mountain Panorama', {
    'PAIR': SPAN(V('GOPR1431_mountains.MP4')), 'DI': V('GOPR8264_ski.MP4'),
    **fx(ACCK, effect='gradient', colorA='#87ceeb', colorB='#1e3a8a', speed=0.25),
    'CL': dict(effect='gradient', colorA='#87ceeb', colorB='#1e3a8a', speed=0.25, opacity=0.7),
    'LH': dict(effect='solid', colorA=WH, opacity=0.5),
})
add('Window to the Mountains', {
    'DI': V('GOPR1431_mountains.MP4'), 'W1': P('NY 2026.jpg'), 'W3': P('NY-2027.jpg'),
    'WD': dict(effect='gradient', colorA='#1e3a8a', colorB='#0b1020', speed=0.25),
    **fx(NAR, effect='outline', colorA='#87ceeb', border=3, speed=0.5),
    'DF': dict(effect='border', colorA=WH, border=6),
})
add('Walk Around the House', {
    'PAIR': SPAN(V('GOPR0175_walk around house.MP4')), 'DI': V('IMG_4671.MOV'),
    **fx(NAR, effect='outline', colorA=WH, border=2, speed=0.5),
    'DF': dict(effect='border', colorA=WH, border=4),
    'LH': dict(effect='solid', colorA=WH, opacity=0.4),
})
add('Ski Run', {
    'W1': V('GOPR8264_ski.MP4'), 'W3': P('NY 2020.jpg'), 'DI': V('GOPR8264_ski.MP4'),
    'NARROW': dict(effect='chase', colorA=WH, colorB=BK, speed=2),
    'WD': dict(effect='gradient', colorA='#dff6ff', colorB='#5aa9e6', speed=0.5, opacity=0.5),
    'DF': dict(effect='tracer', colorA=WH, colorB=CY, border=6, speed=2, tail=0.3),
    'CL': dict(effect='scan', colorA=WH, colorB='#5aa9e6', speed=1),
})
add('Clip Trio 1', {
    'W1': V('IMG_4671.MOV'), 'W3': V('IMG_4774.MOV'), 'DI': P('NY 2015.png'),
    **fx(NAR, effect='rainbow', speed=0.5),
    'DF': dict(effect='outline', colorA=WH, border=4),
    'CL': dict(effect='rainbow', speed=0.5, opacity=0.5),
})
add('Clip Trio 2', {
    'W1': V('YGPR9262.MP4'), 'W3': V('IMG_1681.MP4'), 'DI': V('DXOE7886.MP4'),
    'W2': dict(effect='alternate', colorA=CY, colorB=MG, speed=1),
    'W4': dict(effect='alternate', colorA=MG, colorB=CY, speed=1),
    'DF': dict(effect='tracer', colorA=MG, colorB=CY, border=5, speed=1),
})
add('Clip Trio 3', {
    'W1': V('IMG_4224.MOV'), 'W3': V('IMG_5695.MOV'), 'DI': V('IMG_3633.MOV'), 'DC': P('TPGC0695.JPG'),
    'WD': dict(effect='stripes', colorA='#1a1a40', colorB=BK, speed=0.5),
    'ACC': dict(effect='chase', colorA='#ffd400', colorB=BK, speed=1),
    'DF': dict(effect='outline', colorA='#ffd400', border=4),
})
add('Clip Trio 4', {
    'W1': V('IMG_3620.MOV'), 'W3': V('IMG_8183.MOV'), 'DI': V('IMG_4189.MOV'), 'DC': P('NY 2006.jpg'),
    **fx(NAR, effect='stripes', colorA=MG, colorB=BK, speed=1),
    'WD': dict(effect='gradient', colorA='#2a0a4a', colorB='#0a2a4a', speed=0.5),
    'DF': dict(effect='tracer', colorA=CY, colorB=MG, border=5, speed=1),
})
add('New York Gallery', {
    'W1': P('NY 2019.jpg'), 'W3': P('NY 2002.jpg'), 'DI': P('NY 2007.jpg'), 'DC': P('NY 2004.jpg'),
    **fx(NAR, effect='solid', colorA='#202020'),
    'DF': dict(effect='border', colorA=WH, border=6),
    'LH': dict(effect='solid', colorA=WH, opacity=0.4),
})
add('New York Panorama', {
    'PAIR': SPAN(P('NY 2008.jpg')), 'DI': P('NY 2015.png'),
    'WD': dict(effect='gradient', colorA='#0b1d3a', colorB='#ff9f1c', speed=0.25),
    **fx(NAR, effect='outline', colorA=WH, border=3, speed=0.5),
    'DF': dict(effect='outline', colorA=WH, border=4, speed=0.5),
    'CL': dict(effect='gradient', colorA='#0b1d3a', colorB='#ff9f1c', speed=0.25, opacity=0.6),
})
add('New York Then & Now', {
    'W1': P('NY 2003.jpg'), 'W3': P('NY-2027.jpg'), 'DI': P('NY 2010.jpg'), 'DC': P('NY 2026.jpg'),
    **fx(NAR, effect='alternate', colorA='#ffd400', colorB='#202020', speed=0.5),
    'DF': dict(effect='outline', colorA='#ffd400', border=4, speed=1),
})
add('New York 2005–2014', {
    'W1': P('NY 2005.jpg'), 'W3': P('NY 2009.jpg'), 'DI': P('NY 2012.jpg'), 'DC': P('NY 2014.jpg'),
    'ACC': dict(effect='chase', colorA=CY, colorB='#101018', speed=0.5),
    'DF': dict(effect='tracer', colorA=WH, colorB=CY, border=5, speed=0.5),
    'LH': dict(effect='pulse', colorA=WH, speed=0.5),
})
add('Photo Door', {
    'DI': P('IMG_6873.jpeg'), 'DC': P('TPGC0695.JPG'), 'W1': P('NY 2021.jpg'), 'W3': V('IMG_6868.mov'),
    'DF': dict(effect='tracer', colorA=WH, colorB='#ffd400', border=6, speed=0.5, tail=0.5),
    **fx(ACCK, effect='gradient', colorA='#1b1b3a', colorB='#3d1f5c', speed=0.25),
    'LH': dict(effect='solid', colorA='#ffe7b0', opacity=0.5),
})

# ---------- rule check
MEDIA_OK = {G[k] for k in ('W1', 'W3', 'DI', 'DC', 'PAIR')}
for sc in scenes[1:]:
    vids = set()
    for gid, look in sc['groups'].items():
        if look['hidden'] or look['effect'] not in ('video', 'photo'): continue
        assert gid in MEDIA_OK or (gid == G['SW'] and look['media'] == folder('fire.mp4')), (sc['name'], gid)
        assert look['videoFx'] == 'none' and look['audioBand'] == 'off' and look['opacity'] == 1, sc['name']
        assert look['blend'] == ('lighten' if gid == G['SW'] else 'normal'), sc['name']
        if look['effect'] == 'video': vids.add(look['media']['name'])
    assert 1 <= len(vids) <= 3 or any(l['effect'] == 'photo' and not l['hidden'] for l in sc['groups'].values()), sc['name']
    assert len(vids) <= 3, (sc['name'], vids)
    # nothing in front of a media surface: DC is drawn over DI on purpose (picture in picture)

p['scenes'] = scenes
for g in p['groups']:
    if g['id'] in {G[k] for k in UNUSED}: g['hidden'] = True  # also in the look right after Import
p['activeScene'] = None
p['slideTime'] = 16
p['sceneFade'] = 1.5
json.dump(p, open(DST, 'w'), indent=1)
print(len(p['groups']), 'groups,', len(p['shapes']), 'shapes,', len(scenes), 'scenes →', DST)
