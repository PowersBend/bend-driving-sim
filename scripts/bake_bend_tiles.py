"""Bakes real Bend, Oregon map data into game tiles, plus the Cascades horizon.

    pip install -r scripts/requirements.txt
    python scripts/bake_bend_tiles.py            # tiles and horizon
    python scripts/bake_bend_tiles.py --only tiles

To cover more of Bend, widen BOUNDS and run again. Tile numbers count from ORIGIN,
which must never change, so existing tiles keep their names.

Output
    public/tiles/tile_{tx}_{tz}.glb        meshes: see Tiles.LAYERS
    public/tiles/tile_{tx}_{tz}_nav.json   lanes, controls, crosswalks, plants (see src/world/navTypes.ts)
    public/tiles/manifest.json             tile list, spawn point, landmarks
    public/models/cascades_horizon.glb     meshes: Sky, Cascades

Frame: meters, +X east, +Y up, +Z south. Heading 0 faces +Z and grows toward +X, as in physics.
Along a road, offsets are positive to the RIGHT of its direction.
Anything guessed instead of read from the map is marked "inferred" in the nav files.

Map data (c) OpenStreetMap contributors, ODbL. Elevation: Terrain Tiles on AWS (USGS 3DEP and others).
"""
import argparse
import io
import json
import math
import random
import struct
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

import networkx as nx
import numpy as np
import osmnx as ox
import requests
import shapely
from PIL import Image
from pyproj import Transformer
from shapely.geometry import LineString, Polygon, box
from shapely.ops import unary_union

# ---------------------------------------------------------------- settings

# Downtown, Pilot Butte, the Reed Market & Bond roundabout and the Parkway.
BOUNDS = dict(south=44.039, north=44.069, west=-121.325, east=-121.277)
ORIGIN = (44.0470, -121.3135)  # lat, lon. Never change: tile numbers depend on it.
TILE = 500.0

ROOT = Path(__file__).resolve().parent.parent
TILE_DIR = ROOT / 'public' / 'tiles'
HORIZON_PATH = ROOT / 'public' / 'models' / 'cascades_horizon.glb'
CACHE = Path(__file__).resolve().parent / '.cache'

# Corrections to the map. `flare` widens the one-way legs within that many meters of the center.
ROUNDABOUT_OVERRIDES = [
    dict(name='Reed Market & Bond', at=(44.04048, -121.31676), lanes=2, flare=50.0),
]

# Confirmed by a local driver. `highway` keeps frontage roads with the same name out.
# `left_signal` applies to this street's own approaches at every signal, not to the cross streets.
STREET_OVERRIDES = [
    dict(names=('Northeast 3rd Street', 'Southeast 3rd Street'), highway='primary',
         through_each_way=2, center_turn_lane=True, left_signal='flashing_yellow_arrow'),
]

FEET = 0.3048
SIGNAL_DISTANCE = 100 * FEET  # ORS 811.335: signal at least the last 100 feet before turning
GRID = 12.5  # ground mesh spacing
BRIDGE_HEIGHT = 6.0
RAMP_LENGTH = 150.0
CURB = 0.15  # sidewalks stand this far above the asphalt
WALK_WIDTH = 2.0
CURB_RAMP = 1.6  # meters over which a sidewalk comes down to a crosswalk
WATER_LEVEL = -0.6
GROUND = -0.06
PILOT_BUTTE = (44.0605, -121.2833)
DOWNTOWN = (44.0553, 44.0612, -121.3185, -121.3095)  # south, north, west, east

MAIN = {'motorway', 'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary',
        'secondary_link', 'tertiary', 'tertiary_link', 'residential', 'unclassified', 'living_street'}
HIGHWAYS = MAIN | {'service'}
FREEWAY = {'motorway', 'motorway_link', 'trunk', 'trunk_link'}
STRIPED = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary'}
RANK = {'motorway': 6, 'trunk': 5, 'primary': 4, 'secondary': 3, 'tertiary': 2}

ASPHALT = '#4b4d51'
CONCRETE = '#b4b0a6'
SIDEWALK = '#9aa0a6'
CURB_TOP = '#7f858b'
CURB_LIP = 0.16  # width of the darker edge along the street
INNER_LIP = '#c2c4c2'  # clean concrete border along the back of the sidewalk
INNER_WIDTH, INNER_RISE = 0.18, 0.05
DRIVE = '#b8b4aa'  # driveways, pale so they stand out from the street
LOT = '#464a50'  # building lots, alleys and parking: dark weathered asphalt
PLANTER = 1.3  # half the side of the square of grass around a street tree in a paved lot
WHITE = '#eceae2'
YELLOW = '#e3ac1f'
GREEN = '#2f9e58'
WALL = '#8d8a82'
CURB_FACE = '#70757b'
BANK = '#7d7358'

MEADOW = '#5f7848'  # lawns and parks
SAGE = '#5a7044'  # everything left wild
LAND = {'residential': MEADOW, 'grass': MEADOW, 'park': MEADOW, 'pitch': '#6a8a4c', 'golf_course': '#6a8a4c',
        'recreation_ground': MEADOW, 'cemetery': MEADOW, 'retail': LOT, 'commercial': LOT, 'industrial': LOT}
LOT_REACH = 14.0  # a commercial lot is paved this far from its buildings; past that it is vacant ground
SIDING = ['#a9744a', '#8c5f3f', '#c19a6b', '#7f7464', '#b7a486', '#6f7f78', '#9b8468', '#a85f43']
ROOFS = ['#4a4643', '#5a4d43', '#574a45', '#3f4346']
STUCCO = ['#c3b299', '#b3a48e', '#a9927a', '#bcae9c']
METAL = ['#8b9298', '#a39d90', '#7d8a8c']
# What a wall is made of, stored in the vertex alpha. Must match SURFACES in src/world/BuildingMaterials.ts.
PLAIN, TROWEL, BRICKS, LAP, SHINGLE, BASALT, CEDAR = 1.0, 0.93, 0.8, 0.6, 0.4, 0.25, 0.1

# Downtown: (share, wall code, colors), and the trim and awning colors that go with them.
FINISHES = [
    (0.36, BRICKS, ['#9a4a36', '#a8563e', '#87402f']),  # historic warm red brick
    (0.34, TROWEL, ['#e2d6b6', '#93a488', '#647b90', '#bd6e4e']),  # heritage stucco: cream, sage, slate blue, terracotta
    (0.15, BASALT, ['#7b7c80', '#6c6f75', '#85807b']),  # Deschutes basalt
    (0.15, CEDAR, ['#a07a58', '#8a6a4e', '#b08d68']),  # vertical cedar
]
TRIMS = ['#e6e0d0', '#3b3f42', '#6a4a35', '#c9bfa8', '#2f4238']
FABRICS = [('#8c2f2b', '#e8e0cc'), ('#2f5a45', '#e8e0cc'), ('#2f4f74', '#e8e0cc'), ('#b9812f', '#b9812f'), ('#5b3a54', '#5b3a54'), ('#2c2f33', '#2c2f33')]
STEEL = '#33383c'
STREET_FLOOR, UPPER_FLOOR, PARAPET = 4.2, 3.4, 0.9
AWNING_LOW = 2.55  # nothing hangs over the sidewalk lower than this

_frame = Transformer.from_crs(
    'EPSG:4326', f'+proj=tmerc +lat_0={ORIGIN[0]} +lon_0={ORIGIN[1]} +datum=WGS84 +units=m', always_xy=True)


def to_xz(lat, lon):
    x, north = _frame.transform(lon, lat)
    return x, -north


def to_latlon(x, z):
    lon, lat = _frame.transform(x, -z, direction='INVERSE')
    return lat, lon


@lru_cache(maxsize=None)
def linear(color):
    """sRGB hex to linear 0-1, which glTF vertex colors use."""
    c = np.array([int(color[i:i + 2], 16) for i in (1, 3, 5)]) / 255
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def smoothstep(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


# ---------------------------------------------------------------- meshes


class Mesh:
    """Collects vertex-colored triangles."""

    def __init__(self):
        self.verts, self.colors, self.faces, self.count = [], [], [], 0
        self.alphas = []

    def add(self, verts, faces, color, alpha=1.0):
        """`alpha` is never transparency: the game reads it as a surface code or a direction."""
        verts = np.asarray(verts, float)
        color = linear(color) if isinstance(color, str) else np.asarray(color)
        self.verts.append(verts)
        self.colors.append(np.broadcast_to(color, verts.shape))
        self.alphas.append(np.broadcast_to(np.asarray(alpha, float), len(verts)))
        self.faces.append(np.asarray(faces) + self.count)
        self.count += len(verts)

    def quad(self, a, b, c, d, color, alpha=1.0):
        self.add([a, b, c, d], [[0, 1, 2], [0, 2, 3]], color, alpha)

    def build(self):
        rgb = np.round(np.concatenate(self.colors) * 255).astype(np.uint8)
        rgba = np.column_stack([rgb, np.round(np.concatenate(self.alphas) * 255).astype(np.uint8)])
        return np.concatenate(self.verts), np.concatenate(self.faces), rgba


class Panes:
    """Window panes, each kept as two opposite corners. The game makes the rectangles when it loads the tile."""

    def __init__(self):
        self.corners = []

    def add(self, low, high):
        """(n, 3) lower left and upper right corners, seen from inside."""
        self.corners.append(np.stack([low, high], 1).reshape(-1, 3))


def export_glb(meshes, path):
    """Writes the meshes compactly: 16-bit indices where they fit, and panes as bare points."""
    chunks, views, accessors, nodes, shapes = [], [], [], [], []

    def store(array, component, kind, target, **extra):
        data = array.tobytes()
        views.append(dict(buffer=0, byteOffset=sum(map(len, chunks)), byteLength=len(data), target=target))
        chunks.append(data + b'\0' * (-len(data) % 4))
        accessors.append(dict(bufferView=len(views) - 1, componentType=component, count=len(array), type=kind, **extra))
        return len(accessors) - 1

    def points(verts):
        verts = verts.astype('<f4')
        return store(verts, 5126, 'VEC3', 34962, min=verts.min(0).tolist(), max=verts.max(0).tolist())

    for name, mesh in meshes.items():
        if isinstance(mesh, Panes):
            if not mesh.corners:
                continue
            part = dict(attributes=dict(POSITION=points(np.concatenate(mesh.corners))), mode=0)
        elif mesh.count:
            verts, faces, colors = mesh.build()
            small = len(verts) < 65535
            part = dict(attributes=dict(POSITION=points(verts), COLOR_0=store(colors, 5121, 'VEC4', 34962, normalized=True)),
                        indices=store(faces.reshape(-1).astype('<u2' if small else '<u4'), 5123 if small else 5125, 'SCALAR', 34963))
        else:
            continue
        nodes.append(dict(name=name, mesh=len(shapes)))
        shapes.append(dict(name=name, primitives=[part]))
    body = b''.join(chunks)
    head = json.dumps(dict(
        asset=dict(version='2.0', generator='bake_bend_tiles.py'), scene=0, scenes=[dict(nodes=list(range(len(nodes))))],
        nodes=nodes, meshes=shapes, accessors=accessors, bufferViews=views, buffers=[dict(byteLength=len(body))]),
        separators=(',', ':')).encode()
    head += b' ' * (-len(head) % 4)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(struct.pack('<4sII', b'glTF', 2, 28 + len(head) + len(body)) + struct.pack('<I4s', len(head), b'JSON') + head
                     + struct.pack('<I4s', len(body), b'BIN\0') + body)


def polygons(geometry):
    if geometry.is_empty:
        return []
    if isinstance(geometry, Polygon):
        return [geometry]
    return [g for g in getattr(geometry, 'geoms', []) for g in polygons(g)]


def add_flat(mesh, geometry, y, color, alpha=1.0):
    """Triangulates polygons in the x/z plane, facing up. `alpha` may be worked out from the (n, 2) points."""
    for poly in polygons(geometry):
        if poly.area < 0.05:
            continue
        triangles = shapely.get_parts(shapely.constrained_delaunay_triangles(poly))
        if not len(triangles):
            continue
        ring = shapely.get_coordinates(triangles).reshape(-1, 4, 2)[:, :3]
        a, b, c = ring[:, 0], ring[:, 1], ring[:, 2]
        up = (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0]) - (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) > 0
        ring = np.where(up[:, None, None], ring, ring[:, ::-1])
        points, index = np.unique(np.round(ring.reshape(-1, 2), 3), axis=0, return_inverse=True)
        mesh.add(np.column_stack([points[:, 0], np.full(len(points), y), points[:, 1]]), index.reshape(-1, 3), color,
                 alpha(points) if callable(alpha) else alpha)


def add_area(mesh, geometry, height, color, alpha=1.0):
    """Like add_flat, with the height and color worked out for each corner from its (n, 2) x/z points."""
    flat = Mesh()
    add_flat(flat, geometry, 0.0, WALL)
    for verts, faces, start in zip(flat.verts, flat.faces, np.cumsum([0] + [len(v) for v in flat.verts])):
        at = verts[:, [0, 2]]
        verts[:, 1] = height(at) if callable(height) else height
        mesh.add(verts, faces - start, color(at) if callable(color) else color,
                 alpha(at) if callable(alpha) else alpha)


def add_sides(mesh, geometry, top, bottom, color, area, inward=False, where=None):
    """Upright faces around an area, facing out of it or into it. The edges where a tile was cut are left open.
    `top` may be worked out from (n, 2) points."""
    x0, z0, x1, z1 = area.bounds
    for poly in polygons(geometry):
        poly = shapely.orient_polygons(poly)
        for ring in [poly.exterior, *poly.interiors]:
            points = np.array(ring.coords)
            for p, q in zip(points[:-1], points[1:]):
                if any(abs(p[i] - v) < 1e-3 and abs(q[i] - v) < 1e-3 for i, v in ((0, x0), (0, x1), (1, z0), (1, z1))):
                    continue
                if where is not None and not where.intersects(shapely.Point((p + q) / 2)):
                    continue
                if inward:
                    p, q = q, p
                high = top(np.array([p, q])) if callable(top) else (top, top)
                mesh.quad([p[0], high[0], p[1]], [q[0], high[1], q[1]], [q[0], bottom, q[1]], [p[0], bottom, p[1]], color)


# ---------------------------------------------------------------- lines


def along(points):
    """Distance of each point from the start."""
    steps = np.hypot(np.diff(points[:, 0]), np.diff(points[:, -1]))
    return np.concatenate([[0], np.cumsum(steps)])


def cut(points, start, end):
    """Part of a polyline between two distances."""
    s = along(points)
    start, end = max(0, start), min(s[-1], end)
    if end - start < 0.05:
        return None
    keep = points[(s > start + 1e-3) & (s < end - 1e-3)]
    ends = [np.array([np.interp(t, s, points[:, k]) for k in range(points.shape[1])]) for t in (start, end)]
    return np.vstack([ends[0], keep, ends[1]])


def offset(points, distance):
    """Moves an (x, y, z) polyline sideways; positive is right."""
    d = np.diff(points[:, [0, 2]], axis=0)
    d /= np.maximum(np.hypot(d[:, 0], d[:, 1]), 1e-9)[:, None]
    normals = np.column_stack([-d[:, 1], d[:, 0]])
    mid = np.vstack([normals[:1], normals[:-1] + normals[1:], normals[-1:]])
    mid /= np.maximum(np.hypot(mid[:, 0], mid[:, 1]), 1e-9)[:, None]
    near = np.vstack([normals[:1], normals])
    scale = 1 / np.maximum((mid * near).sum(axis=1), 0.5)
    out = points.copy()
    out[:, [0, 2]] += mid * (scale * distance)[:, None]
    return out


def round_corners(points):
    """Curves the map's hard bends. Returns the line and where each original point ended up along it."""
    out, index = [points[0]], [0]
    for before, corner, after in zip(points, points[1:], points[2:]):
        a, b = before - corner, after - corner
        la, lb = np.hypot(a[0], a[2]), np.hypot(b[0], b[2])
        bend = math.pi - math.acos(np.clip((a @ b) / max(la * lb, 1e-9), -1, 1))
        if bend < math.radians(4) or bend > math.radians(100):
            out.append(corner)
            index.append(len(out) - 1)
            continue
        reach = min(la * 0.48, lb * 0.48, 14.0)
        p, q = corner + a / la * reach, corner + b / lb * reach
        steps = 2 * max(1, math.ceil(math.degrees(bend) / 14))
        for t in np.linspace(0, 1, steps + 1):
            out.append(p * (1 - t) ** 2 + corner * 2 * t * (1 - t) + q * t ** 2)
        index.append(len(out) - 1 - steps // 2)
    out.append(points[-1])
    index.append(len(out) - 1)
    line = np.array(out)
    return line, along(line)[index]


def heading_of(vector):
    return math.atan2(vector[0], vector[1])


def compass(heading):
    """Compass bearing in degrees for a game heading (0 = south, +90 = east)."""
    return round((180 - math.degrees(heading)) % 360, 1)


def straight(link, direction, s, start, end):
    """Short straight line along travel, from s + start to s + end. Keeps paint square on curves."""
    point, heading = position(link, direction, s)
    ahead = np.array([math.sin(heading), 0, math.cos(heading)])
    line = link.travel(direction)
    total = along(line)
    out = np.array([point + ahead * start, point + ahead * end])
    out[:, 1] = np.interp([s + start, s + end], total, line[:, 1])
    return out


def turn_between(a, b):
    """Signed heading change from a to b; positive is left."""
    return math.atan2(math.sin(b - a), math.cos(b - a))


# ---------------------------------------------------------------- elevation


class Elevation:
    """Samples Terrarium-encoded elevation tiles, in meters above sea level."""

    def __init__(self, zoom):
        self.zoom, self.tiles = zoom, {}

    def _tile(self, x, y):
        if (x, y) not in self.tiles:
            path = CACHE / 'elevation' / f'{self.zoom}_{x}_{y}.png'
            if not path.exists():
                url = f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{self.zoom}/{x}/{y}.png'
                response = requests.get(url, timeout=60)
                response.raise_for_status()
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(response.content)
            rgb = np.asarray(Image.open(io.BytesIO(path.read_bytes())).convert('RGB'), float)
            self.tiles[x, y] = rgb[..., 0] * 256 + rgb[..., 1] + rgb[..., 2] / 256 - 32768
        return self.tiles[x, y]

    def sample(self, lat, lon):
        lat, lon = np.asarray(lat, float), np.asarray(lon, float)
        n = 256 * 2 ** self.zoom
        px = (lon + 180) / 360 * n - 0.5
        py = (1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * n - 0.5
        x0, y0 = np.floor(px).astype(int), np.floor(py).astype(int)
        fx, fy = px - x0, py - y0

        def pixel(x, y):
            out = np.empty(x.shape)
            for key in {*zip((x // 256).ravel().tolist(), (y // 256).ravel().tolist())}:
                mask = (x // 256 == key[0]) & (y // 256 == key[1])
                out[mask] = self._tile(*key)[y[mask] % 256, x[mask] % 256]
            return out

        return ((pixel(x0, y0) * (1 - fx) + pixel(x0 + 1, y0) * fx) * (1 - fy)
                + (pixel(x0, y0 + 1) * (1 - fx) + pixel(x0 + 1, y0 + 1) * fx) * fy)


class Terrain:
    """Town is flat at y = 0; Pilot Butte rises from it using real elevations."""

    def __init__(self, tiles):
        txs, tzs = [t[0] for t in tiles], [t[1] for t in tiles]
        self.x = np.arange(min(txs) * TILE, (max(txs) + 1) * TILE + 1, GRID)
        self.z = np.arange(min(tzs) * TILE, (max(tzs) + 1) * TILE + 1, GRID)
        dem = Elevation(14)
        cx, cz = to_xz(*PILOT_BUTTE)
        ring = np.linspace(0, 2 * np.pi, 73)
        base = np.percentile(dem.sample(*to_latlon(cx + 540 * np.cos(ring), cz + 540 * np.sin(ring))), 40)
        gx, gz = np.meshgrid(self.x, self.z)
        fade = 1 - smoothstep((np.hypot(gx - cx, gz - cz) - 380) / 180)
        self.h = np.zeros(gx.shape)
        on = fade > 0
        if on.any():
            self.h[on] = np.maximum(0, dem.sample(*to_latlon(gx[on], gz[on])) - base) * fade[on]

    def at(self, x, z):
        x, z = np.asarray(x, float), np.asarray(z, float)
        i = np.clip((x - self.x[0]) / GRID, 0, len(self.x) - 1.001)
        j = np.clip((z - self.z[0]) / GRID, 0, len(self.z) - 1.001)
        i0, j0 = i.astype(int), j.astype(int)
        fi, fj = i - i0, j - j0
        h = self.h
        return ((h[j0, i0] * (1 - fi) + h[j0, i0 + 1] * fi) * (1 - fj)
                + (h[j0 + 1, i0] * (1 - fi) + h[j0 + 1, i0 + 1] * fi) * fj)

    def bench(self, links):
        """Cuts a level shelf under hillside roads so the ground never pokes through them."""
        spine = [(p, l.reach) for l in links if l.hill for p in cut_every(l.line, 3) if p[1] > 0.02]
        if not spine:
            return
        points = np.array([p for p, _ in spine])
        reach = np.array([r for _, r in spine])
        tree = shapely.STRtree(shapely.points(points[:, 0], points[:, 2]))
        gx, gz = np.meshgrid(self.x, self.z)
        near, dist = tree.query_nearest(shapely.points(gx.ravel(), gz.ravel()), return_distance=True,
                                        all_matches=False, max_distance=30)
        for (cell, spot), d in zip(near.T, dist):
            if d < reach[spot] + GRID * 1.5:
                self.h.flat[cell] = max(0, points[spot, 1] - 0.35)


def cut_every(points, step):
    s = along(points)
    marks = np.unique(np.concatenate([s, np.arange(0, s[-1], step)]))
    return np.column_stack([np.interp(marks, s, points[:, k]) for k in range(points.shape[1])])


# ---------------------------------------------------------------- roads


class Link:
    """One stretch of road with constant lanes, between two nodes. Runs in the map's direction."""

    def __init__(self, way, nodes, xz):
        tags = way['tags']
        self.way, self.tags, self.nodes = way['id'], tags, nodes
        self.id = f"{way['id']}:{nodes[0]}"
        self.u, self.v = nodes[0], nodes[-1]
        self.name = tags.get('name')
        self.highway = tags['highway']
        self.base = self.highway.removesuffix('_link')
        self.main = self.highway in MAIN
        self.oneway = tags['oneway']
        self.ring = tags.get('junction') in ('roundabout', 'circular')
        flat = np.array([xz[n] for n in nodes])
        self.line, self.node_at = round_corners(np.column_stack([flat[:, 0], np.zeros(len(flat)), flat[:, 1]]))
        self.length = along(self.line)[-1]
        self.node_s = dict(zip(nodes, self.node_at))
        if self.u == self.v:
            self.node_s[self.u] = 0.0
        self.hill = False
        self._cross_section()
        self._speed()
        self.trim = {'u': 0.0, 'v': 0.0}

    def _number(self, key):
        try:
            return int(float(str(self.tags.get(key)).split(';')[0]))
        except ValueError:
            return None

    def _cross_section(self):
        tags, kind = self.tags, self.highway
        total = self._number('lanes')
        self.lanes_source = tags.get('lanes_source') or ('osm' if total else 'inferred')
        self.lane_width = (3.65 if kind in ('motorway', 'trunk') else 4.2 if kind.endswith('_link')
                           else 2.75 if kind == 'service' else 3.3)
        self.center = 0.0
        if self.oneway:
            self.fwd, self.back = total or (2 if kind in ('motorway', 'trunk') else 1), 0
        else:
            fwd, back = self._number('lanes:forward'), self._number('lanes:backward')
            both = self._number('lanes:both_ways') or 0
            total = max(2, total or 2)
            if not both and not fwd and not back and total % 2:
                both = 1  # an odd count on a two-way road is almost always a center turn lane
                self.lanes_source = 'inferred'
            if both:
                self.center = 3.6
            fwd = fwd or (total - both - back if back else (total - both) // 2)
            back = back or total - both - fwd
            self.fwd, self.back = max(1, fwd), max(1, back)
        if self.ring:
            self.lane_width = 4.3 if self.fwd > 1 else 5.0

        def bike(side):
            return any(tags.get(k) == 'lane' for k in (f'cycleway:{side}', 'cycleway:both', 'cycleway'))
        self.bike_right = 1.6 if bike('right') and not self.ring else 0.0
        self.bike_left = 1.6 if bike('left') and not self.oneway else 0.0
        shoulder = 1.2 if kind in ('residential', 'living_street') else 1.8 if kind in ('motorway', 'trunk') else 0.4
        left_shoulder = 0.8 if kind in ('motorway', 'trunk') else shoulder

        # `split` is where forward traffic starts; the whole street is centered on the map line.
        width_back = self.back * self.lane_width
        width_fwd = self.fwd * self.lane_width
        self.split = (width_back - width_fwd) / 2
        if tags.get('flared'):
            self.split = -self.lane_width / 2  # the extra lane goes on the outside
        self.lo = self.split - self.center / 2 - width_back - self.bike_left - left_shoulder
        self.hi = self.split + self.center / 2 + width_fwd + self.bike_right + shoulder
        self.reach = max(-self.lo, self.hi)

    def _speed(self):
        text = str(self.tags.get('maxspeed', ''))
        if text.endswith('mph'):
            self.mph, self.speed_source = int(text.split()[0]), 'osm'
        else:
            # ORS 811.111 statutory speeds: 15 alleys, 20 business districts, 25 residence districts.
            self.speed_source = 'inferred'
            self.mph = 15 if self.highway == 'service' else 45 if self.highway == 'trunk' else 25

    def lanes(self):
        """(id, direction, center offset, turn) from left to right."""
        w, out = self.lane_width, []
        for i in reversed(range(self.back)):
            out.append((f'{self.id}:b{i}', 'backward', self.split - self.center / 2 - (i + 0.5) * w))
        if self.center:
            out.append((f'{self.id}:c', 'both', self.split))
        for i in range(self.fwd):
            out.append((f'{self.id}:f{i}', 'forward', self.split + self.center / 2 + (i + 0.5) * w))
        return out

    def allows(self, direction):
        return direction == 'forward' or not self.oneway

    def travel(self, direction):
        """Centerline in the direction of travel."""
        return self.line if direction == 'forward' else self.line[::-1]

    def span(self, direction):
        """Offsets of the lanes used by one direction, measured to the right of travel."""
        if direction == 'forward':
            return self.split + self.center / 2, self.split + self.center / 2 + self.fwd * self.lane_width
        return -(self.split - self.center / 2), -(self.split - self.center / 2) + self.back * self.lane_width

    def away(self, end):
        """Unit x/z direction leaving the node at 'u' or 'v'."""
        line = self.line if end == 'u' else self.line[::-1]
        part = cut(line, 0, min(8.0, self.length))
        d = part[-1, [0, 2]] - part[0, [0, 2]]
        return d / max(np.hypot(*d), 1e-9)


class Roads:
    def __init__(self, bbox, terrain):
        self.xz, self.node_tags = {}, {}
        ways = self._download(bbox)
        self._share_lane_counts(ways)
        self._apply_overrides(ways)
        self.links = self._split(ways)
        self.ends = defaultdict(list)
        for link in self.links:
            if link.main:
                self.ends[link.u].append((link, 'u'))
                self.ends[link.v].append((link, 'v'))
        self.on_node = defaultdict(list)
        for link in self.links:
            if link.main:
                for node in link.nodes:
                    self.on_node[node].append(link)
        self._heights(terrain)
        self._trims()

    # -- loading

    def _download(self, bbox):
        ox.settings.cache_folder = CACHE / 'osm'
        ox.settings.useful_tags_way = ['highway', 'name', 'lanes', 'lanes:forward', 'lanes:backward',
                                       'lanes:both_ways', 'turn:lanes', 'turn:lanes:forward', 'turn:lanes:backward',
                                       'maxspeed', 'oneway', 'junction', 'bridge', 'layer', 'tunnel', 'service',
                                       'cycleway', 'cycleway:right', 'cycleway:left', 'cycleway:both']
        ox.settings.useful_tags_node = ['highway', 'direction', 'traffic_signals', 'traffic_signals:direction',
                                        'stop', 'crossing', 'crossing:markings', 'crossing:signals', 'crossing:island']
        pattern = '|'.join(sorted(HIGHWAYS))
        graph = ox.graph_from_bbox(bbox, custom_filter=f'["highway"~"^({pattern})$"]["area"!~"yes"]',
                                   simplify=False, retain_all=True, truncate_by_edge=True)
        for node, data in graph.nodes(data=True):
            self.xz[node] = to_xz(data['y'], data['x'])
            self.node_tags[node] = data
        edges, tags = defaultdict(list), {}
        for u, v, data in graph.edges(data=True):
            if not data.get('reversed') and u != v:
                edges[data['osmid']].append((u, v))
                tags[data['osmid']] = data
        ways = []
        for osmid in sorted(edges):
            data = tags[osmid]
            if data.get('tunnel') in ('yes', 'culvert'):
                continue
            for nodes in chains(edges[osmid]):
                ways.append(dict(id=osmid, nodes=nodes, tags=dict(data)))
        return ways

    def _share_lane_counts(self, ways):
        """Blocks with no lane count borrow the most common one on the same street."""
        key = lambda t: (t.get('name'), t['highway'], t['oneway'])
        counts = defaultdict(lambda: defaultdict(float))
        for way in ways:
            tags = way['tags']
            if tags.get('name') and tags.get('lanes') and not tags.get('junction'):
                size = sum(math.dist(self.xz[a], self.xz[b]) for a, b in zip(way['nodes'], way['nodes'][1:]))
                counts[key(tags)][tags['lanes']] += size
        for way in ways:
            found = counts.get(key(way['tags']))
            if found and not way['tags'].get('lanes') and not way['tags'].get('junction'):
                way['tags'].update(lanes=max(found, key=found.get), lanes_source='inferred')

    def _apply_overrides(self, ways):
        for fix in STREET_OVERRIDES:
            for way in ways:
                tags = way['tags']
                if tags.get('name') not in fix['names'] or tags['highway'] != fix['highway'] or tags['oneway']:
                    continue
                each, center = fix['through_each_way'], int(fix['center_turn_lane'])
                tags.update({'lanes': str(2 * each + center), 'lanes:forward': str(each), 'lanes:backward': str(each),
                             'lanes:both_ways': str(center), 'lanes_source': 'override',
                             'left_signal': fix['left_signal']})
        for fix in ROUNDABOUT_OVERRIDES:
            cx, cz = to_xz(*fix['at'])
            dist = lambda n: math.hypot(self.xz[n][0] - cx, self.xz[n][1] - cz)
            for way in list(ways):
                tags, nodes = way['tags'], way['nodes']
                if tags['highway'] not in MAIN or min(map(dist, nodes)) > fix['flare']:
                    continue
                changes = dict(lanes=str(fix['lanes']), lanes_source='override')
                if tags.get('junction') == 'roundabout':
                    if max(map(dist, nodes)) < 40:
                        tags.update(changes)
                    continue
                if not tags['oneway']:
                    continue
                # Break the leg where it leaves the flare, then widen the inner part.
                pieces, piece = [], [nodes[0]]
                for a, b in zip(nodes, nodes[1:]):
                    da, db = dist(a) - fix['flare'], dist(b) - fix['flare']
                    if da * db < 0:
                        t = da / (da - db)
                        new = f"{way['id']}x{a}"
                        self.xz[new] = tuple(np.array(self.xz[a]) * (1 - t) + np.array(self.xz[b]) * t)
                        self.node_tags[new] = {}
                        pieces.append(piece + [new])
                        piece = [new]
                    piece.append(b)
                pieces.append(piece)
                ways.remove(way)
                for piece in pieces:
                    middle = np.mean([self.xz[n] for n in piece], axis=0)
                    inside = math.hypot(middle[0] - cx, middle[1] - cz) < fix['flare']
                    ways.append(dict(id=way['id'], nodes=piece,
                                     tags={**tags, **(dict(changes, flared=True) if inside else {})}))

    def _split(self, ways):
        """Main roads break at main junctions and tag changes; driveways only break other driveways."""
        degree = {True: defaultdict(set), False: defaultdict(set)}
        self.graph = nx.Graph()
        for way in ways:
            main = way['tags']['highway'] in MAIN
            for a, b in zip(way['nodes'], way['nodes'][1:]):
                self.graph.add_edge(a, b, length=math.dist(self.xz[a], self.xz[b]))
                for level in ((True, False) if main else (False,)):
                    degree[level][a].add(b)
                    degree[level][b].add(a)
        self.degree = {n: len(s) for n, s in degree[True].items()}
        links, used = [], defaultdict(int)
        for way in ways:
            count = degree[way['tags']['highway'] in MAIN]
            piece = [way['nodes'][0]]
            for node in way['nodes'][1:]:
                piece.append(node)
                if len(count[node]) > 2 or node == way['nodes'][-1]:
                    link = Link(way, piece, self.xz)
                    if link.length > 0.2:
                        used[link.id] += 1
                        if used[link.id] > 1:  # a way that passes the same node twice
                            link.id += f'.{used[link.id]}'
                        links.append(link)
                    piece = [node]
        return links

    # -- shape

    def _heights(self, terrain):
        """Lifts bridges that cross other roads and eases everything connected to them back down."""
        lines = [LineString(l.line[:, [0, 2]]) for l in self.links]
        tree = shapely.STRtree(lines)
        sources, self.crossings = set(), []
        for i, link in enumerate(self.links):
            if link.tags.get('bridge') in (None, 'no'):
                continue
            for j in tree.query(lines[i], predicate='crosses'):
                other = self.links[j]
                if set(other.nodes) & set(link.nodes) or other.tags.get('bridge') == 'yes':
                    continue
                sources |= set(link.nodes)
                point = lines[i].intersection(lines[j])
                self.crossings.append((link, other, point.representative_point()))
        far = nx.multi_source_dijkstra_path_length(self.graph, sources, cutoff=RAMP_LENGTH, weight='length') \
            if sources else {}
        for link in self.links:
            near = any(n in far for n in link.nodes)
            hill = terrain.at(link.line[:, 0], link.line[:, 2]).max() > 0
            if not near and not hill:
                continue
            link.hill = hill
            old_s = link.node_at
            dist = np.array([far.get(n, 1e6) for n in link.nodes])
            line = cut_every(link.line, 6)
            s = along(line)
            k = np.clip(np.searchsorted(old_s, s, side='right') - 1, 0, len(old_s) - 2)
            reach = np.minimum(dist[k] + s - old_s[k], dist[k + 1] + old_s[k + 1] - s)
            line[:, 1] = BRIDGE_HEIGHT * (1 - smoothstep(reach / RAMP_LENGTH))
            if hill:
                # Average the ground over 60 m, narrowing to nothing at the ends so connected links still meet.
                window = np.minimum(30, np.minimum(s, s[-1] - s))
                spots = s + np.linspace(-1, 1, 13)[:, None] * window
                line[:, 1] += terrain.at(np.interp(spots, s, line[:, 0]), np.interp(spots, s, line[:, 2])).mean(axis=0)
            link.line = line

    def _trims(self):
        """How far each link's paint stops short of the junction at either end."""
        for node, ends in self.ends.items():
            for link, end in ends:
                if link.ring or self.degree[node] < 3:
                    continue
                d0, widest = link.away(end), 0.0
                for other, other_end in ends:
                    if other is link:
                        continue
                    d1 = other.away(other_end)
                    angle = math.acos(np.clip(d0 @ d1, -1, 1))
                    if math.radians(35) < angle < math.radians(145):
                        widest = max(widest, min(20.0, other.reach / math.sin(angle)) + 1.0)
                link.trim[end] = min(widest, link.length * 0.8)

    # -- traffic queries

    def step(self, node, came_from):
        """The only way onward from a plain (non-junction) node."""
        options = [(l, e) for l, e in self.ends[node] if l is not came_from]
        if self.degree.get(node) != 2 or len(options) != 1:
            return None
        link, end = options[0]
        direction = 'forward' if end == 'u' else 'backward'
        return (link, direction) if link.allows(direction) else None

    def junction_ahead(self, link, direction, s):
        """(junction node, distance, final link, direction) reached by driving on, or None."""
        distance = link.length - s
        for _ in range(12):
            node = link.v if direction == 'forward' else link.u
            if self.degree.get(node, 0) >= 3:
                return node, distance, link, direction
            onward = self.step(node, link)
            if not onward:
                return None
            link, direction = onward
            distance += link.length
        return None

    def walk_back(self, link, direction, s, distance):
        """Path covering `distance` meters before position s. Returns (points, pieces, length found)."""
        parts, pieces, found = [], [], 0.0
        for _ in range(12):
            start = max(0.0, s - (distance - found))
            part = cut(link.travel(direction), start, s)
            if part is not None:
                parts.insert(0, part)
                pieces.insert(0, (link, direction, start, s))
                found += s - start
            if found > distance - 0.1:
                break
            node, end = (link.u, 'u') if direction == 'forward' else (link.v, 'v')
            ahead = heading_of(link.away(end))
            best = None
            for other, other_end in self.ends[node]:
                way = 'forward' if other_end == 'v' else 'backward'
                if other is link or not other.allows(way):
                    continue
                bend = abs(turn_between(heading_of(-other.away(other_end)), ahead))
                if bend < math.radians(40) and (best is None or bend < best[0]):
                    best = (bend, other, way)
            if not best or any(best[1] is p[0] for p in pieces):
                break
            _, link, direction = best
            s = link.length
        return (np.vstack(parts) if parts else None), pieces, found


def chains(edges):
    """Orders directed node pairs into continuous paths."""
    after = defaultdict(list)
    for u, v in edges:
        after[u].append(v)
    targets = {v for _, v in edges}
    starts = [u for u, _ in edges if u not in targets] + [u for u, _ in edges]
    for start in starts:
        while after[start]:
            path = [start]
            while after[path[-1]]:
                path.append(after[path[-1]].pop(0))
                if path[-1] == start:
                    break
            yield path


# ---------------------------------------------------------------- traffic control


def position(link, direction, s, side=0.0):
    """((x, y, z), heading) at s meters along the direction of travel, `side` meters to the right."""
    line = link.travel(direction)
    total = along(line)
    s = float(np.clip(s, 0, total[-1]))
    point = np.array([np.interp(s, total, line[:, k]) for k in range(3)])
    ahead = cut(line, s - 1.5, s + 1.5)
    d = ahead[-1, [0, 2]] - ahead[0, [0, 2]]
    d /= max(np.hypot(*d), 1e-9)
    return point + np.array([-d[1] * side, 0, d[0] * side]), heading_of(d)


class Controls:
    """Signals, signs, crosswalks and turn-signal zones."""

    def __init__(self, roads):
        self.roads = roads
        self.crosswalks = self._crosswalks()
        self.cross_s = defaultdict(list)
        for c in self.crosswalks:
            self.cross_s[c['link'].id].append(c['s'])
        self.controls = []
        self._signals()
        self._signs()
        self._roundabouts()
        self.zones = self._zones()
        # Added last, so they never move a stop line.
        self.unmarked = self._unmarked()

    def _unmarked(self):
        """
        Oregon has a crosswalk at every intersection, painted or not (ORS 801.220), and the map rarely records
        the unpainted ones. Adds one on each street leg that has no mapped crossing, where a differently named
        street runs across it. Driveways, alleys, ramps and a road splitting in two do not count.
        """
        walkable = {'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street'}
        signals = {n for c in self.controls if c['type'] == 'traffic_signals' for a in c['approaches']
                   for n in [a['junction']]}
        out = []
        for node, ends in self.roads.ends.items():
            if self.roads.degree[node] < 3 or any(l.ring for l, _ in ends):
                continue
            for link, end in ends:
                trim = link.trim[end]
                if link.highway not in walkable or trim <= 0 or link.length < trim + 4:
                    continue
                if not any(other is not link and other.highway in walkable and other.name and other.name != link.name
                           and abs(math.sin(heading_of(other.away(e)) - heading_of(link.away(end)))) > math.sqrt(0.5)
                           for other, e in ends):
                    continue
                # Just inside the junction side of the stop line.
                back = max(1.0, trim - 1.5)
                s = back if end == 'u' else link.length - back
                if any(abs(s - other) < 18 for other in self.cross_s[link.id]):
                    continue
                out.append(dict(id=f'crosswalk:{node}:{link.id}', link=link, s=s, style='none',
                                signal=node in signals, island=False, inferred=True))
        return out

    def _crosswalks(self):
        out = []
        for node, tags in self.roads.node_tags.items():
            on = [l for l in self.roads.on_node.get(node, []) if not l.ring]
            if tags.get('highway') != 'crossing' or not on:
                continue
            link, kind = on[0], tags.get('crossing')
            paint = tags.get('crossing:markings')
            signal = kind == 'traffic_signals' or tags.get('crossing:signals') == 'yes'
            marked = paint not in (None, 'no') or (paint is None and (signal or kind in ('marked', 'zebra')))
            style = 'none' if not marked else 'lines' if paint in ('lines', 'dashes') or (signal and not paint) \
                else 'zebra'
            out.append(dict(node=node, link=link, s=link.node_s[node], style=style, signal=signal,
                            island=tags.get('crossing:island') == 'yes', inferred=marked and paint is None))
        return out

    def _stop_s(self, link, direction, node_s=None):
        """Stop line position along travel: behind the crossing street and any crosswalk."""
        end = 'v' if direction == 'forward' else 'u'
        limit = link.length - link.trim[end]
        if any(l.ring for l, _ in self.roads.ends[link.v if end == 'v' else link.u]):
            return max(limit, min(1.0, link.length / 2))  # yield at the circle, past the crosswalk
        s = min(limit, node_s) if node_s is not None else limit
        for c in self.cross_s[link.id]:
            at = c if direction == 'forward' else link.length - c
            if link.length - at < 30 and s > at - 2.7:
                s = at - 2.7
        return max(min(s, link.length), min(1.0, link.length / 2))

    def _approach(self, link, direction, junction, node_s=None):
        s = self._stop_s(link, direction, node_s)
        left, right = link.span(direction)
        point, heading = position(link, direction, s, (left + right) / 2)
        edge = link.hi if direction == 'forward' else -link.lo
        post, _ = position(link, direction, s, edge + 0.9)
        return dict(link=link, direction=direction, junction=junction, s=s, heading=heading, point=point,
                    left=left, right=right, post=post)

    def _node_approaches(self, node, tag):
        """Approaches governed by a sign or signal node, honoring its direction tag."""
        roads = self.roads
        found = []
        for link in roads.on_node.get(node, []):
            for direction in ('forward', 'backward'):
                s = link.node_s[node] if direction == 'forward' else link.length - link.node_s[node]
                if not link.allows(direction) or (s < 0.01 and link.u != link.v):
                    continue
                if tag in ('forward', 'backward') and tag != direction and not link.oneway:
                    continue
                ahead = roads.junction_ahead(link, direction, s)
                if ahead:
                    found.append((ahead[1], link, direction, ahead[0], s))
        if found and tag not in ('forward', 'backward', 'both'):
            found = [min(found, key=lambda f: f[0])]  # no direction given: it faces the nearest junction
        return [(l, d, j, s) for dist, l, d, j, s in found if dist < 60]

    def _signals(self):
        roads = self.roads
        at_junction, on_approach = {}, []
        for node, tags in roads.node_tags.items():
            if tags.get('highway') != 'traffic_signals' or node not in roads.on_node:
                continue
            if roads.degree.get(node, 0) >= 3:
                at_junction[node] = 'osm'
            else:
                for a in self._node_approaches(node, tags.get('traffic_signals:direction') or tags.get('direction')):
                    on_approach.append(a)
                    at_junction.setdefault(a[2], 'osm')
        # Pedestrian signals on two or more legs mean the whole junction is signalized.
        signal_walks = [roads.xz[c['node']] for c in self.crosswalks if c['signal']]
        for node, degree in roads.degree.items():
            if degree < 3 or any(l.ring for l, _ in roads.ends[node]):
                continue
            here = roads.xz[node]
            if any(math.dist(here, roads.xz[n]) < 45 for n in at_junction):
                continue
            legs = [heading_of(l.away(e)) for l, e in roads.ends[node]]
            if not any(math.radians(45) < abs(turn_between(a, b)) < math.radians(135) for a in legs for b in legs):
                continue  # a divided road splitting at a mid-block crossing, not a cross street
            if sum(math.dist(here, w) < 25 for w in signal_walks) >= 2:
                at_junction[node] = 'inferred'

        # Divided roads have several nodes per intersection; treat them as one.
        near = nx.Graph()
        near.add_nodes_from(at_junction)
        for a in at_junction:
            for b in at_junction:
                if a != b and math.dist(roads.xz[a], roads.xz[b]) < 35:
                    near.add_edge(a, b)
        for group in nx.connected_components(near):
            approaches, seen = [], set()
            for link, direction, junction, s in on_approach:
                if junction in group:
                    approaches.append(self._approach(link, direction, junction, s))
                    seen.add((link.id, direction))
                    _, _, last, last_dir = roads.junction_ahead(link, direction, s)
                    seen.add((last.id, last_dir))
            for node in group:
                for link, end in roads.ends[node]:
                    direction = 'forward' if end == 'v' else 'backward'
                    inside = link.u in group and link.v in group
                    if inside or not link.allows(direction) or (link.id, direction) in seen:
                        continue
                    approaches.append(self._approach(link, direction, node))
            source = 'osm' if any(at_junction[n] == 'osm' for n in group) else 'inferred'
            if not approaches or (source == 'inferred' and len(approaches) < 3):
                continue
            for a in approaches:
                a['left_turn'] = self._left_turn(a, approaches, group)
                a['guides'] = self._left_guides(a, group)
            center = np.mean([roads.xz[n] for n in group], axis=0)
            self.controls.append(dict(type='traffic_signals', nodes=sorted(group, key=str), center=center,
                                      source=source, approaches=approaches))
        self.signalized = set(at_junction)

    def _left_turn(self, approach, approaches, group):
        """A dedicated left lane facing oncoming traffic gets a flashing yellow arrow (always inferred)."""
        link, heading = approach['link'], approach['heading']
        turn_tag = link.tags.get('turn:lanes:' + approach['direction']) or \
            (link.tags.get('turn:lanes') if link.oneway else None) or ''
        lane = bool(link.center) or 'left' in turn_tag.split('|')[0].split(';')
        exits = [heading_of(l.away(e)) for n in group for l, e in self.roads.ends[n]
                 if l.allows('forward' if e == 'u' else 'backward') and not (l.u in group and l.v in group)]
        can_turn = any(math.radians(40) < turn_between(heading, h) < math.radians(140) for h in exits)
        oncoming = any(abs(turn_between(heading, a['heading'])) > math.radians(140) for a in approaches)
        lanes = link.fwd if approach['direction'] == 'forward' else link.back
        ahead = [(l.fwd if e == 'u' else l.back) for n in group for l, e in self.roads.ends[n]
                 if l.allows('forward' if e == 'u' else 'backward')
                 and abs(turn_between(heading, heading_of(l.away(e)))) < math.radians(35)]
        # A lane with nowhere to go straight ahead is a turn lane, and normally the left one.
        lane = lane or (oncoming and can_turn and bool(ahead) and 1 < lanes > max(ahead))
        if lane and can_turn and link.tags.get('left_signal'):
            return dict(lane=True, signal=link.tags['left_signal'], lane_source='override', signal_source='override')
        if lane and can_turn:
            return dict(lane=True, signal='flashing_yellow_arrow' if oncoming else 'green_arrow',
                        lane_source='osm' if 'left' in turn_tag else 'inferred')
        return dict(lane=lane, signal='circular' if can_turn else 'none', lane_source='inferred')

    def _left_guides(self, approach, group):
        """The path each lane takes through a left turn made from two or more lanes, inside lane first. Else empty.

        Only for lanes the map is sure about: tagged as left-turn lanes, or mapped lanes with nowhere to go but left.
        """
        roads, link, direction = self.roads, approach['link'], approach['direction']
        node = link.v if direction == 'forward' else link.u
        count = lambda l, d: l.fwd if d == 'forward' else l.back
        leaving = lambda n, *skip: [(l, 'forward' if e == 'u' else 'backward', turn_between(approach['heading'], heading_of(l.away(e))))
                                    for l, e in roads.ends[n] if l not in skip and l.allows('forward' if e == 'u' else 'backward')]
        if node not in group:
            return []
        tags = link.tags.get('turn:lanes:' + direction) or (link.tags.get('turn:lanes') if link.oneway else None) or ''
        tagged = sum('left' in part for part in tags.split('|'))
        lanes, last, sure = count(link, direction), link, link.lanes_source == 'osm'
        # On a divided road, carry on over the first roadway to the one turned into.
        for _ in range(2):
            on = [(l, d) for l, d, bend in leaving(node, last) if l.u in group and l.v in group and abs(bend) < math.radians(35)]
            if not on:
                break
            last, d = on[0]
            lanes, sure = min(lanes, count(last, d)), sure and last.lanes_source == 'osm'
            node = last.v if d == 'forward' else last.u
        exits = leaving(node, last)
        left = [e for e in exits if math.radians(40) < e[2] < math.radians(140)]
        if len(left) != 1:
            return []
        into, way, _ = left[0]
        lanes = min(tagged or (lanes if sure and len(exits) == 1 else 0), count(into, way))
        if lanes < 2:
            return []
        guides = []
        for i in range(lanes):
            start, h0 = position(link, direction, approach['s'], link.span(direction)[0] + (i + 0.5) * link.lane_width)
            side = into.span(way)[0] + (i + 0.5) * into.lane_width
            beyond, h1 = position(into, way, 14, side)
            bend = turn_between(h0, h1)
            a, b = np.array([math.sin(h0), math.cos(h0)]), np.array([math.sin(h1), math.cos(h1)])
            # Where the two lanes would cross.
            reach, back = np.linalg.solve(np.column_stack([a, b]), beyond[[0, 2]] - start[[0, 2]])
            radius = min(11 + i * into.lane_width, reach / math.tan(bend / 2), (back + 8) / math.tan(bend / 2))
            corner = start[[0, 2]] + a * reach
            first = corner - a * radius * math.tan(bend / 2)
            middle = first + np.array([math.cos(h0), -math.sin(h0)]) * radius
            arc = [middle - np.array([math.cos(h), -math.sin(h)]) * radius for h in np.linspace(h0, h0 + bend, 15)]
            flat = np.array([start[[0, 2]], *arc, arc[-1] + b * 9])
            s = along(np.insert(flat, 1, 0, axis=1))
            guides.append(np.column_stack([flat[:, 0], np.interp(s, [0, s[-1]], [start[1], beyond[1]]), flat[:, 1]]))
        return guides

    def _signs(self):
        """Stop and yield signs from the map, one control per junction and sign type."""
        roads = self.roads
        groups = defaultdict(list)
        for node, tags in roads.node_tags.items():
            kind = tags.get('highway')
            if kind not in ('stop', 'give_way') or node not in roads.on_node:
                continue
            if roads.degree.get(node, 0) >= 3:
                # Drawn on the junction itself: an all-way stop, or a sign for the smaller streets.
                ends = roads.ends[node]
                top = max(RANK.get(l.base, 1) for l, _ in ends)
                for link, end in ends:
                    direction = 'forward' if end == 'v' else 'backward'
                    minor = RANK.get(link.base, 1) < top
                    if link.allows(direction) and (tags.get('stop') == 'all' or minor):
                        groups[node, kind].append(self._approach(link, direction, node))
                continue
            for link, direction, junction, s in self._node_approaches(node, tags.get('direction')):
                groups[junction, kind].append(self._approach(link, direction, junction, s))
        for (junction, kind), approaches in groups.items():
            legs = sum(l.allows('forward' if e == 'v' else 'backward') for l, e in roads.ends[junction])
            tagged_all = roads.node_tags[junction].get('stop') == 'all'
            self.controls.append(dict(type=kind, nodes=[junction], center=np.array(roads.xz[junction]), source='osm',
                                      approaches=approaches,
                                      all_way=kind == 'stop' and (tagged_all or len(approaches) >= legs >= 3)))
        self._join_all_ways()

    def _join_all_ways(self):
        """
        A divided street gives one all-way stop two junctions a few meters apart. Makes them one control, and
        drops the signs that would stand between them, in the middle of the intersection.
        """
        at = {c['nodes'][0]: c for c in self.controls if c.get('all_way')}
        near = nx.Graph((l.u, l.v) for l in self.roads.links if l.u in at and l.v in at and l.u != l.v and l.length < 15)
        for group in nx.connected_components(near):
            nodes = sorted(group)
            inside = {l.id for l in self.roads.links if l.u in group and l.v in group}
            first, rest = at[nodes[0]], [at[n] for n in nodes[1:]]
            first['approaches'] = [a for n in nodes for a in at[n]['approaches'] if a['link'].id not in inside]
            first['nodes'] = nodes
            first['center'] = np.mean([self.roads.xz[n] for n in nodes], axis=0)
            self.controls = [c for c in self.controls if not any(c is other for other in rest)]

    def _roundabouts(self):
        """Every roundabout entry yields, whether or not the map shows the sign."""
        mapped = {(a['link'].id, a['direction']) for c in self.controls for a in c['approaches']}
        for node, ends in self.roads.ends.items():
            if not any(l.ring for l, _ in ends):
                continue
            approaches = [self._approach(l, 'forward' if e == 'v' else 'backward', node) for l, e in ends
                          if not l.ring and l.allows('forward' if e == 'v' else 'backward')
                          and (l.id, 'forward' if e == 'v' else 'backward') not in mapped]
            if approaches:
                self.controls.append(dict(type='give_way', nodes=[node], center=np.array(self.roads.xz[node]),
                                          source='inferred', approaches=approaches, roundabout=True))

    def _zones(self):
        """The last 100 feet before every junction where a turn is possible."""
        stops = {(a['link'].id, a['direction']): a['s'] for c in self.controls for a in c['approaches']}
        zones = []
        for node, ends in self.roads.ends.items():
            if self.roads.degree[node] < 3:
                continue
            for link, end in ends:
                direction = 'forward' if end == 'v' else 'backward'
                if link.ring or not link.allows(direction):
                    continue
                arriving = heading_of(-link.away(end))
                turns = set()
                for other, other_end in ends:
                    if other is link or not other.allows('forward' if other_end == 'u' else 'backward'):
                        continue
                    bend = turn_between(arriving, heading_of(other.away(other_end)))
                    if abs(bend) > math.radians(30):
                        turns.add('left' if bend > 0 else 'right')
                    # Leaving a road that carries on beside the exit, such as a Parkway off-ramp.
                    elif len(ends) > 2 and other.highway.endswith('_link') and not link.highway.endswith('_link'):
                        turns.add('left' if bend > 0 else 'right')
                if not turns:
                    continue
                s = stops.get((link.id, direction), self._stop_s(link, direction))
                points, pieces, found = self.roads.walk_back(link, direction, s, SIGNAL_DISTANCE)
                if points is not None:
                    zones.append(dict(link=link, direction=direction, junction=node, points=points, pieces=pieces,
                                      length=found, turns=sorted(turns)))
        return zones


# ---------------------------------------------------------------- tile meshes


class Tiles:
    LAYERS = ('Ground', 'Surfaces', 'Water', 'Sidewalks', 'Roads', 'Markings', 'Buildings', 'Windows')

    def __init__(self, tiles):
        self.meshes = {t: {name: Panes() if name == 'Windows' else Mesh() for name in self.LAYERS} for t in tiles}

    def at(self, x, z, layer):
        tile = self.meshes.get((math.floor(x / TILE), math.floor(z / TILE)))
        return tile[layer] if tile else None

    def strip(self, line, left, right, color, lift=0.012, layer='Markings'):
        """Ribbon between two sideways offsets of an (x, y, z) line."""
        a, b = offset(line, left), offset(line, right)
        a[:, 1] += lift
        b[:, 1] += lift
        for i in range(len(line) - 1):
            mesh = self.at(*((a[i] + b[i + 1]) / 2)[[0, 2]], layer)
            if mesh:
                mesh.quad(a[i], b[i], b[i + 1], a[i + 1], color)

    def stripe(self, line, side, color, width=0.12, dash=None):
        if line is None:
            return
        total = along(line)[-1]
        spans = [(0, total)] if not dash else \
            [(s, min(s + dash[0], total)) for s in np.arange(dash[1] / 2, total, sum(dash))]
        for start, end in spans:
            part = cut(line, start, end)
            if part is not None:
                self.strip(part, side - width / 2, side + width / 2, color)


def raised(link):
    return link.line[:, 1].max() > 0.02


def road_polygon(link, extra=0.0, only_flat=True):
    """Footprint of a link, leaving out stretches that get their own raised ribbon."""
    line = link.line
    runs = [line]
    if only_flat and raised(link):
        up = line[:, 1] > 0.02
        runs, run = [], []
        for i in range(len(line) - 1):
            if up[i] or up[i + 1]:
                if len(run) > 1:
                    runs.append(np.array(run))
                run = []
            else:
                run = run or [line[i]]
                run.append(line[i + 1])
        if len(run) > 1:
            runs.append(np.array(run))
    middle, half = (link.lo + link.hi) / 2, (link.hi - link.lo) / 2
    return [LineString(offset(r, middle)[:, [0, 2]]).buffer(half + extra, quad_segs=4) for r in runs]


def curb_ramps(roads, controls):
    """Where sidewalks come down to a crosswalk: a strip on each side, and how high it is at a point."""
    out = []
    for c in controls.crosswalks + controls.unmarked:
        link = c['link']
        if link.highway in FREEWAY or not link.main:
            continue
        line = straight(link, 'forward', c['s'], -1.2, 1.2)
        if line is None or line[:, 1].max() > 0.02:
            continue
        for edge, out_by in ((link.lo, -1), (link.hi, 1)):
            near, far = offset(line, edge - out_by * 0.6), offset(line, edge + out_by * (WALK_WIDTH + 0.5))
            strip = Polygon(np.vstack([near, far[::-1]])[:, [0, 2]])
            foot, side = offset(line, edge)[0, [0, 2]], (far - near)[0, [0, 2]]
            side = side / np.hypot(*side)
            rise = lambda at, foot=foot, side=side: 0.01 + (CURB - 0.01) * np.clip(((at - foot) @ side) / CURB_RAMP, 0, 1)
            if strip.is_valid:
                out.append((strip, rise))
    return out


def street_direction(roads):
    """The way the nearest street runs, 0-1 for half a turn, so the game can score joints across the sidewalk."""
    pieces, angles = [], []
    for l in roads.links:
        if l.main and l.highway not in FREEWAY:
            flat = l.line[:, [0, 2]]
            pieces.append(np.stack([flat[:-1], flat[1:]], 1))
            d = np.diff(flat, axis=0)
            angles.append(np.arctan2(d[:, 1], d[:, 0]) / np.pi % 1)
    tree, angles = shapely.STRtree(shapely.linestrings(np.concatenate(pieces))), np.concatenate(angles)

    def alpha(at):
        point, piece = tree.query_nearest(shapely.points(at), max_distance=40, all_matches=False)
        out = np.zeros(len(at))
        out[point] = angles[piece]
        return out
    return alpha


def bake_roads(tiles, roads, controls):
    direction = street_direction(roads)
    drives = [p for l in roads.links if l.tags.get('service') == 'driveway' for p in road_polygon(l)]
    streets = [p for l in roads.links if l.tags.get('service') != 'driveway' for p in road_polygon(l)]
    drive_tree, street_tree = shapely.STRtree(drives), shapely.STRtree(streets)
    main = [p for l in roads.links if l.main for p in road_polygon(l)]
    service = [p for l in roads.links if not l.main for p in road_polygon(l)]
    walks = [p for l in roads.links if l.main and l.highway not in FREEWAY for p in road_polygon(l, WALK_WIDTH)]
    everything = main + service
    tree, walk_tree, main_tree = shapely.STRtree(everything), shapely.STRtree(walks), shapely.STRtree(main)
    ramps = curb_ramps(roads, controls)
    ramp_tree = shapely.STRtree([strip for strip, _ in ramps])
    # Raised decks are drawn separately, but they cross the river too.
    decks = [p for l in roads.links if raised(l) for p in road_polygon(l, 1.0, only_flat=False)]
    deck_tree = shapely.STRtree(decks)
    asphalt, paved = {}, {}
    for (tx, tz), meshes in tiles.meshes.items():
        area = box(tx * TILE, tz * TILE, (tx + 1) * TILE, (tz + 1) * TILE)
        wide = area.buffer(15)
        road = unary_union([everything[i] for i in tree.query(wide)])
        # Growing then shrinking rounds the inside corners like real curb returns.
        road = road.buffer(3, quad_segs=3).buffer(-3, quad_segs=3).simplify(0.04)
        walk = unary_union([walks[i] for i in walk_tree.query(wide)])
        walk = walk.buffer(3, quad_segs=3).buffer(-3, quad_segs=3).simplify(0.04).difference(road)
        asphalt[tx, tz] = road.intersection(area)
        # Driveways are concrete, from the edge of the street in, with the flare where they meet it.
        drive = unary_union([drives[i] for i in drive_tree.query(area)]).buffer(3.2, quad_segs=3)
        drive = drive.difference(unary_union([streets[i] for i in street_tree.query(area)]).buffer(0.1, quad_segs=2)).intersection(asphalt[tx, tz])
        drive = unary_union([g for g in polygons(drive) if g.area > 4])
        street = asphalt[tx, tz].difference(drive)
        main_road = unary_union([main[i] for i in main_tree.query(wide)]).buffer(3, quad_segs=3).buffer(-3, quad_segs=3)
        alley = unary_union([g for g in polygons(street.difference(main_road)) if g.area > 4])
        add_flat(meshes['Roads'], street.difference(alley), 0.0, ASPHALT)
        add_flat(meshes['Roads'], alley, 0.0, LOT)
        add_flat(meshes['Roads'], drive, 0.0, DRIVE)
        whole = walk.union(road).buffer(0.01)
        inner = walk.difference(whole.buffer(-INNER_WIDTH - 0.01, quad_segs=1).simplify(0.05)).intersection(area)
        rim = shapely.boundary(whole)
        shapely.prepare(rim)
        # The border rises toward its outer edge, so it needs no faces of its own beyond the sidewalk's.
        lifted = lambda at: CURB + INNER_RISE * (shapely.distance(rim, shapely.points(at)) < 0.04)
        inner = unary_union([g for g in polygons(inner) if g.area > 0.1])
        walk = walk.intersection(area)
        paved[tx, tz] = unary_union([asphalt[tx, tz], walk, *(decks[i] for i in deck_tree.query(area))])
        for i in sorted(ramp_tree.query(area, predicate='intersects')):
            strip, rise = ramps[i]
            add_area(meshes['Sidewalks'], walk.intersection(strip), rise, SIDEWALK, direction)
            walk = walk.difference(strip)
        inner = inner.intersection(walk).difference(road.buffer(CURB_LIP + 0.3, quad_segs=2))
        lip = walk.intersection(road.buffer(CURB_LIP, quad_segs=2))
        add_flat(meshes['Sidewalks'], walk.difference(lip).difference(inner), CURB, SIDEWALK, direction)
        add_flat(meshes['Sidewalks'], lip, CURB, CURB_TOP, direction)
        add_sides(meshes['Sidewalks'], walk, lifted, -0.4, CURB_FACE, area)
        add_area(meshes['Sidewalks'], inner, lifted, INNER_LIP, direction)
    for link in roads.links:
        if raised(link):
            bake_ribbon(tiles, link)
    bake_raised_junctions(tiles, roads)
    return asphalt, paved


def bake_ribbon(tiles, link):
    """Sloped or elevated road: a deck plus side walls. Bridge decks stay open underneath."""
    up = link.line[:, 1] > 0.02
    bridge = link.tags.get('bridge') == 'yes' and link.line[:, 1].max() > BRIDGE_HEIGHT * 0.9
    left, right = offset(link.line, link.lo), offset(link.line, link.hi)
    for i in range(len(link.line) - 1):
        if not (up[i] or up[i + 1]):
            continue
        a, b, c, d = left[i], right[i], right[i + 1], left[i + 1]
        mesh = tiles.at(*((a + c) / 2)[[0, 2]], 'Roads')
        if not mesh:
            continue
        mesh.quad(a, b, c, d, ASPHALT)
        drop = 1.0 if bridge else link.line[i:i + 2, 1].max() + 0.2 if not link.hill else 1.5
        low = np.array([0, drop, 0])
        for p, q in ((a, d), (c, b)):
            mesh.quad(p, q, q - low, p - low, WALL)
            if not link.hill and link.main and p[1] > 0.8:
                bake_rail(mesh, p, q)
        if bridge:
            mesh.quad(d - low, c - low, b - low, a - low, WALL)


def bake_rail(mesh, p, q):
    top = np.array([0, 0.8, 0])
    mesh.quad(p, p + top, q + top, q, CONCRETE)
    mesh.quad(q, q + top, p + top, p, CONCRETE)


def bake_raised_junctions(tiles, roads):
    """Fills the wedge between ribbons that meet at an angle, tilted with the widest road."""
    spots = defaultdict(list)
    for link in roads.links:
        if raised(link):
            spots[link.u].append((link, 'u'))
            spots[link.v].append((link, 'v'))
    for node, ends in spots.items():
        if len(ends) < 2:
            continue
        link, end = max(ends, key=lambda e: e[0].reach)
        line = link.line if end == 'u' else link.line[::-1]
        if line[0, 1] < 0.02:
            continue
        d = link.away(end)
        slope = (line[1, 1] - line[0, 1]) / max(along(line[:2])[-1], 0.1)
        radius = min(l.reach for l, _ in ends) * 0.95
        ring = np.linspace(0, 2 * np.pi, 13)[:-1]
        rim = np.column_stack([np.cos(ring), np.zeros(12), np.sin(ring)]) * radius
        rim[:, 1] = (rim[:, 0] * d[0] + rim[:, 2] * d[1]) * slope
        verts = np.vstack([[0, 0, 0], rim]) + line[0] - [0, 0.004, 0]
        mesh = tiles.at(line[0, 0], line[0, 2], 'Roads')
        if mesh:
            mesh.add(verts, [[0, (i + 1) % 12 + 1, i + 1] for i in range(12)], ASPHALT)


def bake_markings(tiles, roads, controls):
    # The last 30 m (about 100 feet) before a signal is a left-turn bay, even where the map splits the street.
    bays = {}
    for control in controls.controls:
        for a in control['approaches']:
            if control['type'] == 'traffic_signals' and a['left_turn']['lane'] and a['link'].center:
                _, pieces, _ = roads.walk_back(a['link'], a['direction'], a['s'], 30)
                for link, direction, s0, s1 in pieces:
                    if link.center and link.name == a['link'].name:
                        bays[link.id, direction] = s0, s1
    stops = {(a['link'].id, a['direction']): a['s'] for c in controls.controls for a in c['approaches']}
    for link in roads.links:
        if not link.main:
            continue
        start = max(link.trim['u'], link.length - stops.get((link.id, 'backward'), link.length))
        end = min(link.length - link.trim['v'], stops.get((link.id, 'forward'), link.length))
        line = cut(link.line, start, end)
        if line is None:
            continue
        w, split = link.lane_width, link.split
        broken = (3.0, 9.0)
        if not link.oneway and link.base in STRIPED:
            if link.center:
                for side, direction in ((1, 'forward'), (-1, 'backward')):
                    edge = split + side * link.center / 2
                    lane_line, bay = line, bays.get((link.id, direction))
                    if bay:
                        s0, s1 = bay
                        if direction == 'backward':
                            s0, s1 = max(start, link.length - s1), min(end, link.length - s0)
                            lane_line = cut(link.line, s1, end)
                        else:
                            s0, s1 = max(start, s0), min(end, s1)
                            lane_line = cut(link.line, start, s0)
                        tiles.stripe(cut(link.line, s0, s1), edge, WHITE, 0.15)
                    tiles.stripe(lane_line, edge + side * 0.1, YELLOW)
                    tiles.stripe(lane_line, edge - side * 0.12, YELLOW, dash=broken)
            else:
                tiles.stripe(line, split - 0.12, YELLOW)
                tiles.stripe(line, split + 0.12, YELLOW)
        half = link.center / 2
        for i in range(1, link.fwd):
            tiles.stripe(line, split + half + i * w, WHITE, dash=broken)
        for i in range(1, link.back):
            tiles.stripe(line, split - half - i * w, WHITE, dash=broken)
        if link.bike_right:
            tiles.stripe(line, split + half + link.fwd * w, WHITE, 0.18)
        if link.bike_left:
            tiles.stripe(line, split - half - link.back * w, WHITE, 0.18)
        if link.highway in FREEWAY:
            tiles.stripe(line, split + half + link.fwd * w, WHITE, 0.15)
            if link.oneway:
                tiles.stripe(line, split, YELLOW, 0.15)
    for control in controls.controls:
        for a in control['approaches']:
            bake_approach(tiles, control, a)
    for control in controls.controls:
        for a in control['approaches']:
            guides = [cut_every(g, 1.0) for g in a.get('guides', [])]
            for one, two in zip(guides, guides[1:]):
                # Dashes between the turning lanes, matched up by how far through the turn they are.
                at = np.linspace(0, 1, 40)
                even = [np.column_stack([np.interp(at * along(g)[-1], along(g), g[:, k]) for k in range(3)]) for g in (one, two)]
                tiles.stripe((even[0] + even[1]) / 2 + [0, 0.02, 0], 0, WHITE, 0.14, dash=(0.7, 1.1))
    for walk in controls.crosswalks:
        bake_crosswalk(tiles, walk)


def bake_approach(tiles, control, a):
    """Stop bar or yield teeth, plus the green zone where turning cars cross a bike lane."""
    link, line, s = a['link'], a['link'].travel(a['direction']), a['s']
    bar = straight(link, a['direction'], s, -0.6, 0)
    if control['type'] != 'give_way':
        tiles.strip(bar, a['left'] + 0.2, a['right'] - 0.1, WHITE)
    else:
        for side in np.arange(a['left'] + 0.4, a['right'] - 0.2, 0.75):
            tiles.strip(bar, side - 0.2, side + 0.2, WHITE)
    bike = link.bike_right if a['direction'] == 'forward' else link.bike_left
    if bike and control['type'] in ('traffic_signals', 'give_way'):
        zone = cut(line, s - 15, s)
        if zone is not None:
            tiles.strip(zone, a['right'] + 0.12, a['right'] + bike, GREEN, lift=0.008)


def bake_crosswalk(tiles, walk):
    link, s = walk['link'], walk['s']
    if walk['style'] == 'none':
        return
    if walk['style'] == 'lines':
        for d in (-1.5, 1.2):
            tiles.strip(straight(link, 'forward', s, d, d + 0.3), link.lo, link.hi, WHITE)
        return
    line = straight(link, 'forward', s, -1.5, 1.5)
    for side in np.arange(link.lo + 0.5, link.hi - 0.3, 1.2):
        tiles.strip(line, side - 0.3, side + 0.3, WHITE)


# ---------------------------------------------------------------- land and buildings


def tag(row, key):
    value = row.get(key)
    return value if isinstance(value, str) else None


def load_features(bbox):
    wanted = dict(building=True, landuse=True, amenity=['parking'], natural=['water'], waterway=['riverbank'],
                  leisure=['park', 'pitch', 'golf_course'])
    frame = ox.features_from_bbox(bbox, tags=wanted)
    frame = frame[frame.geometry.geom_type.isin(['Polygon', 'MultiPolygon'])]
    project = lambda c: np.column_stack(to_xz(c[:, 1], c[:, 0]))
    shapes = shapely.make_valid(shapely.transform(frame.geometry.values, project))
    ids = [i[-1] for i in frame.index]
    return [({**row, 'map_id': int(i)}, shape) for row, i, shape in zip(frame.drop(columns='geometry').to_dict('records'), ids, shapes)]


def land_use(features):
    """(kind, shape), largest first, so small areas win over the large ones around them."""
    land = [(k, g) for row, g in features if not tag(row, 'building')
            for k in (tag(row, 'leisure') or tag(row, 'landuse'),) if k in LAND]
    return sorted(land, key=lambda item: -item[1].area)


def downtown_box():
    south, north, west, east = DOWNTOWN
    x, z = to_xz(np.array([south, north]), np.array([west, east]))
    return box(min(x), min(z), max(x), max(z))


def paved_lots(land, shapes, roads):
    """Plazas and commercial lots: business land close to its buildings. The rest of it is vacant."""
    lots = downtown_box()
    for kind, shape in land:
        lots = lots.union(shape) if LAND[kind] == LOT else lots.difference(shape)
    near = unary_union([s.buffer(LOT_REACH + 6, quad_segs=2) for s, _ in shapes]).buffer(-6, quad_segs=2)
    verge = unary_union([p for l in roads.links if l.highway in FREEWAY for p in road_polygon(l, 10, only_flat=False)])
    return lots.intersection(near).difference(verge).simplify(0.2)


def bake_ground(tiles, terrain, features, asphalt, paved, land, lots, planters):
    gx, gz = np.meshgrid(terrain.x, terrain.z)
    rng = np.random.default_rng(7)
    colors = np.tile(linear(SAGE), (gx.size, 1))
    points = shapely.points(gx.ravel(), gz.ravel())
    for kind, shape in land:
        shapely.prepare(shape)
        # Paved lots are drawn on top, with a clean edge.
        colors[shapely.contains_properly(shape, points)] = linear(LAND[kind] if LAND[kind] != LOT else SAGE)
    colors[shapely.contains_properly(downtown_box(), points)] = linear(MEADOW)  # seen in the planters
    colors[terrain.h.ravel() > 4] = linear(SAGE)
    colors *= rng.uniform(0.88, 1.08, (gx.size, 1))
    colors = np.clip(colors, 0, 1).reshape(*gx.shape, 3)

    def color_at(points):
        i, j = (points[:, 0] - terrain.x[0]) / GRID, (points[:, 1] - terrain.z[0]) / GRID
        i0, j0 = np.clip(i.astype(int), 0, len(terrain.x) - 2), np.clip(j.astype(int), 0, len(terrain.z) - 2)
        fi, fj = (i - i0)[:, None], (j - j0)[:, None]
        return ((colors[j0, i0] * (1 - fi) + colors[j0, i0 + 1] * fi) * (1 - fj)
                + (colors[j0 + 1, i0] * (1 - fi) + colors[j0 + 1, i0 + 1] * fi) * fj)

    shores = {}
    water = [g for row, g in features if tag(row, 'natural') == 'water' or tag(row, 'waterway') == 'riverbank']
    parking = [g for row, g in features if tag(row, 'amenity') == 'parking' and not tag(row, 'building')
               and tag(row, 'parking') not in ('underground', 'multi-storey')]
    n = int(TILE / GRID)
    index = np.arange((n + 1) ** 2).reshape(n + 1, n + 1)
    a, b, c, d = index[:-1, :-1], index[1:, :-1], index[1:, 1:], index[:-1, 1:]
    faces = np.concatenate([np.stack([a, b, c], -1).reshape(-1, 3), np.stack([a, c, d], -1).reshape(-1, 3)])
    for (tx, tz), meshes in tiles.meshes.items():
        i, j = round((tx * TILE - terrain.x[0]) / GRID), round((tz * TILE - terrain.z[0]) / GRID)
        part = np.s_[j:j + n + 1, i:i + n + 1]
        y = terrain.h[part]
        verts = np.stack([gx[part], y - 0.06, gz[part]], -1).reshape(-1, 3)
        area = box(tx * TILE, tz * TILE, (tx + 1) * TILE, (tz + 1) * TILE)
        cells = [box(gx[part][r, k] - GRID, gz[part][r, k] - GRID, gx[part][r, k] + GRID, gz[part][r, k] + GRID)
                 for r, k in np.argwhere(y > 0.01)]
        level = area.difference(unary_union(cells)) if cells else area
        # The river runs in a bed cut into the ground, on under the roads that bridge it.
        wet = unary_union([g for g in water if g.intersects(area)]).intersection(level).simplify(0.15)
        wet = unary_union([g for g in polygons(wet) if g.area > 20])
        keep = faces
        if not wet.is_empty:
            shapely.prepare(wet)
            squares = [box(gx[part][r, k], gz[part][r, k], gx[part][r, k] + GRID, gz[part][r, k] + GRID)
                       for r in range(n) for k in range(n)]
            cut_up = shapely.intersects(wet, squares)
            keep = faces[~np.concatenate([cut_up, cut_up])]
            dry = unary_union([s for s, hit in zip(squares, cut_up) if hit]).difference(wet)
            add_area(meshes['Ground'], dry, GROUND, color_at)
            add_flat(meshes['Water'], wet, WATER_LEVEL, '#4f7f94')
            add_sides(meshes['Ground'], wet, GROUND, WATER_LEVEL - 0.1, BANK, area, inward=True)
            add_sides(meshes['Roads'], asphalt[tx, tz], 0.0, -0.4, WALL, area, where=wet)
        meshes['Ground'].add(verts, keep, colors[part].reshape(-1, 3))
        # The banks stop the car, except where a road crosses.
        shores[tx, tz] = [footprint(shapely.orient_polygons(g)) for g in polygons(wet.difference(paved[tx, tz].buffer(0.6)).simplify(0.4))
                          if g.area > 20]
        cars = unary_union([g for g in parking if g.intersects(area)]).intersection(level).difference(unary_union([asphalt[tx, tz], wet]))
        add_flat(meshes['Surfaces'], cars, -0.035, LOT)
        lot = lots.intersection(area).intersection(level).difference(unary_union([paved[tx, tz], wet, cars, planters]))
        add_flat(meshes['Surfaces'], unary_union([g for g in polygons(lot) if g.area > 3]), -0.035, LOT)
    return shores


def classify(row, shape, land, tree):
    """(style, height, random source) for a building. Most have no type in the map, so size and place decide."""
    kind, center = tag(row, 'building'), shape.representative_point()
    south, north, west, east = DOWNTOWN
    lat, lon = to_latlon(center.x, center.y)
    downtown = south < lat < north and west < lon < east
    zone = next((land[i][0] for i in tree.query(center, predicate='within')), None)
    shop = tag(row, 'shop') or tag(row, 'amenity') or tag(row, 'office') or tag(row, 'tourism')
    style = {'house': 'house', 'detached': 'house', 'residential': 'house', 'semidetached_house': 'house',
             'apartments': 'apartments', 'hotel': 'apartments', 'retail': 'shop', 'commercial': 'shop',
             'office': 'shop', 'industrial': 'warehouse', 'warehouse': 'warehouse', 'garage': 'shed',
             'garages': 'shed', 'shed': 'shed', 'carport': 'shed', 'roof': 'roof', 'school': 'civic',
             'church': 'civic', 'government': 'civic', 'hospital': 'civic', 'public': 'civic',
             'civic': 'civic', 'terrace': 'apartments'}.get(kind)
    if style is None:
        if shop:
            style = 'shop'
        elif shape.area < 50:
            style = 'shed'
        elif downtown and shape.area > 90:
            style = 'shop'
        elif zone == 'industrial':
            style = 'warehouse'
        elif zone in ('retail', 'commercial') and shape.area > 150:
            style = 'shop'
        elif shape.area < 420:
            style = 'house'
        else:
            style = 'apartments' if zone == 'residential' or shape.area < 900 else 'shop'
    rng = random.Random(round(center.x * 7 + center.y * 13))
    if style == 'shop' and downtown:
        return 'downtown', stories(row, shape), random.Random(row['map_id'])
    height = {'house': rng.choice([3.0, 3.2, 5.6]), 'shed': 2.6, 'apartments': rng.choice([6.4, 9.2]),
              'shop': rng.choice([4.8, 5.6, 6.4]),
              'warehouse': rng.choice([6.0, 7.5]), 'civic': 7.0, 'roof': 5.0}[style]
    try:
        if tag(row, 'height'):
            height = float(tag(row, 'height').split()[0].rstrip('m'))
        elif tag(row, 'building:levels'):
            height = max(1.0, float(tag(row, 'building:levels'))) * 3.2
    except ValueError:
        pass
    return style, max(2.4, height), rng


def stories(row, shape):
    """Floors of a downtown building: as mapped, or else 1 to 3, always the same for the same map id."""
    try:
        if tag(row, 'building:levels'):
            return max(1, round(float(tag(row, 'building:levels'))))
        if tag(row, 'height'):
            return max(1, round((float(tag(row, 'height').split()[0].rstrip('m')) - PARAPET) / 3.6))
    except ValueError:
        pass
    floors = random.Random(row['map_id'] * 31 + 5).choices([1, 2, 3], [0.36, 0.42, 0.22])[0]
    return min(floors, 2) if shape.area < 110 else floors


def bake_buildings(tiles, terrain, features, roads):
    land = [(tag(r, 'landuse'), g) for r, g in features if tag(r, 'landuse') and not tag(r, 'building')]
    tree = shapely.STRtree([g for _, g in land])
    lanes = [p for l in roads.links if l.main for p in road_polygon(l, 0.5, only_flat=False)]
    lane_tree = shapely.STRtree(lanes)
    streets = [p for l in roads.links if l.main and l.highway not in FREEWAY for p in road_polygon(l)]
    street_tree = shapely.STRtree(streets)
    count, footprints, shapes, downtown, covers = 0, [], [], [], []
    for row, shape in features:
        if tag(row, 'building') in (None, 'no'):
            continue
        for part in polygons(shape):
            part = part.simplify(0.35)
            # The map's widths are estimates, so keep buildings off the street.
            blocked = [lanes[i] for i in lane_tree.query(part, predicate='intersects')]
            if blocked and tag(row, 'building') != 'roof':
                part = max(polygons(part.difference(unary_union(blocked))), key=lambda p: p.area, default=None)
            if part is None or part.area < 12:
                continue
            mesh = tiles.at(part.centroid.x, part.centroid.y, 'Buildings')
            if mesh:
                panes = tiles.at(part.centroid.x, part.centroid.y, 'Windows')
                style, height, rng = classify(row, part, land, tree)
                if style == 'downtown':
                    downtown.append((mesh, panes, shapely.orient_polygons(part), height, rng))
                else:
                    add_building(mesh, panes, shapely.orient_polygons(part), style, height, rng, terrain)
                count += 1
                shapes.append((part, style))
                # Open canopies can be driven under, so they are not solid.
                if tag(row, 'building') != 'roof':
                    footprints.append(footprint(part))
    # Downtown waits until every neighbor is known, to tell street fronts from shared walls.
    solid = shapely.STRtree([s for s, _ in shapes])
    near = shapely.STRtree([d[2] for d in downtown])
    looks = {}
    for n, (mesh, panes, shape, floors, rng) in enumerate(downtown):
        beside = [looks[i] for i in near.query(shape.buffer(3)) if i in looks]
        looks[n] = pick_finish(rng, beside)
        covers += Facade(mesh, panes, shape, floors, looks[n], rng, terrain, solid, streets, street_tree).build()
    codes = [skin for skin, _ in looks.values()]
    floors = [d[3] for d in downtown]
    print(f'  Downtown: {len(downtown)} shops, brick {codes.count(BRICKS)}, stucco {codes.count(TROWEL)}, basalt {codes.count(BASALT)}, '
          f'cedar {codes.count(CEDAR)}; floors {[floors.count(k) for k in sorted(set(floors))]}; {len(covers)} awnings')
    return count, footprints, shapes, covers


def pick_finish(rng, beside):
    """A wall code and color no building next door has, and if possible a different material too."""
    options = [(share / len(colors), code, c) for share, code, colors in FINISHES for c in colors]
    for taken in (lambda o: any(o[1] == code for code, _ in beside), lambda o: (o[1], o[2]) in beside, lambda o: False):
        left = [o for o in options if not taken(o)]
        if left:
            _, code, color = rng.choices(left, [o[0] for o in left])[0]
            return code, color


class Facade:
    """One downtown building: street fronts with shops, plain backs, and a parapet around a sunken roof."""

    def __init__(self, mesh, panes, shape, floors, finish, rng, terrain, solid, streets, street_tree):
        self.mesh, self.panes, self.shape, self.floors, self.rng = mesh, panes, shape, floors, rng
        self.solid, self.streets, self.street_tree = solid, streets, street_tree
        (self.skin, self.color), self.trim = finish, rng.choice([t for t in TRIMS if t != finish[1]])
        self.rings = [np.array(r.coords)[:-1] for r in [shape.exterior, *shape.interiors]]
        ground = terrain.at(self.rings[0][:, 0], self.rings[0][:, 1])
        self.floor, self.base = float(ground.min()) - 0.3, float(np.median(ground))
        self.roof = self.base + STREET_FLOOR + UPPER_FLOOR * (floors - 1)
        self.top = self.roof + PARAPET
        self.crown = rng.choice(['stepped', 'corbel', 'bracket', 'cap', 'piers'])
        self.upper = rng.choice(['pairs', 'wide', 'tall', 'even'])
        self.covers = []

    def build(self):
        for k, ring in enumerate(self.rings):
            for p, q in zip(ring, np.roll(ring, -1, axis=0)):
                length = math.dist(p, q)
                if length < 0.05:
                    continue
                self.p, self.d, self.length = p, (q - p) / length, length
                self.n = np.array([self.d[1], -self.d[0]])
                shared, room = self.outlook() if k == 0 else (False, None)
                if room is not None and length > 4:
                    self.street_front(room)
                else:
                    self.wall(0, length, self.floor, self.top)
                    if not shared and length > 5:
                        self.windows(self.base + 1.2, self.base + 2.5, 4.6, 1.2)
                        self.upper_windows(plain=True)
                self.crown_wall(room is not None and length > 4)
        add_flat(self.mesh, self.shape, self.roof, self.rng.choice(ROOFS))
        return self.covers

    # -- where things are: u along the wall, y up, out from it

    def at(self, u, y, out=0.0):
        x, z = self.p + self.d * u + self.n * out
        return np.array([x, y, z])

    def outlook(self):
        """(is another building right behind this wall, meters of clear ground to the street or None)."""
        middle = self.p + self.d * self.length / 2
        shared = len(self.solid.query(shapely.Point(middle + self.n * 0.7), predicate='intersects')) > 0
        if shared:
            return True, None
        look = LineString([middle + self.n * 0.4, middle + self.n * 16])
        hits = [look.intersection(self.streets[i]).distance(shapely.Point(middle)) for i in self.street_tree.query(look, predicate='intersects')]
        if not hits:
            return False, None
        clear = LineString([middle + self.n * 0.4, middle + self.n * min(hits)])
        return False, None if len(self.solid.query(clear, predicate='intersects')) else min(hits)

    # -- pieces

    def face(self, points, toward, color, skin=PLAIN):
        a, b, c, d = points
        if np.cross(b - a, c - a) @ toward < 0:
            a, b, c, d = d, c, b, a
        self.mesh.quad(a, b, c, d, color, skin)

    def wall(self, u0, u1, low, high, out=0.0, color=None, skin=None):
        if u1 - u0 > 0.02 and high - low > 0.02:
            self.mesh.quad(self.at(u0, low, out), self.at(u0, high, out), self.at(u1, high, out), self.at(u1, low, out),
                           color or self.color, self.skin if skin is None else skin)

    def block(self, u0, u1, low, high, out, color, back=0.0, skin=PLAIN, under=True):
        """A box standing out from the wall. Its back is left open."""
        up, across, away = np.array([0, 1.0, 0]), np.array([self.d[0], 0, self.d[1]]), np.array([self.n[0], 0, self.n[1]])
        c = lambda u, y, o: self.at(u, y, o)
        self.face([c(u0, low, out), c(u0, high, out), c(u1, high, out), c(u1, low, out)], away, color, skin)
        self.face([c(u0, high, back), c(u0, high, out), c(u1, high, out), c(u1, high, back)], up, color, PLAIN)
        if under:
            self.face([c(u0, low, back), c(u0, low, out), c(u1, low, out), c(u1, low, back)], -up, color, PLAIN)
        self.face([c(u0, low, back), c(u0, high, back), c(u0, high, out), c(u0, low, out)], -across, color, skin)
        self.face([c(u1, low, back), c(u1, high, back), c(u1, high, out), c(u1, low, out)], across, color, skin)

    def pane(self, u0, u1, low, high, out=0.05):
        if u1 - u0 > 0.25:
            self.panes.add(self.at(u0, low, out)[None], self.at(u1, high, out)[None])

    def windows(self, low, high, spacing, width):
        count = int(self.length // spacing)
        for u in (np.arange(count) + 0.5) / max(count, 1) * self.length:
            self.pane(u - width / 2, u + width / 2, low, high)

    def upper_windows(self, plain=False):
        for k in range(1, self.floors):
            low = self.base + STREET_FLOOR + UPPER_FLOOR * (k - 1) + 0.9
            if plain:
                self.windows(low, low + 1.4, 5.2, 1.1)
                continue
            if self.upper == 'wide':
                self.windows(low, low + 1.5, 3.4, 2.3)
            elif self.upper == 'tall':
                self.windows(low - 0.35, low + 1.8, 2.3, 1.0)
            elif self.upper == 'even':
                self.windows(low, low + 1.7, 2.6, 1.25)
            else:
                count = int(self.length // 3.9)
                for u in (np.arange(count) + 0.5) / max(count, 1) * self.length:
                    self.pane(u - 1.2, u - 0.12, low, low + 1.7)
                    self.pane(u + 0.12, u + 1.2, low, low + 1.7)
            sill = low - (0.5 if self.upper == 'tall' else 0.15)
            self.block(0.15, self.length - 0.15, sill, sill + 0.12, 0.1, self.trim)

    # -- the street side

    def street_front(self, room):
        shops = max(1, round(self.length / self.rng.uniform(6.5, 9.0)))
        width = self.length / shops
        lintel = self.base + 3.0
        self.wall(0, self.length, lintel, self.top)
        styles, last = ['plate', 'transom', 'divided', 'tall'], None
        for i in range(shops):
            last = self.rng.choice([s for s in styles if s != last])
            self.shop(i * width, (i + 1) * width, lintel, last, room)
        self.block(0.05, self.length - 0.05, self.base + 3.85, self.base + 4.05, 0.12, self.trim)
        self.upper_windows()

    def shop(self, u0, u1, lintel, style, room):
        rng, base = self.rng, self.base
        pier, door = 0.35, 1.7
        span = u1 - u0 - 2 * pier
        if span < 3:
            door, at = 0, u0 + pier
            self.wall(u0, u1, self.floor, lintel)
        else:
            at = u0 + pier + (span - door) * rng.choice([0.0, 0.5, 1.0, 0.5])
            deep = rng.uniform(0.8, 1.3)
            # The wall is left open here, so the entry really is set back.
            self.wall(u0, at, self.floor, lintel)
            self.wall(at + door, u1, self.floor, lintel)
            self.entry(at, at + door, lintel, deep)
        accent = rng.choice([self.trim, *[f[0] for f in FABRICS]])
        low, high = {'plate': (0.5, 2.75), 'transom': (0.7, 2.2), 'divided': (0.65, 2.7), 'tall': (0.2, 2.85)}[style]
        for a, b in ((u0 + pier, at - 0.12), (at + door + 0.12, u1 - pier)):
            if b - a < 0.6:
                continue
            if style != 'tall':
                self.block(a, b, base + 0.05, base + low - 0.06, 0.07, accent, under=False)  # bulkhead under the glass
            count = max(1, round((b - a) / {'plate': 3.6, 'transom': 2.4, 'divided': 0.95, 'tall': 1.3}[style]))
            gap = {'plate': 0.1, 'transom': 0.08, 'divided': 0.04, 'tall': 0.3}[style]
            each = (b - a) / count
            for k in range(count):
                self.pane(a + k * each + gap / 2, a + (k + 1) * each - gap / 2, base + low, base + high)
            if style == 'transom':
                small = max(2, round((b - a) / 0.8))
                for k in range(small):
                    self.pane(a + (b - a) * k / small + 0.03, a + (b - a) * (k + 1) / small - 0.03, base + 2.32, base + 2.85)
        if rng.random() < 0.7:  # sign band
            self.block(u0 + pier, u1 - pier, base + 3.3, base + 3.75, 0.08, accent)
        self.awning(u0 + 0.25, u1 - 0.25, rng.choices(['fabric', 'metal', None], [0.55, 0.27, 0.18])[0], min(1.35, room - 0.5))

    def entry(self, u0, u1, lintel, deep):
        across, up = np.array([self.d[0], 0, self.d[1]]), np.array([0, 1.0, 0])
        for u, toward in ((u0, across), (u1, -across)):
            self.face([self.at(u, self.floor), self.at(u, lintel), self.at(u, lintel, -deep), self.at(u, self.floor, -deep)], toward, self.trim)
        self.face([self.at(u0, lintel), self.at(u1, lintel), self.at(u1, lintel, -deep), self.at(u0, lintel, -deep)], -up, self.trim)
        self.face([self.at(u0, self.base + 0.02), self.at(u1, self.base + 0.02), self.at(u1, self.base + 0.02, -deep), self.at(u0, self.base + 0.02, -deep)], up, CONCRETE)
        self.wall(u0, u1, self.floor, lintel, -deep, self.trim, PLAIN)
        middle = (u0 + u1) / 2
        self.pane(middle - 0.55, middle + 0.55, self.base + 0.1, self.base + 2.3, -deep + 0.05)
        self.pane(middle - 0.55, middle + 0.55, self.base + 2.38, self.base + 2.8, -deep + 0.05)

    def awning(self, u0, u1, kind, reach):
        if not kind or reach < 0.6 or u1 - u0 < 1.5:
            return
        low = self.base + AWNING_LOW
        if kind == 'metal':
            self.block(u0, u1, low + 0.4, low + 0.55, reach, STEEL)
        else:
            main, stripe = self.rng.choice(FABRICS)
            high, count = low + 0.75, max(1, round((u1 - u0) / 0.8)) if main != stripe else 1
            out = np.array([self.n[0], 0.6, self.n[1]])
            for k in range(count):
                a, b = u0 + (u1 - u0) * k / count, u0 + (u1 - u0) * (k + 1) / count
                color = stripe if k % 2 else main
                for points in self.canopy(a, b, high, low, reach):
                    self.face(points, out, color)
            for points in self.canopy(u0, u1, high, low, reach):
                self.face(points, -out, main)  # seen from below too
            across = np.array([self.d[0], 0, self.d[1]])
            for u in (u0, u1):
                points = [self.at(u, high), self.at(u, low + 0.22, reach), self.at(u, low, reach), self.at(u, low + 0.22)]
                self.face(points, across, main)
                self.face(points, -across, main)
        self.covers.append(Polygon([self.at(u, 0, o)[[0, 2]] for u, o in ((u0, 0), (u1, 0), (u1, reach), (u0, reach))]))

    def canopy(self, a, b, high, low, reach):
        """The slope of an awning and the edge that hangs from it."""
        fold = low + 0.22
        return ([self.at(a, high), self.at(b, high), self.at(b, fold, reach), self.at(a, fold, reach)],
                [self.at(a, fold, reach), self.at(b, fold, reach), self.at(b, low, reach), self.at(a, low, reach)])

    # -- the roofline

    def crown_wall(self, street):
        top, length, trim = self.top, self.length, self.trim
        inside = -np.array([self.n[0], 0, self.n[1]])
        self.face([self.at(0, self.roof), self.at(0, top), self.at(length, top), self.at(length, self.roof)], inside, self.color)
        self.block(0, length, top - 0.02, top + 0.12, 0.08, trim, back=-0.25)
        if not street:
            return
        if self.crown == 'stepped':
            for part, rise in ((0.62, 0.45), (0.3, 0.85)):
                edge = length * (1 - part) / 2
                self.block(edge, length - edge, top + 0.1, top + rise, 0.02, self.color, back=-0.25, skin=self.skin)
                self.back(edge, length - edge, top + 0.1, top + rise)
                self.block(edge - 0.08, length - edge + 0.08, top + rise, top + rise + 0.1, 0.1, trim, back=-0.3)
                self.back(edge - 0.08, length - edge + 0.08, top + rise, top + rise + 0.1, -0.3)
        elif self.crown == 'corbel':
            for drop, out in ((0.55, 0.1), (0.38, 0.2), (0.2, 0.32)):
                self.block(0, length, top - drop, top - drop + 0.18, out, trim)
        elif self.crown == 'bracket':
            self.block(0, length, top - 0.22, top + 0.0, 0.42, trim)
            count = max(2, int(length // 1.3))
            for u in (np.arange(count) + 0.5) / count * length:
                self.block(u - 0.09, u + 0.09, top - 0.65, top - 0.2, 0.3, trim)
        elif self.crown == 'piers':
            count = max(1, round(length / 6))
            for k in range(count + 1):
                u = min(max(length * k / count, 0.3), length - 0.3)
                self.block(u - 0.3, u + 0.3, self.base + 4.05, top + 0.45, 0.12, self.color, back=-0.25, skin=self.skin)
                self.back(u - 0.3, u + 0.3, top, top + 0.45)

    def back(self, u0, u1, low, high, out=-0.25):
        self.face([self.at(u0, low, out), self.at(u0, high, out), self.at(u1, high, out), self.at(u1, low, out)],
                  -np.array([self.n[0], 0, self.n[1]]), self.color)


def footprint(shape):
    """Simplified outline for collision: [outer ring, holes...], each a flat [x0, z0, x1, z1, ...]."""
    shape = shape.simplify(0.6)
    return [[round(float(v), 2) + 0.0 for p in ring.coords[:-1] for v in p]
            for ring in [shape.exterior, *shape.interiors]]


def add_walls(mesh, ring, low, high, color, alpha=PLAIN):
    """`ring` runs counterclockwise in x/z, which is clockwise seen from above."""
    for p, q in zip(ring, np.roll(ring, -1, axis=0)):
        mesh.quad((p[0], low, p[1]), (p[0], high, p[1]), (q[0], high, q[1]), (q[0], low, q[1]), color, alpha)


def add_windows(panes, ring, low, high, spacing, width):
    """Evenly spaced panes just proud of each wall."""
    for p, q in zip(ring, np.roll(ring, -1, axis=0)):
        length = math.dist(p, q)
        count = int(length // spacing)
        if not count:
            continue
        d = (q - p) / length
        out = np.array([d[1], -d[0]]) * 0.06
        middle = p + d * length * ((np.arange(count) + 0.5) / count)[:, None] + out
        a, b = middle - d * width / 2, middle + d * width / 2
        panes.add(np.column_stack([a[:, 0], np.full(count, low), a[:, 1]]), np.column_stack([b[:, 0], np.full(count, high), b[:, 1]]))


def add_building(mesh, panes, shape, style, height, rng, terrain):
    rings = [np.array(r.coords)[:-1] for r in [shape.exterior, *shape.interiors]]
    ground = terrain.at(rings[0][:, 0], rings[0][:, 1])
    floor, top = float(ground.min()) - 0.3, float(np.median(ground)) + height
    if style == 'roof':
        for ring in rings:
            add_walls(mesh, ring, top - 0.5, top, CONCRETE)
        add_flat(mesh, shape, top, CONCRETE)
        return
    palette = {'house': SIDING, 'shed': SIDING, 'apartments': SIDING, 'shop': STUCCO,
               'warehouse': METAL, 'civic': STUCCO}[style]
    color = rng.choice(palette)
    roof = rng.choice(ROOFS)
    base = float(np.median(ground))
    skin = {'house': LAP, 'shed': LAP, 'apartments': LAP}.get(style, PLAIN)
    for ring in rings:
        add_walls(mesh, ring, floor, top, color, skin)
        if style == 'shop' and height > 4:
            add_windows(panes, ring, base + 0.5, base + 2.9, 4.5, 3.6)
            level = base + 4.2
            while level + 1.6 < top - 0.9:
                add_windows(panes, ring, level, level + 1.5, 3.0, 1.3)
                level += 3.2
        elif style in ('apartments', 'civic'):
            level = base + 1.0
            while level + 1.3 < top - 0.3:
                add_windows(panes, ring, level, level + 1.3, 4.0, 1.6)
                level += 3.1
        elif style == 'house' and shape.area > 60:
            level = base + 1.0
            while level + 1.2 < top - 0.3:
                add_windows(panes, ring, level, level + 1.2, 3.8, 1.4)
                level += 2.7
    if style in ('house', 'shed') and add_gable(mesh, shape, top, color, roof, skin):
        return
    add_flat(mesh, shape, top, roof if style != 'warehouse' else '#9a9c9b')


def add_gable(mesh, shape, top, color, roof, skin):
    """Pitched roof over the building's bounding rectangle. False if the shape is too irregular."""
    rect = shape.minimum_rotated_rectangle
    if rect.geom_type != 'Polygon' or shape.area < rect.area * 0.62:
        return False
    corners = np.array(shapely.orient_polygons(rect).exterior.coords)[:4]
    if math.dist(corners[0], corners[1]) < math.dist(corners[1], corners[2]):
        corners = np.roll(corners, -1, axis=0)
    width = math.dist(corners[1], corners[2])
    long = (corners[1] - corners[0]) / max(math.dist(corners[0], corners[1]), 1e-6)
    wide = (corners[2] - corners[1]) / max(width, 1e-6)
    eave, rise = 0.4, min(width * 0.28, 3.2)
    a, b = corners[0] - long * eave - wide * eave, corners[1] + long * eave - wide * eave
    c, d = corners[2] + long * eave + wide * eave, corners[3] - long * eave + wide * eave
    at = lambda p, y: (p[0], y, p[1])
    r0, r1 = at((a + d) / 2, top + rise), at((b + c) / 2, top + rise)
    low = top - 0.15
    mesh.quad(at(a, low), r0, r1, at(b, low), roof, SHINGLE)
    mesh.quad(at(c, low), r1, r0, at(d, low), roof, SHINGLE)
    mesh.add([at(d, low), r0, at(a, low)], [[0, 1, 2]], color, skin)
    mesh.add([at(b, low), r1, at(c, low)], [[0, 1, 2]], color, skin)
    mesh.quad(at(d, low), at(a, low), at(b, low), at(c, low), roof)
    return True


# ---------------------------------------------------------------- trees and shrubs

PINE, LEAFY, SHRUB = 0, 1, 2
# Meters tall, and how far the branches reach as a share of that. Must match the shapes in src/world/FoliageManager.ts.
HEIGHTS = {PINE: (11.0, 21.0), LEAFY: (4.6, 7.4), SHRUB: (0.7, 1.4)}
SPREAD = {PINE: 0.19, LEAFY: 0.36, SHRUB: 0.75}
PINE_SETBACK = 8.0  # keeps tall pines from hiding the street from the planning camera above
CORNER = 9.0  # past the far edge of the sidewalk at an intersection, kept open so drivers can see
FREEWAY_CLEAR = 9.0


def distance_to(shapes):
    """Measures how far points are from the nearest shape. Past 30 m counts as infinitely far, which keeps it quick."""
    tree = shapely.STRtree(shapes)

    def measure(points):
        out = np.full(len(points), np.inf)
        if len(shapes) and len(points):
            (at, _), gap = tree.query_nearest(points, max_distance=30, return_distance=True, all_matches=False)
            out[at] = gap
        return out
    return measure


def plant(names, terrain, features, roads, controls, land, lots, shapes, covers):
    """Places trees and shrubs. Branches included, none touches a road, sidewalk, parking lot, building or water."""
    rng = np.random.default_rng(23)
    spots = []  # arrays of x, z, kind, in the order they get to claim their ground

    def offer(xz, kind):
        xz = np.asarray(xz, float).reshape(-1, 2)
        spots.append(np.column_stack([xz, np.broadcast_to(kind, len(xz))]))

    def scatter(shape, spacing, chance):
        """A shaken-up grid over an area."""
        x0, z0, x1, z1 = shape.bounds
        gx, gz = np.meshgrid(np.arange(x0, x1, spacing), np.arange(z0, z1, spacing))
        xz = np.column_stack([gx.ravel(), gz.ravel()]) + rng.uniform(0, spacing * 0.9, (gx.size, 2))
        xz = xz[rng.random(len(xz)) < chance]
        shapely.prepare(shape)
        return xz[shapely.contains_properly(shape, shapely.points(xz))]

    def mix(count, pine, leafy=0.0):
        roll = rng.random(count)
        return np.where(roll < pine, PINE, np.where(roll < pine + leafy, LEAFY, SHRUB))

    area = unary_union([box(tx * TILE, tz * TILE, (tx + 1) * TILE, (tz + 1) * TILE) for tx, tz in names])
    # Street trees, just behind the sidewalk.
    for l in roads.links:
        if not l.main or l.highway in FREEWAY or l.ring or raised(l) or l.length < 30:
            continue
        for edge, out in ((l.lo, -1), (l.hi, 1)):
            row = offset(l.line, edge + out * (WALK_WIDTH + 3.0))
            total = along(row)[-1]
            s = np.arange(6 + rng.uniform(0, 8), total, 15.0)
            s = s + rng.uniform(-3, 3, len(s))
            s = s[rng.random(len(s)) < 0.72]
            offer(np.column_stack([np.interp(s, along(row), row[:, k]) for k in (0, 2)]), LEAFY)
    parks = [g for k, g in land if k in ('park', 'grass', 'recreation_ground', 'cemetery')]
    for shape in parks:
        xz = scatter(shape, 10.5, 0.8)
        offer(xz, mix(len(xz), 0.6, 0.25))
    # Around each house: a tree or two out in the yard, and shrubs along the walls.
    for shape, style in shapes:
        if style not in ('house', 'apartments'):
            continue
        for low, high, count, kinds in ((3.0, 10.0, 3, (0.45, 0.55)), (1.3, 1.9, 3, (0.0, 0.0))):
            ring = shape.buffer(rng.uniform(low, high)).exterior
            xz = shapely.get_coordinates(shapely.line_interpolate_point(ring, rng.random(count), normalized=True))
            offer(xz, mix(count, *kinds))
    x, z = np.meshgrid(terrain.x, terrain.z)
    butte = unary_union([box(a - GRID / 2, b - GRID / 2, a + GRID / 2, b + GRID / 2)
                         for a, b in np.column_stack([x.ravel(), z.ravel()])[terrain.h.ravel() > 4]])
    xz = scatter(butte, 11.0, 0.75)
    offer(xz, mix(len(xz), 0.42))
    # Vacant ground: sagebrush, with a pine here and there.
    xz = scatter(area, 15.0, 0.55)
    offer(xz, mix(len(xz), 0.3))

    found = np.concatenate(spots)
    found = found[shapely.contains(area, shapely.points(found[:, :2]))]
    kind = found[:, 2].astype(int)
    points = shapely.points(found[:, :2])
    low, high = np.array([HEIGHTS[k] for k in (PINE, LEAFY, SHRUB)]).T
    tall = low[kind] + (high - low)[kind] * rng.random(len(found)) ** 1.3
    spread = np.array([SPREAD[k] for k in (PINE, LEAFY, SHRUB)])[kind]
    main = [l for l in roads.links if l.main]
    streets = distance_to([p for l in main for p in road_polygon(l, only_flat=False)])(points)
    solid = [distance_to(group)(points) for group in (
        [p for l in roads.links for p in road_polygon(l, only_flat=False)],
        [g for row, g in features if tag(row, 'amenity') == 'parking' or tag(row, 'leisure') == 'pitch'
         or tag(row, 'natural') == 'water' or tag(row, 'waterway') == 'riverbank'],
        [s for s, _ in shapes] + covers)]
    walks = distance_to([p for l in main if l.highway not in FREEWAY for p in road_polygon(l, WALK_WIDTH, only_flat=False)])(points)
    freeway = distance_to([p for l in main if l.highway in FREEWAY for p in road_polygon(l, only_flat=False)])(points)
    ends = defaultdict(list)
    for l in main:
        ends[l.u].append((l, 'u'))
        ends[l.v].append((l, 'v'))
    corners = [shapely.Point(l[0][0].line[0 if l[0][1] == 'u' else -1, [0, 2]]).buffer(max(e.reach for e, _ in l) * 1.2 + WALK_WIDTH + CORNER)
               for l in ends.values() if len(l) > 2]
    corners += [shapely.Point(c['center']).buffer(18) for c in controls.controls]
    corner = distance_to(corners)(points)
    shapely.prepare(lots)
    on_lot = shapely.contains(lots, points)

    room = np.minimum.reduce(solid) - 0.3
    # A tree too big for its spot is cut down to size, if that is still a tree.
    tall = np.where(tall * spread > room, room / spread, tall)
    ok = (tall >= low[kind]) & (freeway > FREEWAY_CLEAR) & (corner > 0) & (walks > np.where(kind == LEAFY, 0.6, tall * spread))
    ok &= (kind != PINE) | (streets > PINE_SETBACK)
    ok &= ~on_lot | (kind == LEAFY)  # planters only

    # First come, first served.
    taken = defaultdict(list)
    out = {t: [] for t in names}
    counts = [0, 0, 0]
    for i in np.flatnonzero(ok):
        px, pz = found[i, :2]
        reach = tall[i] * spread[i]
        cell = (int(px // 8), int(pz // 8))
        near = (o for a in (-1, 0, 1) for b in (-1, 0, 1) for o in taken[cell[0] + a, cell[1] + b])
        if any(math.hypot(px - ox, pz - oz) < (reach + other) * 0.85 for ox, oz, other in near):
            continue
        taken[cell].append((px, pz, reach))
        y = float(terrain.at(np.array([px]), np.array([pz]))[0])
        out[math.floor(px / TILE), math.floor(pz / TILE)] += [int(kind[i]), round(px, 1), round(y, 1), round(pz, 1), round(float(tall[i]), 1)]
        counts[kind[i]] += 1
    # Street trees in paved lots stand in squares of grass.
    beds = np.array([(x, z) for list_ in out.values() for kind_, x, z in zip(list_[::5], list_[1::5], list_[3::5])
                     if kind_ == LEAFY and lots.contains(shapely.Point(x, z))])
    planters = unary_union([shapely.affinity.rotate(box(x - PLANTER, z - PLANTER, x + PLANTER, z + PLANTER), turn * 180)
                            for (x, z), turn in zip(beds, street_direction(roads)(beds))])
    print(f'  {counts[PINE]} pines, {counts[LEAFY]} leafy trees, {counts[SHRUB]} shrubs')
    return out, planters


# ---------------------------------------------------------------- nav files


def xyz(points):
    return [[round(float(v), 2) + 0.0 for v in p] for p in np.atleast_2d(points)]


def nav_link(link, roads):
    lanes = []
    for lane_id, direction, side in link.lanes():
        line = offset(link.line, side)
        lanes.append(dict(id=lane_id, direction=direction, width=link.center if direction == 'both' else link.lane_width,
                          points=xyz(line[::-1] if direction == 'backward' else line)))
    return dict(
        id=link.id, way=link.way, name=link.name, highway=link.highway,
        **{'from': str(link.u), 'to': str(link.v)},
        oneway=bool(link.oneway), roundabout=link.ring, bridge=link.tags.get('bridge') == 'yes',
        speedMph=link.mph, speedSource=link.speed_source, lanesSource=link.lanes_source,
        edges=[round(link.lo, 2), round(link.hi, 2)],
        bikeLanes=dict(left=bool(link.bike_left), right=bool(link.bike_right)),
        via=[dict(node=str(n), s=round(float(link.node_s[n]), 2)) for n in link.nodes[1:-1]
             if roads.graph.degree(n) > 2],
        centerline=xyz(link.line), lanes=lanes)


def nav_approach(control, a, index):
    link, direction, heading = a['link'], a['direction'], a['heading']
    facing = turn_between(0, heading + math.pi)
    right = np.array([-math.cos(heading), 0, math.sin(heading)])
    middle = (a['left'] + a['right']) / 2
    letter = {'forward': 'f', 'backward': 'b'}[direction]
    out = dict(
        id=f"{control['id']}:{index}", link=link.id, direction=direction, junction=str(a['junction']),
        heading=round(heading, 4), compass=compass(heading), facing=round(facing, 4),
        stopLine=dict(s=round(float(a['s']), 2), center=xyz(a['point'])[0],
                      left=xyz(a['point'] - right * (middle - a['left']))[0],
                      right=xyz(a['point'] + right * (a['right'] - middle))[0]),
        lanes=[l[0] for l in link.lanes() if l[1] == direction and f':{letter}' in l[0]],
        post=xyz(a['post'])[0])
    if control['type'] == 'traffic_signals':
        left = a['left_turn']
        out['leftTurn'] = dict(dedicatedLane=left['lane'], laneSource=left['lane_source'],
                               signal=left['signal'], signalSource=left.get('signal_source', 'inferred'))
        if a['guides']:
            out['leftTurn']['guides'] = [xyz(g) for g in a['guides']]
        # Heads hang over the far side of the junction, one per lane.
        ahead = np.array([math.sin(heading), 0, math.cos(heading)])
        gap = np.array([control['center'][0], 0, control['center'][1]]) - a['point']
        far = a['point'] + ahead * (2 * max(6.0, float(gap @ ahead)) - 1)
        count = round((a['right'] - a['left']) / link.lane_width)
        heads = [('circular', a['left'] + (i + 0.5) * link.lane_width) for i in range(count)]
        if left['lane'] and left['signal'] != 'none':
            if link.center:
                heads.insert(0, (left['signal'], a['left'] - link.center / 2))
            else:
                heads[0] = (left['signal'], heads[0][1])
        out['heads'] = [dict(kind=k, position=xyz(far + right * (side - middle) + [0, 5.5, 0])[0]) for k, side in heads]
    return out


def write_nav(tiles, terrain, roads, controls, footprints, shores, plants):
    owner = lambda p: (math.floor(p[0] / TILE), math.floor(p[1] / TILE))
    data = {t: dict(version=1, tile=list(t), links=[], controls=[], crosswalks=[], signalZones=[], buildings=[], water=shores[t], plants=plants[t])
            for t in tiles}
    for rings in footprints:
        outer = rings[0]
        t = owner((sum(outer[0::2]) / (len(outer) / 2), sum(outer[1::2]) / (len(outer) / 2)))
        if t in data:
            data[t]['buildings'].append(rings)
    tree = shapely.STRtree([LineString(l.line[:, [0, 2]]).buffer(l.reach) for l in roads.links])
    for tx, tz in tiles:
        area = box(tx * TILE, tz * TILE, (tx + 1) * TILE, (tz + 1) * TILE)
        for i in sorted(tree.query(area, predicate='intersects')):
            data[tx, tz]['links'].append(nav_link(roads.links[i], roads))
    for control in controls.controls:
        t = owner(control['center'])
        if t not in data:
            continue
        control['id'] = f"{control['type']}:{control['nodes'][0]}"
        data[t]['controls'].append(dict(
            id=control['id'], type=control['type'], nodes=[str(n) for n in control['nodes']],
            position=[round(float(control['center'][0]), 2), round(float(control['approaches'][0]['point'][1]), 2),
                      round(float(control['center'][1]), 2)],
            source=control['source'], allWay=bool(control.get('all_way')), roundabout=bool(control.get('roundabout')),
            approaches=[nav_approach(control, a, i) for i, a in enumerate(control['approaches'])]))
    for c in controls.crosswalks + controls.unmarked:
        link = c['link']
        point, heading = position(link, 'forward', c['s'], (link.lo + link.hi) / 2)
        t = owner(point[[0, 2]])
        if t in data:
            data[t]['crosswalks'].append(dict(
                id=c.get('id') or f"crosswalk:{c['node']}", link=link.id, s=round(float(c['s']), 2), position=xyz(point)[0],
                heading=round(heading, 4), width=round(link.hi - link.lo, 2), style=c['style'],
                signalized=c['signal'], island=c['island'], source='inferred' if c['inferred'] else 'osm'))
    for zone in controls.zones:
        t = owner(zone['points'][-1][[0, 2]])
        if t in data:
            data[t]['signalZones'].append(dict(
                id=f"zone:{zone['link'].id}:{zone['direction'][0]}", junction=str(zone['junction']),
                link=zone['link'].id, direction=zone['direction'], turns=zone['turns'],
                length=round(float(zone['length']), 2), complete=bool(zone['length'] > SIGNAL_DISTANCE - 0.2),
                links=[p[0].id for p in zone['pieces']], points=xyz(zone['points'])))
    n = int(TILE / GRID)
    for (tx, tz), nav in data.items():
        i, j = round((tx * TILE - terrain.x[0]) / GRID), round((tz * TILE - terrain.z[0]) / GRID)
        part = terrain.h[j:j + n + 1, i:i + n + 1]
        nav['terrain'] = dict(cells=n, heights=[round(float(v), 2) for v in part.ravel()]) if part.max() > 0.01 else None
        path = TILE_DIR / f'tile_{tx}_{tz}_nav.json'
        path.write_text(json.dumps(nav, separators=(',', ':')), encoding='utf-8')


def find_spawn(roads, controls):
    """Right lane of downtown Bond Street, at least 25 m before the next stop line."""
    x, z = to_xz(44.0572, -121.3143)
    streets = [l for l in roads.links if l.name and 'Bond Street' in l.name and l.length > 60]
    link = min(streets, key=lambda l: np.hypot(l.line[:, 0].mean() - x, l.line[:, 2].mean() - z))
    lane_id, _, side = [l for l in link.lanes() if l[1] == 'forward'][-1]
    point, heading = position(link, 'forward', max(link.trim['u'] + 4, link.length * 0.25), side)
    return dict(position=xyz(point)[0], heading=round(heading, 4), street=link.name, lane=lane_id)


# ---------------------------------------------------------------- horizon

PEAKS = {'Mt. Bachelor': (43.9793, -121.6885), 'Broken Top': (44.0829, -121.6995),
         'South Sister': (44.1035, -121.7693), 'Middle Sister': (44.1482, -121.7840),
         'North Sister': (44.1662, -121.7724), 'Mt. Washington': (44.3322, -121.8382),
         'Three Fingered Jack': (44.4787, -121.8434), 'Mt. Jefferson': (44.6743, -121.7995)}
EYE = 1115.0  # meters above sea level in town
HAZE = '#c3d5e2'  # matches the fog color in src/main.ts
SKY_TOP = '#4d86bd'
EXAGGERATION = 1.8  # the real peaks stand only 1 to 3 degrees tall


def bearing(lat, lon):
    a, b, d = math.radians(ORIGIN[0]), math.radians(lat), math.radians(lon - ORIGIN[1])
    return math.degrees(math.atan2(math.sin(d) * math.cos(b),
                                   math.cos(a) * math.sin(b) - math.sin(a) * math.cos(b) * math.cos(d))) % 360


def bake_horizon():
    """Traces real elevation data outward from Bend, so every peak lands on its true bearing."""
    azimuths = np.concatenate([np.arange(0, 235, 1.0), np.arange(235, 345, 0.2), np.arange(345, 360, 1.0)])
    dist = np.concatenate([np.arange(10000, 40000, 90), np.arange(40000, 95000, 180)])
    az, d = np.meshgrid(np.radians(azimuths), dist, indexing='ij')
    arc, lat0 = d / 6371000, math.radians(ORIGIN[0])
    lat = np.arcsin(math.sin(lat0) * np.cos(arc) + math.cos(lat0) * np.sin(arc) * np.cos(az))
    lon = math.radians(ORIGIN[1]) + np.arctan2(np.sin(az) * np.sin(arc) * math.cos(lat0),
                                               np.cos(arc) - math.sin(lat0) * np.sin(lat))
    dem = Elevation(10)
    height = dem.sample(np.degrees(lat), np.degrees(lon))
    # Earth curvature, less the usual 13% that air refraction gives back.
    angle = np.degrees(np.arctan2(height - EYE - 0.87 * d ** 2 / (2 * 6371000), d))
    skyline = np.maximum.accumulate(angle, axis=1)
    crest = np.maximum(skyline[:, -1], 0.05)

    levels = 16
    rock, forest, snow, haze = (linear(c) for c in ('#6d6a70', '#4c6257', '#f7f9fc', HAZE))
    verts, colors = [], []
    slope = np.gradient(height, axis=0) / (np.gradient(np.radians(azimuths))[:, None] * d)
    for i, a in enumerate(np.radians(azimuths)):
        for level in range(levels + 1):
            t = level / levels
            hit = min(int(np.searchsorted(skyline[i], crest[i] * t)), len(dist) - 1)
            up = math.radians(crest[i] * t * EXAGGERATION)
            verts.append((math.sin(a) * math.cos(up), math.sin(up), -math.cos(a) * math.cos(up)))
            h = height[i, hit]
            color = forest + (rock - forest) * smoothstep((h - 1750) / 350)
            color = color + (snow - color) * smoothstep((h - 1850) / 450)
            # Afternoon sun from the southwest lights slopes that rise toward the north.
            color = color * (0.86 + 0.22 * math.tanh(slope[i, hit] * 3))
            fade = min(0.88, 0.22 + dist[hit] / 170000 + 0.5 * (1 - smoothstep(crest[i] * t / 0.9)))
            colors.append(np.clip(color + (haze - color) * fade, 0, 1))
    n, m = len(azimuths), levels + 1
    faces = []
    for i in range(n):
        k = (i + 1) % n
        for level in range(levels):
            a, b, c, e = i * m + level, k * m + level, k * m + level + 1, i * m + level + 1
            faces += [[a, c, b], [a, e, c]]
    peaks = Mesh()
    peaks.add(verts, faces, np.array(colors))

    sky = Mesh()
    rings, around = [-90, -8, 0, 3, 8, 16, 30, 50, 90], 48
    verts, colors = [], []
    for up in rings:
        shade = linear(HAZE) + (linear(SKY_TOP) - linear(HAZE)) * smoothstep(max(0, up) / 55) ** 0.7
        for k in range(around):
            a = 2 * math.pi * k / around
            r = math.cos(math.radians(up))
            verts.append((r * math.sin(a), math.sin(math.radians(up)), -r * math.cos(a)))
            colors.append(shade)
    faces = []
    for j in range(len(rings) - 1):
        for k in range(around):
            a, b = j * around + k, j * around + (k + 1) % around
            faces += [[a, b + around, b], [a, a + around, b + around]]
    sky.add(verts, faces, np.array(colors))
    export_glb(dict(Sky=sky, Cascades=peaks), HORIZON_PATH)

    for name, spot in PEAKS.items():
        want = bearing(*spot)
        near = np.abs((azimuths - want + 180) % 360 - 180) < 1.0
        k = np.flatnonzero(near)[np.argmax(crest[near])]
        print(f'  {name:20} true bearing {want:6.1f}, skyline crest at {azimuths[k]:6.1f}, {crest[k]:.2f} deg tall')
    print(f'  {HORIZON_PATH.name}: {HORIZON_PATH.stat().st_size / 1e6:.2f} MB')


# ---------------------------------------------------------------- main


def bake_tiles():
    x0, z1 = to_xz(BOUNDS['south'], BOUNDS['west'])
    x1, z0 = to_xz(BOUNDS['north'], BOUNDS['east'])
    names = [(tx, tz) for tz in range(math.floor(z0 / TILE), math.floor(z1 / TILE) + 1)
             for tx in range(math.floor(x0 / TILE), math.floor(x1 / TILE) + 1)]
    # Download whole tiles plus a margin, so edge tiles are complete.
    txs, tzs = [t[0] for t in names], [t[1] for t in names]
    south, west = to_latlon(min(txs) * TILE - 60, (max(tzs) + 1) * TILE + 60)
    north, east = to_latlon((max(txs) + 1) * TILE + 60, min(tzs) * TILE - 60)
    bbox = (west, south, east, north)
    print(f'{len(names)} tiles. Loading map data...')
    terrain = Terrain(names)
    roads = Roads(bbox, terrain)
    controls = Controls(roads)
    features = load_features(bbox)
    terrain.bench(roads.links)

    print('Building meshes...')
    tiles = Tiles(names)
    asphalt, paved = bake_roads(tiles, roads, controls)
    bake_markings(tiles, roads, controls)
    buildings, footprints, shapes, covers = bake_buildings(tiles, terrain, features, roads)
    land = land_use(features)
    lots = paved_lots(land, shapes, roads)
    plants, planters = plant(names, terrain, features, roads, controls, land, lots, shapes, covers)
    shores = bake_ground(tiles, terrain, features, asphalt, paved, land, lots, planters)

    TILE_DIR.mkdir(parents=True, exist_ok=True)
    for old in TILE_DIR.glob('tile_*'):
        old.unlink()
    for (tx, tz), meshes in tiles.meshes.items():
        export_glb(meshes, TILE_DIR / f'tile_{tx}_{tz}.glb')
    write_nav(names, terrain, roads, controls, footprints, shores, plants)
    manifest = dict(
        version=1, tileSize=TILE, origin=dict(lat=ORIGIN[0], lon=ORIGIN[1]), bounds=BOUNDS, tiles=names,
        spawn=find_spawn(roads, controls),
        attribution='Map data © OpenStreetMap contributors (ODbL). Elevation: USGS 3DEP via Terrain Tiles.')
    (TILE_DIR / 'manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
    report(roads, controls, buildings, terrain)


def report(roads, controls, buildings, terrain):
    signals = [c for c in controls.controls if c['type'] == 'traffic_signals']
    arrows = [a for c in signals for a in c['approaches'] if a['left_turn']['signal'] == 'flashing_yellow_arrow']
    signs = lambda kind: sum(len(c['approaches']) for c in controls.controls if c['type'] == kind)
    print(f'  {len(roads.links)} links, {buildings} buildings, highest ground {terrain.h.max():.0f} m')
    print(f"  {len(signals)} signalized junctions ({sum(c['source'] == 'inferred' for c in signals)} inferred), "
          f'{len(arrows)} flashing yellow arrows, {signs("stop")} stop and {signs("give_way")} yield approaches')
    complete = sum(z['length'] > SIGNAL_DISTANCE - 0.2 for z in controls.zones)
    print(f'  {len(controls.crosswalks)} mapped + {len(controls.unmarked)} unmarked crosswalks, {complete}/{len(controls.zones)} full 100-ft signal zones')
    for over, under, point in roads.crossings:
        gap = [np.interp(LineString(l.line[:, [0, 2]]).project(point), along(l.line), l.line[:, 1])
               for l in (over, under)]
        if gap[0] - gap[1] < 4.5:
            print(f'  LOW BRIDGE: {over.name} over {under.name or under.highway}: {gap[0] - gap[1]:.1f} m')
    sizes = [p.stat().st_size for p in TILE_DIR.glob('*.glb')]
    navs = [p.stat().st_size for p in TILE_DIR.glob('*_nav.json')]
    print(f'  Tiles {sum(sizes) / 1e6:.1f} MB (largest {max(sizes) / 1e6:.2f}), '
          f'nav {sum(navs) / 1e6:.1f} MB (largest {max(navs) / 1e6:.2f})')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Bake Bend map tiles and the Cascades horizon.')
    parser.add_argument('--only', choices=['tiles', 'horizon'])
    only = parser.parse_args().only
    if only != 'horizon':
        bake_tiles()
    if only != 'tiles':
        print('Tracing the horizon...')
        bake_horizon()
