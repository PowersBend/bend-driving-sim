"""Builds the 2008 Nordic CX90, a de-badged low-poly SUV, and exports it for Three.js.

Run from anywhere (Blender 4.0 or newer):
    blender --background --factory-startup --python-exit-code 1 --python scripts/build_nordic_cx90.py

Or open this file in Blender's Scripting tab and press Run. Only the "Nordic_CX90"
collection is replaced; anything else in the open file is left alone.

Coordinates: geometry below is written as (x, f, z) = (car's left, forward, up), in meters.
`to_blender` turns that into Blender's frame (front faces -Y). The glTF exporter's
"+Y Up" option then gives Three.js +Z forward, Y up, and the car's left on +X.

Dimensions must match src/physics/vehicles.ts. Mesh names and pivots follow CLAUDE.md
and ARCHITECTURE.md. No logos, emblems or brand names may be added to this model; its
only lettering is the "STUDENT DRIVER" decal.
"""

import math
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

# --------------------------------------------------------------------------- settings

LENGTH, WIDTH, HEIGHT = 4.8, 1.9, 1.82  # Width excludes the door mirrors.
WHEELBASE, TRACK = 2.86, 1.63
WHEEL_RADIUS, WHEEL_WIDTH = 0.365, 0.235
CABIN_LIFT = 0.06  # Cabin fittings are written for a 1.06 m window line, then raised by this much.
STEERING_PIVOT = (0.38, 0.60, 1.06 + CABIN_LIFT)
STEERING_TILT = 0.42  # Radians the column leans from horizontal.
STEERING_RADIUS = 0.19
MAX_TRIANGLES = 15_000
DRIVER_EYE = (0.38, 0.12, 1.46 + CABIN_LIFT)

INCLUDE_MASCOT = True  # Easter egg beside the GPS screen; set False to leave it out.
GPS_CENTER = (0.0, 0.862, 1.166 + CABIN_LIFT)
GPS_SIZE = (0.224, 0.126)  # 16:9
GPS_TILT = -0.12  # Radians; negative leans the top toward the windshield.
MASCOT_BASE = (0.176, 0.815, 1.082 + CABIN_LIFT)
DECAL_TEXT = "STUDENT DRIVER"
DECAL_SPAN = (-1.43, -1.67)  # Front and rear edges, on the left rear quarter panel.
DECAL_Z = (0.945, 1.025)
SHARP_ANGLE = math.radians(32)

COLLECTION = "Nordic_CX90"
OBJECT_NAMES = [
    "Car_Body", "Cockpit_Interior", "Steering_Wheel",
    "Wheel_FL", "Wheel_FR", "Wheel_RL", "Wheel_RR",
    "Signal_Left_F", "Signal_Left_R", "Signal_Right_F", "Signal_Right_R",
]
# Parented to Cockpit_Interior, so they lean with the car.
# Cabin_Fittings is the front seats and sun visors, which the game hides from the driver's own eye.
CHILD_NAMES = ["Dash_GPS_Screen"] + (["Dash_Mascot"] if INCLUDE_MASCOT else []) + ["Cabin_Fittings"]
DECAL_NAME = "Decal_Student_Driver"  # Parented to Car_Body.

# name: (sRGB hex, metallic, roughness, alpha, double-sided)
MATERIALS = {
    "Paint": (0x121418, 0.25, 0.24, 1.0, True),
    "Cladding": (0x44474A, 0.0, 0.8, 1.0, True),
    "Grille_Gray": (0x7C8084, 0.4, 0.4, 1.0, False),
    "Trim_Black": (0x17181A, 0.0, 0.75, 1.0, True),
    "Seam": (0x0B0C0D, 0.0, 0.9, 1.0, True),
    "Chrome": (0xC9CDD1, 0.50, 0.22, 1.0, False),
    "Glass_Windshield": (0x0B1115, 0.0, 0.06, 0.16, True),
    "Glass_Tinted": (0x080C0F, 0.0, 0.08, 0.58, True),
    "Glass_Privacy": (0x05080A, 0.0, 0.08, 0.80, True),  # Factory tint, from the rear doors back.
    "Headlight": (0xDDE4E8, 0.25, 0.12, 1.0, False),
    "Lamp_Red": (0x9A0D10, 0.0, 0.22, 1.0, False),
    "Lamp_Clear": (0xD8D5D2, 0.1, 0.2, 1.0, False),
    "Plate_Blank": (0xC6C9CB, 0.0, 0.6, 1.0, False),
    "Tire": (0x18181A, 0.0, 0.92, 1.0, False),
    "Alloy": (0xB4B8BD, 0.50, 0.32, 1.0, False),
    "Decal_Yellow": (0xFFFFFF, 0.0, 0.5, 1.0, False),
    "Interior_Black": (0x111112, 0.0, 1.0, 1.0, True),
    "Interior_Charcoal": (0x232427, 0.0, 0.92, 1.0, True),
    "Seat": (0xC2AB86, 0.0, 0.8, 1.0, False),
    "Interior_Accent": (0x6B6E72, 0.4, 0.5, 1.0, False),
    "Screen": (0x0A1014, 0.0, 0.25, 1.0, False),
    "GPS_Screen": (0x0A1014, 0.0, 0.35, 1.0, False),
    "Radio_Display": (0x8DA23A, 0.0, 0.5, 1.0, False),
    "Tan": (0xA08C68, 0.0, 0.85, 1.0, True),
    "Wood": (0x8A5A2E, 0.0, 0.5, 1.0, False),
    "Mascot_Green": (0x6DBB45, 0.0, 0.95, 1.0, False),
    "Mascot_White": (0xF2F2EC, 0.0, 0.7, 1.0, False),
    "Mascot_Orange": (0xF0932B, 0.0, 0.8, 1.0, False),
    "Mascot_Blue": (0x2F6FD0, 0.0, 0.85, 1.0, False),
    "Needle": (0xD0480F, 0.0, 0.6, 1.0, False),
    # Emissive so VehicleRig can blink the lamp by changing emissiveIntensity.
    "Signal_Amber": (0xB05A0C, 0.0, 0.25, 1.0, False),
}
SIGNAL_EMISSION = 0xFF8A00


# --------------------------------------------------------------------------- helpers

def to_blender(p):
    return Vector((p[0], -p[1], p[2]))


def lerp(a, b, t):
    return a + (b - a) * t


def lerp3(a, b, t):
    return tuple(lerp(a[i], b[i], t) for i in range(3))


def smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def table(points, x):
    """Piecewise-linear lookup in [(x, y), ...] sorted by x."""
    if x <= points[0][0]:
        return points[0][1]
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        if x <= x1:
            return lerp(y0, y1, (x - x0) / (x1 - x0))
    return points[-1][1]


def srgb(hex_color):
    channels = [((hex_color >> s) & 255) / 255 for s in (16, 8, 0)]
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels] + [1.0]


def get_material(name):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    color, metallic, roughness, alpha, double_sided = MATERIALS[name]
    if mat.node_tree is None:
        mat.use_nodes = True
    shader = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value = srgb(color)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Alpha"].default_value = alpha
    mat.diffuse_color = srgb(color)[:3] + [alpha]
    mat.use_backface_culling = not double_sided
    if alpha < 1:
        if hasattr(mat, "surface_render_method"):  # Blender 4.2+
            mat.surface_render_method = "BLENDED"
        else:
            mat.blend_method = "BLEND"
    if name == "Signal_Amber":
        shader.inputs["Emission Color"].default_value = srgb(SIGNAL_EMISSION)
        shader.inputs["Emission Strength"].default_value = 1.0
    return mat


class MeshBuilder:
    """Collects parts in (x, f, z) coordinates and turns them into one named object."""

    def __init__(self, name):
        self.name = name
        self.lift = 0.0  # Raises the parts added while it is set.
        self.bm = bmesh.new()
        self.materials = []

    def slot(self, material):
        if material not in self.materials:
            self.materials.append(material)
        return self.materials.index(material)

    def add(self, part, material, mirror=False, away_from=None):
        """Adds (points, faces). `material` is a name, or a list with one name per face.

        Closed parts get outward normals automatically. For open sheets, `away_from`
        is a point on the hidden side.
        """
        for flip in ((1, -1) if mirror else (1,)):
            self._add(part, material, flip, away_from)

    def _add(self, part, material, flip, away_from):
        points, faces = part
        bm = bmesh.new()
        verts = [bm.verts.new(to_blender((p[0] * flip, p[1], p[2] + self.lift))) for p in points]
        for i, face in enumerate(faces):
            made = bm.faces.new([verts[v] for v in face])
            made.material_index = self.slot(material if isinstance(material, str) else material[i])
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-6)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        if away_from is not None:
            ref = to_blender((away_from[0] * flip, away_from[1], away_from[2] + self.lift))
            facing = sum(f.normal.dot(f.calc_center_median() - ref) * f.calc_area() for f in bm.faces)
            if facing < 0:
                bmesh.ops.reverse_faces(bm, faces=bm.faces)
        scratch = bpy.data.meshes.new("scratch")
        bm.to_mesh(scratch)
        bm.free()
        self.bm.from_mesh(scratch)
        bpy.data.meshes.remove(scratch)

    def finish(self, collection, origin=(0, 0, 0), rotation_x=0.0):
        """Creates the object. Geometry must already be relative to `origin`."""
        bmesh.ops.triangulate(self.bm, faces=self.bm.faces)
        for face in self.bm.faces:
            face.smooth = True
        for edge in self.bm.edges:
            edge.smooth = len(edge.link_faces) == 2 and edge.calc_face_angle(math.pi) < SHARP_ANGLE
        # The "_Mesh" suffix keeps glTF mesh names from colliding with the object names.
        mesh = bpy.data.meshes.new(self.name + "_Mesh")
        self.bm.to_mesh(mesh)
        self.bm.free()
        for name in self.materials:
            mesh.materials.append(get_material(name))
        if hasattr(mesh, "use_auto_smooth"):  # Blender 4.0 needs this to honor sharp edges.
            mesh.use_auto_smooth = True
            mesh.auto_smooth_angle = math.pi
        obj = bpy.data.objects.new(self.name, mesh)
        obj.location = to_blender(origin)
        obj.rotation_euler.x = rotation_x
        collection.objects.link(obj)
        return obj


# --------------------------------------------------------------------------- primitives

def grid(rows, close=False):
    """A sheet through equal-length rows of points; `close` joins each row into a loop."""
    n = len(rows[0])
    points = [p for row in rows for p in row]
    faces = []
    for r in range(len(rows) - 1):
        for c in range(n if close else n - 1):
            d = (c + 1) % n
            faces.append((r * n + c, r * n + d, (r + 1) * n + d, (r + 1) * n + c))
    return points, faces


def loft(sections):
    """A solid through matching closed polygons, capped at both ends."""
    points, faces = grid(sections, close=True)
    n = len(sections[0])
    faces.append(tuple(range(n)))
    faces.append(tuple(range(len(points) - n, len(points))))
    return points, faces


def thick(rows, inset, back=True):
    """A slab: a sheet plus a copy moved by `inset(point)`. Skip `back` if it is never seen."""
    n = len(rows[0])
    outer, faces = grid(rows)
    size = len(outer)
    points = outer + [inset(p) for p in outer]
    if back:
        faces = faces + [tuple(size + v for v in f) for f in faces]
    last = size - n
    rim = list(range(n)) + [r * n + n - 1 for r in range(1, len(rows))]
    rim += list(range(size - 2, last - 1, -1)) + [r * n for r in range(len(rows) - 2, 0, -1)]
    for a, b in zip(rim, rim[1:] + rim[:1]):
        faces.append((a, b, size + b, size + a))
    return points, faces


def box(center, size, bevel=0.0, tilt=0.0):
    """A box, optionally beveled, tilted about its x axis (positive leans the top rearward)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Diagonal((*size, 1.0)))
    if bevel:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=1, affect="EDGES")
    turn = Matrix.Rotation(tilt, 3, "X")
    points = [tuple(turn @ v.co + Vector(center)) for v in bm.verts]
    bm.verts.index_update()
    faces = [tuple(v.index for v in f.verts) for f in bm.faces]
    bm.free()
    return points, faces


def bar(path, width, height):
    """A rectangular bar along a path in a constant-x plane (or nearly so)."""
    sections = []
    for i, p in enumerate(path):
        a, b = Vector(path[max(i - 1, 0)]), Vector(path[min(i + 1, len(path) - 1)])
        along = (b - a).normalized()
        side = Vector((1, 0, 0))
        side = (side - along * side.dot(along)).normalized()
        up = side.cross(along)
        sections.append([tuple(Vector(p) + side * sx * width / 2 + up * sz * height / 2)
                         for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
    return loft(sections)


def rod(a, b, radius, segments=8, radius_b=None):
    """A cylinder (or cone) between two points."""
    a, b = Vector(a), Vector(b)
    turn = (b - a).to_track_quat("Z", "Y").to_matrix()
    ring = [Vector((math.cos(i * math.tau / segments), math.sin(i * math.tau / segments), 0))
            for i in range(segments)]
    return loft([[tuple(p + turn @ (v * r)) for v in ring]
                 for p, r in ((a, radius), (b, radius if radius_b is None else radius_b))])


def lathe(profile, segments, phase=-math.pi / 2):
    """Revolves a closed loop of (x, radius) around the x axis."""
    rings = []
    for i in range(segments + 1):
        angle = phase + (i % segments) * math.tau / segments
        rings.append([(x, r * math.cos(angle), r * math.sin(angle)) for x, r in profile])
    return grid(rings, close=True)


def ball(center, radii, segments=8, rings=5):
    """A low-poly ellipsoid."""
    rows = []
    for i in range(rings + 1):
        a = math.pi * i / rings - math.pi / 2
        rows.append([(center[0] + radii[0] * math.cos(a) * math.cos(j * math.tau / segments),
                      center[1] + radii[1] * math.cos(a) * math.sin(j * math.tau / segments),
                      center[2] + radii[2] * math.sin(a)) for j in range(segments)])
    return grid(rows, close=True)


# --------------------------------------------------------------------------- body surface
# The lower body is a loft: one plan-view outline, pushed in or out by a height profile.

SILL_Z, MID_Z = 0.33, 0.90
ARCH_RADIUS = 0.435
AXLES = (WHEELBASE / 2, -WHEELBASE / 2)
TIP = LENGTH / 2 - 0.005  # Leaves room for trim that sits on the bumpers.

_drop = math.asin((WHEEL_RADIUS - SILL_Z) / ARCH_RADIUS)
ARCH_ANGLES = [lerp(-_drop, math.pi + _drop, i / 12) for i in range(13)]

_SIDE_PLAN = [(-2.02, 0.930), (-1.7, 0.940), (-1.0, 0.947), (1.0, 0.947), (1.5, 0.941),
              (1.62, 0.9385), (1.74, 0.932), (1.85, 0.9195), (1.925, 0.900)]
_FRONT = [(0, TIP), (0.2, 2.385), (0.4, 2.350), (0.56, 2.292), (0.69, 2.212), (0.79, 2.118), (0.86, 2.015), (0.90, 1.925)]
_REAR = [(0.915, -2.11), (0.88, -2.20), (0.82, -2.28), (0.72, -2.335), (0.58, -2.368), (0.3, -2.390), (0, -TIP)]
_stations = [AXLES[0] + ARCH_RADIUS * math.cos(a) for a in ARCH_ANGLES]
_stations += [0.5, 0.0, -0.5]
_stations += [AXLES[1] + ARCH_RADIUS * math.cos(a) for a in ARCH_ANGLES] + [-2.0]
OUTLINE = _FRONT + [(table(_SIDE_PLAN, f), f) for f in _stations] + _REAR
HOOD_COLUMNS = len(_FRONT) + len(ARCH_ANGLES) - 3  # Stops at the base of the windshield.

ARC = [0.0]
for _a, _b in zip(OUTLINE, OUTLINE[1:]):
    ARC.append(ARC[-1] + math.dist(_a, _b))


def _outline_normal(i):
    if i in (0, len(OUTLINE) - 1):
        return (0.0, 1.0 if i == 0 else -1.0)
    (x0, f0), (x1, f1) = OUTLINE[i - 1], OUTLINE[i + 1]
    d = math.dist((x0, f0), (x1, f1))
    return ((f0 - f1) / d, (x1 - x0) / d)


NORMALS = [_outline_normal(i) for i in range(len(OUTLINE))]

# Offsets by height. Keys up to MID_Z are meters; keys 1..2 run from MID_Z to the top edge.
_SIDE_PROFILE = [(0.33, -0.055), (0.46, -0.018), (0.60, -0.004), (0.90, -0.024), (1, -0.024),
                 (1.35, 0.0), (1.5, -0.006), (1.72, -0.040), (2, -0.056)]
# The nose leans back steadily from the bumper to the hood.
_FRONT_PROFILE = [(0.33, -0.060), (0.48, -0.006), (0.59, 0.0), (0.70, -0.004), (0.745, -0.032),
                  (0.90, -0.063), (1, -0.063), (1.35, -0.072), (1.5, -0.077), (1.72, -0.094), (2, -0.135)]
_REAR_PROFILE = [(0.33, -0.060), (0.48, -0.006), (0.59, 0.0), (0.70, -0.004), (0.745, -0.050),
                 (0.90, -0.055), (1, -0.055), (1.35, -0.060), (1.5, -0.062), (1.72, -0.068), (2, -0.075)]
LOWER_ROWS = [0.33, 0.48, 0.59, 0.70, 0.745, 0.90]
UPPER_ROWS = [1.35, 1.5, 1.72, 2.0]


def belt_z(f):
    """Bottom edge of the side windows, rising gently toward the rear."""
    return 1.12 + 0.035 * max(0.0, min(1.0, (1.0 - f) / 3.1))


def top_z(f):
    """Height of the body's top edge: the window line, then falling slightly toward the nose."""
    return belt_z(f) - 0.10 * max(0.0, (f - 1.0) / 1.4) ** 1.7


def surface(s, z, lift=0.0):
    """Point on the lower body at arc length `s` (nose center to tail center, left side)."""
    i = max(j for j in range(len(ARC) - 1) if ARC[j] <= max(s, 0.0))
    t = min(1.0, max(0.0, (s - ARC[i]) / (ARC[i + 1] - ARC[i])))
    x, f = (lerp(OUTLINE[i][k], OUTLINE[i + 1][k], t) for k in (0, 1))
    nx, nf = (lerp(NORMALS[i][k], NORMALS[i + 1][k], t) for k in (0, 1))
    top = top_z(f)
    key = z if z <= MID_Z + 1e-6 else 1 + (z - MID_Z) / (top - MID_Z)
    side = nx * nx / (nx * nx + nf * nf)
    offset = lift + lerp(table(_FRONT_PROFILE if f > 0 else _REAR_PROFILE, key),
                         table(_SIDE_PROFILE, key), side)
    return (x + nx * offset, f + nf * offset, z)


def s_front(x):
    return table([(OUTLINE[i][0], ARC[i]) for i in range(len(_FRONT))], x)


def s_side(f):
    return table(sorted((OUTLINE[i][1], ARC[i]) for i in range(1, len(OUTLINE) - 1)), f)


def s_rear(x):
    first = len(OUTLINE) - len(_REAR)
    return table(sorted((OUTLINE[i][0], ARC[i]) for i in range(first, len(OUTLINE))), x)


def patch(s0, s1, z0, z1, lift=0.012, depth=0.03, slant=0.0):
    """A raised panel that hugs the lower body, for lamps, seams and trim.

    `z1` may be a function of the position `s`, for curved tops.
    `slant` moves the top of the `s0` edge along the body, for angled ends.
    """
    across = [s0] + [s for s in ARC if s0 + 0.004 < s < s1 - 0.004] + [s1]

    def body_rows(s):
        top = top_z(surface(s, 0.5)[1])
        return LOWER_ROWS + [MID_Z + (k - 1) * (top - MID_Z) for k in UPPER_ROWS]

    def high(s):
        return z1(s) if callable(z1) else z1

    # Pick the body's own rows once, so every column has the same number of points.
    used = [i for i, z in enumerate(body_rows((s0 + s1) / 2)) if z0 + 0.008 < z < high((s0 + s1) / 2) - 0.008]

    def column(s, height):
        rows = body_rows(s)
        top = min(high(s), rows[-1] - 0.004)
        zs = [z0] + [min(max(rows[i], z0), top) for i in used] + [top]
        shift = slant * (s1 - s) / (s1 - s0)  # Fades out toward the other end.
        return [surface(s + shift * (z - z0) / (top - z0), z, height) for z in zs]

    points, faces = thick([column(s, lift) for s in across], lambda p: p, back=False)
    points[len(points) // 2:] = [p for s in across for p in column(s, lift - depth)]
    return points, faces


LAMP_INNER, LAMP_OUTER, LAMP_LOW = 0.470, 1.955, 0.768  # Headlight ends: x at the nose, f at the side.


def lamp_top(s):
    """Curved top edge of the headlight, highest above the main lamp."""
    return table([(s_front(LAMP_INNER), 0.905), (s_front(0.56), 0.950), (s_front(0.69), 0.990),
                  (s_front(0.79), 1.000), (s_front(0.86), 0.980), (s_side(LAMP_OUTER), 0.925)], s)


def lamp(builder, x, z, radius, lift, height, material, radius_b):
    """A round lamp lying flat against the curved nose."""
    s, e = s_front(x), 0.02
    across = Vector(surface(s + e, z)) - Vector(surface(s - e, z))
    up = Vector(surface(s, z + e)) - Vector(surface(s, z - e))
    out = across.cross(up).normalized()
    out = out if out.y > 0 else -out
    p = Vector(surface(s, z, lift))
    builder.add(rod(p - out * 0.03, p + out * height, radius, 14, radius_b), material, mirror=True)


def strip(z0, z1, start, end, lift=0.004):
    return patch(s_side(start), s_side(end), z0, z1, lift)


# --------------------------------------------------------------------------- greenhouse surface

def greenhouse_x(f, z):
    belt = belt_z(f)
    f = max(-2.16, min(f, 1.0))
    return surface(s_side(f), belt_z(f))[0] - 0.008 - 0.175 * max(0.0, (z - belt) / 0.60) ** 1.25


def roof_edge_z(f):
    """The roofline: highest above the front seats, then curving down to the spoiler."""
    f = min(f, ROOF_FRONT)
    return 1.715 - (0.028 * (f + 0.3) ** 2 + 0.18 * (f + 0.3) ** 4 if f > -0.3 else 0.060 * ((-0.3 - f) / 1.6) ** 2)


def window_top(f):
    return roof_edge_z(f) - 0.065


ROOF_FRONT, ROOF_REAR = 0.24, -1.90
ROOF_ROWS = (0, 0.05, 0.12, 0.22, 0.36, 0.52, 0.68, 0.84, 1)  # Closer together where the front curves.
TAIL_LOW, TAIL_HIGH = 1.140, 1.592  # Window line and window top at the tail.


def tail_v(z):
    return (z - TAIL_LOW) / (TAIL_HIGH - TAIL_LOW)


def sweep(v):
    """Forward curve shared by the D-pillar, tail lamps and rear glass; v runs up the window."""
    return 0.18 * max(0.0, v) ** 1.5


def roof_point(v, t, drop=0.0, narrow=1.0):
    """v: 0 front to 1 rear. t: -1 right to 1 left."""
    f = lerp(ROOF_FRONT, ROOF_REAR, v)
    x = greenhouse_x(f, roof_edge_z(f)) * t * narrow
    z = roof_edge_z(f) + 0.065 * (1 - abs(t) ** 3) - drop
    bow = 0.07 * (1 - v) ** 4 - 0.05 * v ** 4
    return (x, f + bow * (1 - t * t), z)


def windshield_point(t, v):
    base = (0.80 * t, 1.10 + 0.125 * (1 - t * t), 1.115 + 0.04 * (1 - t * t))
    p = lerp3(base, roof_point(0, t * 0.93, 0.006), v)
    bulge = 0.026 * math.sin(math.pi * v)
    return (p[0], p[1] + bulge * 0.6, p[2] + bulge * 0.8)


def side_panel(front, rear, z0=belt_z, z1=window_top, lift=0.0, depth=0.03, columns=1, rows=3, back=True):
    """Slab on the side of the greenhouse. front/rear are (f at bottom, f at top),
    or a function from 0 at the bottom to 1 at the top. z0/z1 may be functions of f.
    `columns` is a count, or the fractions from front to rear."""

    def edge(ends, v):
        return ends(v) if callable(ends) else lerp(ends[0], ends[1], v)

    outer = []
    for across in ([c / columns for c in range(columns + 1)] if isinstance(columns, int) else columns):
        column = []
        for r in range(rows + 1):
            v = r / rows
            f = lerp(edge(front, v), edge(rear, v), across)
            z = lerp(z0(f) if callable(z0) else z0, z1(f) if callable(z1) else z1, v)
            column.append((greenhouse_x(f, z) + lift, f, z))
        outer.append(column)
    if depth == 0:
        return grid(outer)
    return thick(outer, lambda p: (p[0] - depth, p[1], p[2]), back)


def front_window(v):
    """Front edge of the door glass: along the A-pillar, then rounded into the roofline."""
    return lerp(1.01, 0.25, v) - 0.11 * max(0.0, (v - 0.70) / 0.30) ** 2


def quarter_window(v):
    """Rear edge of the last side window: sloped, with rounded corners."""
    rounding = 0.12 * max(0.0, 1 - v / 0.30) ** 2 + 0.05 * max(0.0, (v - 0.85) / 0.15) ** 2
    return lerp(-1.93, -1.77, v) + sweep(v) + rounding


def tail_edge(v):
    """Rear edge of the painted D-pillar, where the tail lamp begins."""
    return lerp(-2.16, -2.06, v) + sweep(v)


def rear_glass_edge(z, x_scale=1.0):
    v = tail_v(z)
    x = lerp(0.70, 0.585, v) * x_scale
    return (x, lerp(-2.325, -2.155, v) + sweep(v) + 0.055 * x_scale ** 2, z)


# --------------------------------------------------------------------------- tail lamps

TAIL_LAMP_LOW, TAIL_LAMP_HIGH = 0.83, 1.56
TAIL_SEAM = (1.135, 1.145)  # A 1 cm black line at the window line.
TAIL_LAMP_INSIDE = (0.3, -1.6, 1.15)  # Lamp faces point away from here.
TAIL_AMBER = (0.930, 1.010)
TAIL_AMBER_ACROSS = (0.14, 0.95)  # 0 is the lamp's front edge, on the side of the car; 1 its inner edge.
TAIL_ACROSS = [0, 0.14, 0.32, 0.46, 0.60, 0.76, 0.95, 1]


def tail_lamp_point(t, z, lift=0.012):
    """One surface for the whole column, so the wide lower lamp flows into the slim one up the pillar."""
    low_z = min(z, 1.12)
    start = s_side(-1.98) + 0.15 * (low_z - TAIL_LAMP_LOW) / 0.317
    low = surface(lerp(start, s_rear(0.655), t), low_z, lift)
    high_z = max(z, TAIL_LOW)
    f = tail_edge(tail_v(high_z))
    outer = (greenhouse_x(f, high_z), f)
    glass = rear_glass_edge(high_z)
    inner = (glass[0] - 0.012, glass[1] - 0.004)
    out = lift - 0.012
    bend = ((outer[0] + inner[0]) / 2 + 0.076, (outer[1] + inner[1]) / 2 - 0.076)
    high = [(1 - t) ** 2 * outer[i] + 2 * t * (1 - t) * bend[i] + t * t * inner[i] + (out, -out)[i] for i in (0, 1)]
    blend = smooth((z - 1.09) / 0.17)
    return (lerp(low[0], high[0], blend), lerp(low[1], high[1], blend), z)


def tail_lamp(z0, z1, t0=0.0, t1=1.0, lift=0.012):
    """The part of the column between two heights and two places across it."""
    zs = [z0] + [z for z in (1.09, 1.18, 1.22, 1.26, 1.36, 1.47) if z0 + 0.004 < z < z1 - 0.004] + [z1]
    across = [t for t in TAIL_ACROSS if t0 <= t <= t1]

    def inward(p):
        return (p[0] - 0.03, p[1] + 0.03, p[2])

    rows = [[tail_lamp_point(t, z, lift) for t in across] for z in zs]
    # Only the outside edges need sides; the parts hide each other's.
    rows = [([inward(row[0])] if t0 == 0 else []) + row + ([inward(row[-1])] if t1 == 1 else []) for row in rows]
    if z0 == TAIL_LAMP_LOW:
        rows.insert(0, [inward(p) for p in rows[0]])
    return grid(rows)


# --------------------------------------------------------------------------- parts

def build_body(collection):
    body = MeshBuilder("Car_Body")
    inside = (0, 0, 0.75)

    # Lower shell, all the way around, with wheel openings.
    columns = []
    for i, (_, f) in enumerate(OUTLINE):
        bottom = SILL_Z
        if abs(OUTLINE[i][0]) > 0.89:
            for axle in AXLES:
                # The first and last arch stations drop straight down to the sill.
                if abs(f - axle) < ARCH_RADIUS * math.cos(_drop) - 1e-6:
                    bottom = max(bottom, WHEEL_RADIUS + math.sqrt(ARCH_RADIUS ** 2 - (f - axle) ** 2))
        zs = [lerp(bottom, MID_Z, (z - SILL_Z) / (MID_Z - SILL_Z)) for z in LOWER_ROWS]
        zs += [MID_Z + (k - 1) * (top_z(f) - MID_Z) for k in UPPER_ROWS]
        columns.append([surface(ARC[i], z) for z in zs])
    loop = columns + [[(-x, f, z) for x, f, z in c] for c in columns[-2:0:-1]]
    shell = grid(loop + loop[:1])
    per_row = len(LOWER_ROWS) + len(UPPER_ROWS) - 1
    body.add(shell, ["Cladding" if i % per_row == 0 else "Paint" for i in range(len(shell[1]))],
             away_from=inside)

    # Hood, with the raised center panel of the era.
    across = [-1, -0.8, -0.56, -0.5, -0.25, 0, 0.25, 0.5, 0.56, 0.8, 1]
    rows = []
    for i in range(HOOD_COLUMNS):
        if i == len(_FRONT):
            continue  # Nearly the same position as the next station; it would leave a crease.
        x, f, z = surface(ARC[i], top_z(OUTLINE[i][1]))
        rise = smooth((2.34 - f) / 0.7)
        bow = 0.125 * smooth((1.75 - f) / 0.64)
        rows.append([(x * t, f + bow * (1 - t * t),
                      z + rise * (0.034 * (1 - t * t) + (0.017 if abs(t) <= 0.5 else 0))) for t in across])
    body.add(grid(rows), "Paint", away_from=(0, 1.6, 0.2))

    # Black cowl, joined to the hood's edge so the driver cannot see under it.
    cowl = [windshield_point(t, 0.05) for t in across]
    body.add(grid([rows[-1], [(x, f - 0.02, z - 0.008) for x, f, z in rows[-1]], [(x, f + 0.004, z) for x, f, z in cowl]]),
             "Trim_Black", away_from=(0, 1.1, 0.5))

    # Roof, roof sides, rear header and spoiler.
    ts = [-1, -0.9, -0.7, -0.35, 0, 0.35, 0.7, 0.9, 1]
    body.add(grid([[roof_point(v, t) for t in ts] for v in ROOF_ROWS]), "Paint", away_from=(0, -0.8, 0.5))
    body.add(side_panel((0.28, ROOF_FRONT), (-1.90, ROOF_REAR), lambda f: window_top(f) - 0.012, roof_edge_z, columns=ROOF_ROWS, rows=1,
                        back=False), "Paint", mirror=True)
    spoiler = []
    for t in (-0.92, -0.7, -0.35, 0, 0.35, 0.7, 0.92):
        x, f, z = roof_point(1, t)
        spoiler.append([(x, f + 0.03, z - 0.003), (x, f - 0.13, z - 0.014), (x, f - 0.135, z - 0.034), (x, f + 0.03, 1.585)])
    body.add(loft(spoiler), "Paint")
    _, f, z = roof_point(1, 0)
    body.add(box((0, f - 0.10, z - 0.050), (0.34, 0.05, 0.018)), "Lamp_Red")

    # Glass.
    wide = [i / 6 - 1 for i in range(13)]
    body.add(grid([[windshield_point(t, v / 4) for t in wide] for v in range(5)]), "Glass_Windshield", away_from=(0, 0, 0.8))
    # Lighter in the front doors; the change hides behind the B-pillar.
    body.add(side_panel((1.08, 0.28), (-0.18, -0.18), lift=-0.012, depth=0, columns=4), "Glass_Tinted", mirror=True, away_from=(0, 0, 1.2))
    body.add(side_panel((-0.18, -0.18), lambda v: lerp(-1.99, -1.80, v) + sweep(v), lift=-0.012, depth=0, columns=5), "Glass_Privacy",
             mirror=True, away_from=(0, 0, 1.2))
    body.add(grid([[(rear_glass_edge(z, abs(t))[0] * (1 if t > 0 else -1 if t < 0 else 0),
                     rear_glass_edge(z, abs(t))[1], z) for t in (-1, -0.66, -0.33, 0, 0.33, 0.66, 1)]
                   for z in (1.14, 1.27, 1.39, 1.50, 1.61)]), "Glass_Privacy", away_from=(0, 0, 1.2))

    # Pillars: painted A and D, blacked-out B and C.
    a_low = [(0.785, 1.155, 1.09), (0.872, 1.10, 1.09), (0.884, 1.065, 1.09), (0.815, 1.09, 1.09)]
    wx, wf, wz = windshield_point(1, 1)
    az = roof_edge_z(ROOF_FRONT) + 0.001
    ax = greenhouse_x(ROOF_FRONT - 0.06, az)
    a_high = [(wx - 0.012, wf + 0.015, wz + 0.004), (ax - 0.008, ROOF_FRONT + 0.015, az),
              (ax, ROOF_FRONT - 0.025, az), (ax - 0.045, ROOF_FRONT - 0.020, az - 0.015)]
    sections = []
    for v in (0, 0.25, 0.5, 0.75, 1):
        swell = math.sin(math.pi * v)  # Follows the curve of the windshield.
        sections.append([(x + dx * swell, f + 0.014 * swell, z + 0.018 * swell)
                         for (x, f, z), dx in zip((lerp3(p, q, v) for p, q in zip(a_low, a_high)), (0, 0.014, 0.020, 0))])
    # The last section sinks into the roof, so the pillar blends in without a step.
    f = ROOF_FRONT - 0.16
    edge, z = greenhouse_x(f, roof_edge_z(f)), roof_edge_z(f)
    sections.append([(wx - 0.012, f, z - 0.004), (edge - 0.012, f, z - 0.004), (edge - 0.003, f - 0.02, z - 0.006), (edge - 0.045, f - 0.01, z - 0.02)])
    body.add(loft(sections), "Paint", mirror=True)
    body.add(side_panel((1.13, 0.37), front_window, lambda f: belt_z(f) - 0.015, lift=-0.010, depth=0.010, rows=8, back=False), "Paint", mirror=True)
    body.add(side_panel((-0.12, -0.13), (-0.24, -0.23), lift=-0.004), "Trim_Black", mirror=True)
    body.add(side_panel((-1.08, -1.07), (-1.18, -1.17), lift=-0.004), "Trim_Black", mirror=True)
    body.add(side_panel(quarter_window, tail_edge, lambda f: belt_z(f) - 0.015, rows=8, back=False), "Paint", mirror=True)

    # Tail lamps: one column from the bumper to the roof, broken only by a thin seam. The amber lens
    # (Signal_*_R) fills the window left in the lower part, so it sits flush.
    amber_low, amber_high = TAIL_AMBER
    for part in (tail_lamp(TAIL_LAMP_LOW, amber_low), tail_lamp(amber_low, amber_high, 0, TAIL_AMBER_ACROSS[0]),
                 tail_lamp(amber_low, amber_high, TAIL_AMBER_ACROSS[1], 1), tail_lamp(amber_high, TAIL_SEAM[0]),
                 tail_lamp(TAIL_SEAM[1], TAIL_LAMP_HIGH)):
        body.add(part, "Lamp_Red", mirror=True, away_from=TAIL_LAMP_INSIDE)
    body.add(tail_lamp(*TAIL_SEAM, lift=0.009), "Seam", mirror=True, away_from=TAIL_LAMP_INSIDE)
    cap = [[tail_lamp_point(t, z) for t in TAIL_ACROSS] + [(rear_glass_edge(z)[0] - 0.02, tail_edge(tail_v(z)) + 0.05, z)]
           for z in (TAIL_LAMP_HIGH, 1.64)]
    body.add(loft(cap), "Paint", mirror=True)
    body.add(patch(s_rear(0.80), s_rear(0.668), 0.846, 0.918, 0.015), "Lamp_Clear", mirror=True)

    # Chrome around the side windows, and a slim rub strip on the doors.
    body.add(side_panel((1.02, 1.00), (-1.80, -1.81), lambda f: belt_z(f) - 0.018, lambda f: belt_z(f) + 0.004, lift=0.006, depth=0.012, columns=7, rows=1, back=False),
             "Chrome", mirror=True)
    body.add(side_panel((0.17, 0.16), (-1.54, -1.54), lambda f: window_top(f) - 0.018, lambda f: window_top(f) + 0.002, lift=0.005, depth=0.02, columns=6, rows=1, back=False),
             "Chrome", mirror=True)
    body.add(side_panel(lambda v: quarter_window(v) + 0.012, lambda v: quarter_window(v) - 0.013,
                        lambda f: belt_z(f) - 0.018, lambda f: window_top(f) + 0.002,
                        lift=0.005, depth=0.02, rows=8, back=False), "Chrome", mirror=True)
    body.add(side_panel(lambda v: front_window(v) + 0.010, lambda v: front_window(v) - 0.012,
                        lambda f: belt_z(f) - 0.018, lambda f: window_top(f) + 0.002,
                        lift=0.005, depth=0.012, rows=8, back=False), "Chrome", mirror=True)
    body.add(strip(0.675, 0.715, 0.955, -0.985, 0.007), "Trim_Black", mirror=True)

    # Door gaps, fuel door and handles.
    for f, low in ((0.985, 0.37), (-0.18, 0.37), (-1.12, 0.72)):
        body.add(patch(s_side(f + 0.005), s_side(f - 0.005), low, 1.105, 0.002, 0.01), "Seam", mirror=True)
    for f in (0.02, -0.92):
        body.add(box((0.941, f, 0.965), (0.026, 0.20, 0.030), 0.008), "Paint", mirror=True)

    # Egg-crate grille, wider at the top: plain bars in a chrome frame, with no emblem.
    grille_low, grille_high = 0.778, 0.980

    def grille(t, z, lift):
        """t runs from -1 to 1 across the opening."""
        x = t * lerp(0.375, 0.415, (z - grille_low) / (grille_high - grille_low))
        return (x, surface(s_front(abs(x)), z, lift)[1], z)

    def grille_bar(t0, z0, t1, z1, half, back, front, steps=1):
        sections = []
        for i in range(steps + 1):
            t, z = lerp(t0, t1, i / steps), lerp(z0, z1, i / steps)
            dx, dz = (half, 0) if t0 == t1 else (0, half)
            (x, f0, _), f1 = grille(t, z, back), grille(t, z, front)[1]
            sections.append([(x - dx, f0, z - dz), (x - dx, f1, z - dz), (x + dx, f1, z + dz), (x + dx, f0, z + dz)])
        body.add(loft(sections), "Grille_Gray")

    body.add(grid([[grille(t / 2, z, 0.009) for t in range(-2, 3)] for z in (grille_low, grille_high)]), "Seam",
             away_from=(0, 1.5, 0.8))
    for i in range(-4, 5):
        grille_bar(i / 5, grille_low, i / 5, grille_high, 0.0035, -0.004, 0.016)
    for i in range(1, 5):
        z = lerp(grille_low, grille_high, i / 5)
        grille_bar(-1, z, 1, z, 0.0045, -0.004, 0.020, 4)
    outline = []
    middle = (grille_low + grille_high) / 2
    for cx, cz, start in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
        for step in range(4):
            a = math.radians(start + step * 30)
            outline.append((cx * 0.875 + 0.125 * math.cos(a), middle + cz * 0.065 + 0.045 * math.sin(a), a))
        if cx == cz:  # Extra points along the top and bottom, to follow the curve of the nose.
            outline += [(cx * t, middle + cz * 0.110, math.radians(cz * 90)) for t in (0.45, 0, -0.45)]
    frame = []
    for t, z, a in outline:
        ring = []
        for grow, lift in ((-0.006, -0.02), (-0.006, 0.024), (0.013, 0.026), (0.013, -0.03)):
            x, f, _ = grille(t, z, lift)
            ring.append((x + grow * math.cos(a), f, z + grow * math.sin(a)))
        frame.append(ring)
    body.add(grid(frame + frame[:1], close=True), "Chrome")

    # Headlights: one smoked housing wrapped around each corner, with two round lamps set into it.
    # The amber side marker (Signal_*_F) forms its outer end.
    body.add(patch(s_front(LAMP_INNER), s_side(LAMP_OUTER), LAMP_LOW, lamp_top, 0.008), "Cladding", mirror=True)
    for x, z, radius in ((0.572, 0.866, 0.050), (0.700, 0.888, 0.071)):
        lamp(body, x, z, radius, 0.014, 0.014, "Chrome", radius * 0.94)
        lamp(body, x, z, radius * 0.80, 0.014, 0.018, "Headlight", radius * 0.5)
    body.add(patch(s_front(0.590), s_front(0.650), 0.774, 0.806, 0.014), "Lamp_Clear", mirror=True)

    # Bumpers: slim intakes, fog lamps, skid plates, reflectors and blank plates.
    body.add(patch(0, s_front(0.42), 0.605, 0.670, 0.003), "Seam", mirror=True)
    body.add(patch(s_front(0.53), s_front(0.80), 0.610, 0.650, 0.003), "Seam", mirror=True)
    body.add(patch(0, s_front(0.41), 0.634, 0.641, 0.006), "Cladding", mirror=True)
    lamp(body, 0.62, 0.415, 0.044, 0.006, 0.004, "Trim_Black", 0.044)
    lamp(body, 0.62, 0.415, 0.032, 0.006, 0.008, "Headlight", 0.032)
    body.add(patch(0, s_front(0.40), 0.333, 0.368, 0.006), "Alloy", mirror=True)
    body.add(patch(s_rear(0.55), ARC[-1], 0.333, 0.362, 0.006), "Alloy", mirror=True)
    body.add(patch(s_side(-2.14), s_rear(0.58), 0.620, 0.690, 0.004), "Lamp_Red", mirror=True)
    body.add(patch(0, s_front(0.155), 0.475, 0.580, 0.008), "Plate_Blank", mirror=True)
    body.add(patch(s_rear(0.40), ARC[-1], 0.785, 0.965, 0.003), "Trim_Black", mirror=True)
    body.add(patch(s_rear(0.155), ARC[-1], 0.805, 0.930, 0.007), "Plate_Blank", mirror=True)
    body.add(patch(s_rear(0.43), ARC[-1], 0.975, 1.008, 0.020), "Chrome", mirror=True)

    # Gray wheel-arch flares.
    for axle in AXLES:
        flare = []
        for a in ARCH_ANGLES:
            section = []
            for radius, lift in ((ARCH_RADIUS - 0.004, -0.03), (ARCH_RADIUS - 0.004, 0.012), (ARCH_RADIUS + 0.064, 0.010), (ARCH_RADIUS + 0.074, -0.012)):
                f, z = axle + radius * math.cos(a), max(SILL_Z, WHEEL_RADIUS + radius * math.sin(a))
                x = surface(s_side(f), z)[0]
                section.append((x + lift, f, z))
            flare.append(section)
        body.add(grid(flare), "Cladding", mirror=True, away_from=(0, axle, 0.6))

    # Floor pan and wheel-well liners.
    body.add(box((0, 0, 0.32), (1.72, 1.96, 0.05)), "Trim_Black")
    body.add(box((0, 0, 0.32), (1.0, 4.3, 0.05)), "Trim_Black")
    for axle in AXLES:
        # Front wells leave room to steer; rear wells stay shallow so the back seat is hidden.
        wall = 0.49 if axle > 0 else 0.665
        arc = [(axle + (ARCH_RADIUS + 0.004) * math.cos(a), WHEEL_RADIUS + (ARCH_RADIUS + 0.004) * math.sin(a))
               for a in ARCH_ANGLES]
        outer = [(surface(s_side(f), z)[0] - 0.012, f, z) for f, z in arc]
        inner = [(wall, f, z) for f, z in arc]
        body.add(grid([outer, inner]), "Trim_Black", mirror=True, away_from=(0.7, axle, WHEEL_RADIUS))
        points = inner + [(wall, axle, SILL_Z)]
        n = len(inner)
        body.add((points, [(i, i + 1, n) for i in range(n - 1)]), "Trim_Black", mirror=True, away_from=(0.0, axle, 0.5))

    # Silver running boards along the rocker panels.
    path = [(0.79, 0.91, 0.312), (0.90, 0.81, 0.315), (0.90, -0.81, 0.315), (0.79, -0.91, 0.312)]
    rings = []
    for i, p in enumerate(path):
        along = (Vector(path[min(i + 1, 3)]) - Vector(path[max(i - 1, 0)])).normalized()
        side = along.cross(Vector((0, 0, 1))).normalized()
        rings.append([tuple(Vector(p) + side * 0.040 * math.cos(a) + Vector((0, 0, 0.034 * math.sin(a))))
                      for a in (k * math.tau / 10 for k in range(10))])
    body.add(loft(rings), "Alloy", mirror=True)

    # Curved roof rails; their tops set the overall height.
    rail = []
    for i in range(11):
        u = i / 5 - 1
        f = -0.80 - math.sin(u * math.pi / 2)
        rail.append((greenhouse_x(f, roof_edge_z(f)) * 0.90, f, roof_edge_z(f) + lerp(0.020, 0.0925, 1 - math.sin(abs(u) * math.pi / 2) ** 6)))
    body.add(bar(rail, 0.036, 0.025), "Trim_Black", mirror=True)
    body.add(box((rail[5][0], -0.8, 1.768), (0.028, 0.06, 0.07)), "Trim_Black", mirror=True)

    # Wipers resting at the base of the windshield.
    for t0, t1 in ((-0.05, 0.62), (-0.72, -0.08)):
        ends = [windshield_point(t0, 0.03), windshield_point((t0 + t1) / 2, 0.06), windshield_point(t1, 0.07)]
        body.add(loft([[(x, f + 0.004, z - 0.004), (x, f + 0.016, z + 0.004), (x, f + 0.006, z + 0.014)] for x, f, z in ends]),
                 "Trim_Black")

    ends = [rear_glass_edge(1.175, 0.05), rear_glass_edge(1.19, 0.32), rear_glass_edge(1.195, 0.62)]
    body.add(loft([[(x, f - 0.004, z - 0.008), (x, f - 0.020, z), (x, f - 0.004, z + 0.008)] for x, f, z in ends]), "Trim_Black")

    # The quoted 1.9 m width leaves out mirrors, so measure before adding them.
    width = 2 * max(abs(v.co.x) for v in body.bm.verts)
    body.lift = CABIN_LIFT
    body.add(loft([[(0.86, 0.90, 1.075), (0.86, 0.80, 1.075), (0.86, 0.80, 1.115), (0.86, 0.90, 1.115)],
                   [(0.96, 0.87, 1.095), (0.96, 0.80, 1.095), (0.96, 0.80, 1.135), (0.96, 0.87, 1.135)]]),
             "Trim_Black", mirror=True)
    body.add(loft([[(x, 0.795, lerp(1.165, z0, 0.97)), (x, 0.795, z1 - 0.004), (x, front, z1 - 0.02), (x, front, z0 + 0.03)]
                   for x, front, z0, z1 in ((0.925, 0.87, 1.10, 1.225), (0.955, 0.91, 1.09, 1.245),
                                            (1.075, 0.90, 1.09, 1.245), (1.115, 0.845, 1.11, 1.225))]), "Paint", mirror=True)
    body.add(box((1.018, 0.793, 1.168), (0.155, 0.008, 0.120)), "Chrome", mirror=True)
    return body.finish(collection), width


def build_interior(collection):
    cabin = MeshBuilder("Cockpit_Interior")
    black, charcoal, accent = "Interior_Black", "Interior_Charcoal", "Interior_Accent"
    driver_x, wheel_f, wheel_z = STEERING_PIVOT
    wheel_z -= CABIN_LIFT
    cabin.lift = CABIN_LIFT
    fittings = MeshBuilder("Cabin_Fittings")
    fittings.lift = CABIN_LIFT

    # Dashboard cowl. Its top stays below the driver's line of sight to the hood.
    sections = []
    for i in range(-4, 5):
        t = i / 4
        nose = 0.985 + 0.115 * (1 - t * t)
        sections.append([(0.825 * t, f, z) for f, z in (
            (nose, 1.058), (0.92, 1.088), (0.81, 1.080), (0.755, 1.040), (0.750, 0.985),
            (0.775, 0.860), (0.830, 0.700), (1.000, 0.600))])
    dash = loft(sections)
    cabin.add(dash, ["Tan" if i < 64 and i % 8 in (5, 6) else black for i in range(len(dash[1]))])
    # Warm wood strip on the passenger side.
    cabin.add(box((-0.495, 0.764, 0.905), (0.57, 0.022, 0.036), 0.004), "Wood")

    # Firewall and cowl: closes the gap between the dash and the base of the windshield.
    ts = [i / 4 for i in range(-4, 5)]
    edge = [windshield_point(t, 0.03) for t in ts]
    cabin.add(grid([[(x, f - 0.20, 1.050) for x, f, z in edge], [(x, f - 0.004, z - cabin.lift) for x, f, z in edge],
                    [(x, f - 0.004, 0.30) for x, f, z in edge]]), black, away_from=(0, 1.6, 0.8))

    # Instrument hood with two round gauges.
    hood = []
    for t in (-1, -0.75, 0, 0.75, 1):
        rise = 0.062 * (1 - t ** 4)
        hood.append([(driver_x + 0.19 * t, 0.735, 1.070 + rise), (driver_x + 0.19 * t, 0.90, 1.075 + rise * 0.6),
                     (driver_x + 0.19 * t, 0.90, 1.04), (driver_x + 0.19 * t, 0.755, 1.052 + rise)])
    cabin.add(loft(hood), black)
    for dx, needle in ((0.078, 2.3), (-0.078, 0.9)):
        x = driver_x + dx
        cabin.add(rod((x, 0.77, 1.040), (x, 0.745, 1.046), 0.066, 14), accent)
        cabin.add(rod((x, 0.77, 1.040), (x, 0.742, 1.0465), 0.060, 14), "Screen")
        tip = (x + 0.05 * math.cos(needle), 0.738, 1.047 + 0.05 * math.sin(needle))
        cabin.add(rod((x, 0.738, 1.047), tip, 0.0028, 4), "Needle")

    # Raised pop-up housing for Dash_GPS_Screen.
    gx, gf, gz = GPS_CENTER
    gz -= CABIN_LIFT
    cabin.add(loft([[(gx - w, f0, z), (gx + w, f0, z), (gx + w * 0.9, f1, z), (gx - w * 0.9, f1, z)]
                    for w, f0, f1, z in ((0.150, 0.800, 0.960, 1.060), (0.146, 0.806, 0.950, 1.094))]), charcoal)
    cabin.add(box((gx, gf + 0.014, gz), (GPS_SIZE[0] + 0.026, 0.024, GPS_SIZE[1] + 0.024), 0.005, tilt=GPS_TILT), "Screen")

    # Twin center vents around the hazard button, and one vent at each end.
    def vent(x, z, width, height, slats):
        cabin.add(box((x, 0.762, z), (width, 0.034, height)), charcoal)
        cabin.add(box((x, 0.7435, z), (width - 0.016, 0.005, height - 0.016)), "Screen")
        for i in range(slats):
            dz = ((i + 0.5) / slats - 0.5) * (height - 0.016)
            cabin.add(box((x, 0.739, z + dz), (width - 0.016, 0.008, 0.005), tilt=0.3), "Cladding")

    for side in (1, -1):
        vent(side * 0.098, 0.985, 0.136, 0.088, 4)
        cabin.add(box((side * 0.098, 0.732, 0.985), (0.046, 0.010, 0.012)), accent)
        vent(side * 0.72, 0.985, 0.110, 0.075, 3)
    cabin.add(box((0, 0.760, 0.985), (0.060, 0.030, 0.088)), charcoal)
    cabin.add(box((0, 0.744, 1.003), (0.040, 0.010, 0.032), 0.003), "Screen")
    cabin.add(loft([[(-0.013, f, 0.993), (0.013, f, 0.993), (0, f, 1.015)] for f in (0.742, 0.736)]), "Lamp_Red")

    # Center stack: radio display, round knobs, keypad, climate dials and console. No lettering.
    stack = ((0.122, 0.735, 0.925), (0.124, 0.705, 0.800), (0.122, 0.625, 0.640), (0.120, 0.560, 0.560))
    cabin.add(loft([[(-w, f, z), (w, f, z), (w, f + 0.12, z), (-w, f + 0.12, z)] for w, f, z in stack]), charcoal)

    def on_stack(z):
        return table([(z, f) for _, f, z in reversed(stack)], z)

    cabin.add(box((0, on_stack(0.872) - 0.002, 0.872), (0.092, 0.016, 0.058), tilt=-0.23), "Screen")
    cabin.add(box((0, on_stack(0.876) - 0.010, 0.876), (0.066, 0.006, 0.034), tilt=-0.23), "Radio_Display")
    for x, z, radius in ((-0.082, 0.880, 0.019), (0.082, 0.880, 0.019), (-0.045, 0.700, 0.015), (0.045, 0.700, 0.015)):
        f = on_stack(z)
        cabin.add(rod((x, f + 0.01, z), (x, f - 0.022, z + 0.006), radius, 10, radius * 0.9), accent)
    for z in (0.838, 0.820, 0.802):
        for x in (0.064, 0.082, 0.100):
            cabin.add(box((x, on_stack(z) - 0.002, z), (0.015, 0.010, 0.013), tilt=-0.23), black)
    cabin.add(box((0, on_stack(0.780) - 0.001, 0.780), (0.110, 0.008, 0.008), tilt=-0.45), "Screen")
    for side in (1, -1):
        cabin.add(loft([[(side * (w + 0.001), f - 0.004, z), (side * (w + 0.014), f + 0.004, z), (side * (w + 0.014), f + 0.12, z), (side * (w + 0.001), f + 0.12, z)]
                        for w, f, z in stack]), "Tan")
    cabin.add(box((0, 0.05, 0.47), (0.235, 1.15, 0.28), 0.02), black)
    cabin.add(box((0, -0.25, 0.645), (0.200, 0.42, 0.085), 0.02), charcoal)
    cabin.add(rod((0, 0.40, 0.60), (0, 0.385, 0.72), 0.011, 8), accent)
    cabin.add(box((0, 0.383, 0.735), (0.045, 0.055, 0.060), 0.012), black)

    # Steering column and stalks; the wheel itself is a separate object.
    ahead = (0, math.cos(STEERING_TILT), -math.sin(STEERING_TILT))

    def on_column(distance):
        return (driver_x, wheel_f + ahead[1] * distance, wheel_z + ahead[2] * distance)

    cabin.add(rod(on_column(0.045), on_column(0.30), 0.048, 10, 0.060), charcoal)
    for side in (1, -1):
        x, f, z = on_column(0.085)
        cabin.add(rod((x + side * 0.03, f, z), (x + side * 0.185, f - 0.015, z + 0.02), 0.008, 6), black)

    # Pedals.
    cabin.add(box((driver_x - 0.13, 0.86, 0.45), (0.055, 0.02, 0.15), tilt=-0.45), accent)
    cabin.add(box((driver_x + 0.0, 0.84, 0.50), (0.110, 0.02, 0.065), tilt=-0.45), accent)

    # Front seats and a simple second row.
    def seat(into, x, f, width):
        into.add(box((x, f, 0.535), (width, 0.52, 0.15), 0.035, tilt=0.06), "Seat")
        into.add(box((x, f, 0.415), (width * 0.85, 0.44, 0.12)), black)
        into.add(box((x, f - 0.325, 0.865), (width * 0.96, 0.13, 0.62), 0.04, tilt=0.20), "Seat")

    for side in (1, -1):
        seat(fittings, side * driver_x, -0.17, 0.50)
        for edge in (1, -1):
            fittings.add(box((side * driver_x + edge * 0.200, -0.445, 0.86), (0.065, 0.12, 0.46), 0.025, tilt=0.20), "Seat")
        fittings.add(box((side * driver_x, -0.585, 1.265), (0.27, 0.095, 0.165), 0.03, tilt=0.15), "Seat")
        fittings.add(box((side * driver_x, -0.570, 1.170), (0.14, 0.02, 0.08), tilt=0.15), accent)
        cabin.add(box((side * 0.42, -1.555, 1.245), (0.25, 0.085, 0.14), 0.03, tilt=0.15), "Seat")
    seat(cabin, 0, -1.13, 1.30)

    # Floor, cargo floor, door trim and tailgate trim hide the painted shell.
    cabin.add(box((0, 0, 0.33), (1.70, 2.03, 0.03)), charcoal)
    cabin.add(box((0, -1.62, 0.800), (1.58, 1.02, 0.03)), charcoal)
    cabin.add(box((0, -1.13, 0.56), (1.60, 0.03, 0.48)), charcoal)
    cabin.lift = 0.0  # Everything below follows the body instead.
    fs = (1.0, 0.5, 0.0, -0.5, -1.0, -1.5, -1.95, -2.10)
    trim = []
    for f in fs:
        belt = belt_z(f)
        edge = greenhouse_x(f, belt)
        low = 0.38 if f > -1.01 else 0.85
        trim.append([(edge - 0.050, f, low), (edge - 0.050, f, 0.86), (edge - 0.062, f, belt - 0.11), (edge - 0.028, f, belt + 0.008),
                     (edge - 0.004, f, belt + 0.006), (edge - 0.004, f, low)])
    panels = loft(trim)
    cabin.add(panels, ["Tan" if i < 24 and i % 6 == 0 else black for i in range(len(panels[1]))], mirror=True)
    for f in (0.42, -0.62):
        cabin.add(box((0.795, f - 0.05, 0.86), (0.085, 0.46, 0.05), 0.012), charcoal, mirror=True)
        cabin.add(box((0.812, f + 0.17, 1.025), (0.018, 0.11, 0.022)), accent, mirror=True)
    cabin.add(box((0, -2.255, 1.000), (1.36, 0.03, 0.29)), black)

    # Matte-black pillar covers and headliner, just inside the painted parts.
    wx, wf, wz = windshield_point(1, 1)
    a_low = [(0.764, 1.135, 1.09), (0.862, 1.085, 1.09), (0.868, 1.045, 1.09), (0.805, 1.075, 1.09)]
    a_high = [(wx - 0.034, wf - 0.002, wz - 0.004), (wx + 0.034, ROOF_FRONT - 0.03, wz - 0.016),
              (wx + 0.034, ROOF_FRONT - 0.055, wz - 0.020), (wx - 0.022, ROOF_FRONT - 0.045, wz - 0.028)]
    middle = [lerp3(p, q, 0.5) for p, q in zip(a_low, a_high)]
    middle = [(x + (0.012 if i in (1, 2) else 0.0), f + 0.004, z + 0.004) for i, (x, f, z) in enumerate(middle)]
    cabin.add(loft([a_low, middle, a_high]), black, mirror=True)
    cabin.add(side_panel((1.10, 0.34), lambda v: front_window(v) - 0.004, z1=lambda f: window_top(f) + 0.01, lift=-0.024, depth=0,
                         rows=8), black, mirror=True, away_from=(2, 0.7, 1.4))
    for front, rear in (((-0.105, -0.115), (-0.255, -0.245)), ((-1.065, -1.055), (-1.195, -1.185)), (lambda v: lerp(-1.79, -1.75, v) + sweep(v), lambda v: lerp(-2.13, -2.03, v) + sweep(v))):
        cabin.add(side_panel(front, rear, z1=lambda f: window_top(f) + 0.01, lift=-0.036, depth=0.022, back=False), black, mirror=True)
    cabin.add(side_panel((0.24, 0.21), (-1.87, -1.87), lambda f: window_top(f) - 0.025,
                         lambda f: roof_edge_z(f) - 0.027, lift=-0.032, depth=0.02, columns=8, rows=1, back=False), black, mirror=True)
    ts = [-1, -0.7, -0.35, 0, 0.35, 0.7, 1]
    cabin.add(grid([[roof_point(v / 6, t, 0.030, 0.955) for t in ts] for v in range(7)]), black, away_from=(0, -0.8, 3))
    fittings.lift = 0.0
    for side in (1, -1):
        fittings.add(box((side * 0.33, 0.205, 1.706), (0.34, 0.12, 0.014), tilt=0.12), charcoal)

    # Covers behind the tail lamps and above the tailgate glass.
    corner = []
    for z in (1.14, 1.32, 1.47, 1.60):
        f = tail_edge(tail_v(z))
        x, glass_f, _ = rear_glass_edge(z)
        corner.append([(greenhouse_x(f, z) - 0.045, f + 0.07, z), (x - 0.030, f + 0.056, z), (x - 0.026, glass_f + 0.004, z)])
    cabin.add(grid(corner), black, mirror=True, away_from=(1.0, -2.3, 1.3))
    header = [roof_point(1, t / 4, 0.028, 0.93) for t in range(-4, 5)]
    cabin.add(grid([[(x, f + 0.045, z) for x, f, z in header], [(x, f + 0.045, 1.575) for x, f, z in header],
                    [(x, f - 0.02, 1.575) for x, f, z in header]]), black, away_from=(0, -2.4, 1.7))

    # Rear-view mirror.
    cabin.add(rod((0, 0.43, 1.690), (0, 0.415, 1.640), 0.010, 6), black)
    cabin.add(box((0, 0.41, 1.625), (0.235, 0.030, 0.062), 0.010), black)
    cabin.add(box((0, 0.393, 1.625), (0.215, 0.004, 0.046)), accent)
    cockpit = cabin.finish(collection)
    extras = fittings.finish(collection)
    extras.parent = cockpit
    return cockpit, extras


def build_gps_screen(collection, cockpit):
    """One upright quad with its own material and 0-1 UVs, ready for a canvas texture."""
    w, h = GPS_SIZE[0] / 2, GPS_SIZE[1] / 2
    mesh = bpy.data.meshes.new("Dash_GPS_Screen_Mesh")
    # The driver looks forward, so the image's left edge is on the car's left (+x).
    mesh.from_pydata([to_blender(p) for p in ((w, 0, -h), (-w, 0, -h), (-w, 0, h), (w, 0, h))], [], [(3, 2, 1, 0)])
    if mesh.polygons[0].normal.y < 0:  # Must face the driver, toward the rear (+Y).
        mesh.flip_normals()
    corners = {0: (0, 0), 1: (1, 0), 2: (1, 1), 3: (0, 1)}
    layer = mesh.uv_layers.new(name="UVMap")
    for loop in mesh.loops:
        layer.data[loop.index].uv = corners[loop.vertex_index]
    mesh.materials.append(get_material("GPS_Screen"))
    screen = bpy.data.objects.new("Dash_GPS_Screen", mesh)
    screen.location = to_blender(GPS_CENTER)
    screen.rotation_euler.x = -GPS_TILT  # Same tilt as the housing, in Blender's mirrored f axis.
    screen.parent = cockpit
    collection.objects.link(screen)
    return screen


def decal_image(width=512, height=170):
    """Black lettering on yellow, drawn from Blender's built-in font."""
    curve = bpy.data.curves.new("decal_text", "FONT")
    curve.body, curve.offset = DECAL_TEXT, 0.018  # The offset makes it bold.
    text = bpy.data.objects.new("decal_text", curve)
    mesh = text.to_mesh()
    mesh.calc_loop_triangles()
    points = np.array([v.co[:2] for v in mesh.vertices])
    triangles = [tuple(t.vertices) for t in mesh.loop_triangles]
    text.to_mesh_clear()
    bpy.data.objects.remove(text)
    bpy.data.curves.remove(curve)

    # Fit the text inside the border, then fill its triangles at twice the final size.
    low, high = points.min(axis=0), points.max(axis=0)
    box_size, margin = np.array((width, height)) * 2, np.array((0.055, 0.25))
    points = ((points - low) / (high - low) * (1 - 2 * margin) + margin) * box_size
    ys, xs = np.mgrid[0:height * 2, 0:width * 2] + 0.5
    ink = np.zeros(xs.shape, dtype=bool)
    for a, b, c in triangles:
        sides = [(q[0] - p[0]) * (ys - p[1]) - (q[1] - p[1]) * (xs - p[0])
                 for p, q in ((points[a], points[b]), (points[b], points[c]), (points[c], points[a]))]
        ink |= np.all([s >= 0 for s in sides], axis=0) | np.all([s <= 0 for s in sides], axis=0)
    edge = np.minimum(np.minimum(xs, width * 2 - xs), np.minimum(ys, height * 2 - ys))
    ink |= (edge > 10) & (edge < 18)
    cover = ink.reshape(height, 2, width, 2).mean(axis=(1, 3))[..., None]

    pixels = np.ones((height, width, 4), dtype=np.float32)
    pixels[..., :3] = np.array((1.0, 0.84, 0.05)) * (1 - cover) + 0.03 * cover
    old = bpy.data.images.get("Student_Driver_Decal")
    if old:
        bpy.data.images.remove(old)
    image = bpy.data.images.new("Student_Driver_Decal", width, height)
    image.pixels.foreach_set(pixels.ravel())
    image.update()
    image.pack()
    return image


def build_decal(collection, body):
    """A sticker that hugs the left rear quarter panel, reading from front to rear."""
    front, rear = (s_side(f) for f in DECAL_SPAN)
    across = [front] + [s for s in ARC if front + 0.004 < s < rear - 0.004] + [rear]
    mid = (DECAL_Z[0] + DECAL_Z[1]) / 2
    crease = MID_Z + 0.35 * (top_z(sum(DECAL_SPAN) / 2) - MID_Z)  # Matches the body's own row.
    zs = [DECAL_Z[0], crease if DECAL_Z[0] < crease < DECAL_Z[1] else mid, DECAL_Z[1]]
    points, faces = grid([[surface(s, z, 0.004) for z in zs] for s in across])
    uvs = [((s - front) / (rear - front), (z - zs[0]) / (zs[-1] - zs[0])) for s in across for z in zs]

    mesh = bpy.data.meshes.new(DECAL_NAME + "_Mesh")
    mesh.from_pydata([to_blender(p) for p in points], [], faces)
    if sum(p.normal.x for p in mesh.polygons) < 0:
        mesh.flip_normals()
    layer = mesh.uv_layers.new(name="UVMap")
    for loop in mesh.loops:
        layer.data[loop.index].uv = uvs[loop.vertex_index]
    material = get_material("Decal_Yellow")
    nodes = material.node_tree.nodes
    texture = nodes.get("Decal") or nodes.new("ShaderNodeTexImage")
    texture.name, texture.image = "Decal", decal_image()
    shader = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
    material.node_tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
    mesh.materials.append(material)
    decal = bpy.data.objects.new(DECAL_NAME, mesh)
    decal.parent = body
    collection.objects.link(decal)
    return decal


def build_mascot(collection, cockpit):
    """An original green fuzzball in a propeller cap, turned to face the driver."""
    mascot = MeshBuilder("Dash_Mascot")
    turn = Matrix.Rotation(math.atan2(DRIVER_EYE[0] - MASCOT_BASE[0], MASCOT_BASE[1] - DRIVER_EYE[1]), 3, "Z")

    def add(part, color):
        points, faces = part
        mascot.add(([tuple(turn @ Vector(p)) for p in points], faces), "Mascot_" + color if color != "Screen" else color)

    add(ball((0, 0, 0.044), (0.040, 0.034, 0.036), 10, 6), "Green")
    for side in (1, -1):
        add(ball((side * 0.019, -0.030, 0.009), (0.012, 0.017, 0.010), 6, 4), "Green")
        add(ball((side * 0.041, -0.006, 0.040 + side * 0.012), (0.012, 0.009, 0.020), 6, 4), "Green")
    # Mismatched eyes that look in different directions.
    for x, z, size, dx, dz in ((0.017, 0.056, 0.0125, -0.003, -0.003), (-0.017, 0.060, 0.0165, 0.004, 0.004)):
        add(ball((x, -0.026, z), (size, size * 0.7, size), 8, 5), "White")
        add(ball((x + dx, -0.026 - size * 0.62, z + dz), (size * 0.42, 0.003, size * 0.55), 6, 4), "Screen")
    add(ball((0.002, -0.034, 0.036), (0.013, 0.008, 0.0055), 8, 4), "Orange")
    # Cap with a blue dome, orange brim and gray propeller.
    add(ball((0, 0.002, 0.078), (0.018, 0.018, 0.015), 8, 4), "Blue")
    add(rod((0, 0.001, 0.0745), (0, 0.001, 0.0785), 0.021, 8), "Orange")
    add(rod((0, 0.002, 0.090), (0, 0.002, 0.101), 0.002, 4), "Screen")
    for side in (1, -1):
        add(loft([[(side * x, 0.002 - w, 0.100 + side * 0.001), (side * x, 0.002 + w, 0.100 - side * 0.001), (side * x, 0.002, 0.103)]
                  for x, w in ((0, 0.002), (0.012, 0.005), (0.024, 0.004))]), "White")
    figure = mascot.finish(collection, MASCOT_BASE)
    figure.parent = cockpit
    return figure


def build_steering_wheel(collection):
    """Modeled flat around its own origin, then tilted. Column axis: local -Y, or +Z in Three.js."""
    wheel = MeshBuilder("Steering_Wheel")
    segments, sides, tube = 32, 6, 0.0165
    major = STEERING_RADIUS - tube
    rings = []
    for i in range(segments + 1):
        a = (i % segments) * math.tau / segments
        ring = []
        for j in range(sides):
            b = j * math.tau / sides
            r = major + tube * math.cos(b)
            ring.append((r * math.cos(a), tube * 1.1 * math.sin(b), r * math.sin(a)))
        rings.append(ring)
    wheel.add(grid(rings, close=True), "Tan")
    # Positive f is ahead of the wheel, away from the driver, so the pad sits at negative f.
    for angle in (math.radians(8), math.radians(172), math.radians(235), math.radians(305)):
        along = Vector((math.cos(angle), 0, math.sin(angle)))
        across = Vector((-math.sin(angle), 0, math.cos(angle)))
        sections = []
        for r, width, f in ((0.04, 0.052, 0.012), (0.11, 0.036, 0.008), (major, 0.026, 0.0)):
            c = along * r + Vector((0, f, 0))
            sections.append([tuple(c + across * sx * width / 2 + Vector((0, sf * 0.008, 0)))
                             for sx, sf in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
        wheel.add(loft(sections), "Interior_Charcoal")
    wheel.add(box((0, 0.004, -0.008), (0.165, 0.044, 0.125), 0.016), "Interior_Charcoal")
    wheel.add(rod((0, 0.02, 0), (0, 0.06, 0), 0.040, 12), "Interior_Black")
    for side in (1, -1):
        wheel.add(box((side * 0.112, -0.004, 0.014), (0.034, 0.012, 0.022)), "Interior_Accent")
    return wheel.finish(collection, STEERING_PIVOT, STEERING_TILT)


def build_wheel(collection, name, side, front):
    """Tire and 5-spoke alloy rim, modeled around the axle center. `side` is +1 for left."""
    wheel = MeshBuilder(name)
    w, r = WHEEL_WIDTH / 2, WHEEL_RADIUS
    half = [(w - 0.012, 0.236), (w, 0.285), (w - 0.008, 0.345), (w - 0.036, r)]
    wheel.add(lathe(half + [(-x, y) for x, y in half[::-1]], 28), "Tire")

    def out(points_faces):
        points, faces = points_faces
        return [(x * side, f, z) for x, f, z in points], faces

    # Rim barrel with an outer lip, around a dark brake disc.
    wheel.add(out(lathe([(w - 0.004, 0.247), (w + 0.002, 0.236), (-w + 0.02, 0.212), (-w + 0.015, 0.240)], 24)), "Alloy")
    wheel.add(out(rod((-0.030, 0, 0), (-0.008, 0, 0), 0.160, 10)), "Tire")
    wheel.add(out(rod((-0.02, 0, 0), (0.086, 0, 0), 0.070, 10, 0.060)), "Alloy")
    wheel.add(out(rod((0.08, 0, 0), (0.094, 0, 0), 0.030, 8, 0.026)), "Alloy")
    # Twelve slim spokes in six loose pairs.
    for i in range(12):
        a = math.pi / 2 + (i // 2) * math.tau / 6 + (0.215 if i % 2 else -0.215)
        along, across = Vector((0, math.cos(a), math.sin(a))), Vector((0, -math.sin(a), math.cos(a)))
        sections = []
        for radius, width, face in ((0.050, 0.024, 0.082), (0.150, 0.027, 0.098), (0.230, 0.036, 0.104)):
            c = along * radius
            sections.append([tuple(c + across * k * width / 2 + Vector((x, 0, 0)))
                             for k, x in ((1, face - 0.03), (0.8, face), (-0.8, face), (-1, face - 0.03))])
        # The backs are open: the brake disc and rim hide them.
        wheel.add(out(grid(sections)), "Alloy", away_from=tuple(along * 0.15))
    return wheel.finish(collection, (side * TRACK / 2, AXLES[0] if front else AXLES[1], WHEEL_RADIUS))


def build_signal(collection, name, side, front):
    lens = MeshBuilder(name)
    if front:
        # The outer corner lens shows from the side; the small inner one shows from ahead.
        parts = [patch(s_front(0.79), s_side(LAMP_OUTER) - 0.006, LAMP_LOW + 0.006, lambda s: lamp_top(s) - 0.008, 0.014),
                 patch(s_front(0.490), s_front(0.580), 0.774, 0.806, 0.014)]
    else:
        parts = [tail_lamp(*TAIL_AMBER, *TAIL_AMBER_ACROSS)]
    parts = [([(x * side, f, z) for x, f, z in points], faces) for points, faces in parts]
    points = [p for part in parts for p in part[0]]
    origin = tuple((min(p[i] for p in points) + max(p[i] for p in points)) / 2 for i in range(3))
    inside = None if front else tuple(p * s - o for p, s, o in zip(TAIL_LAMP_INSIDE, (side, 1, 1), origin))
    for points, faces in parts:
        lens.add(([tuple(p[i] - origin[i] for i in range(3)) for p in points], faces), "Signal_Amber", away_from=inside)
    return lens.finish(collection, origin)


# --------------------------------------------------------------------------- checks and export

def validate(objects, children, decal, body_width):
    """Raises if the model breaks the contract the game relies on. Returns a summary."""
    problems = []

    def check(label, actual, expected, tolerance):
        if abs(actual - expected) > tolerance:
            problems.append(f"{label} is {actual:.4f}, expected {expected:.4f}")

    if [o.name for o in objects] != OBJECT_NAMES:
        problems.append(f"object names are {[o.name for o in objects]}")
    bpy.context.view_layer.update()
    corners = {o.name: [o.matrix_world @ v.co for v in o.data.vertices] for o in objects}
    everything = [p for points in corners.values() for p in points]
    low = [min(p[i] for p in everything) for i in range(3)]
    high = [max(p[i] for p in everything) for i in range(3)]
    check("length", high[1] - low[1], LENGTH, 0.01)
    check("length center", (high[1] + low[1]) / 2, 0, 0.005)
    check("width without mirrors", body_width, WIDTH, 0.01)
    check("side-to-side center", (high[0] + low[0]) / 2, 0, 0.001)
    check("height", high[2], HEIGHT, 0.005)

    by_name = dict(zip(OBJECT_NAMES, objects))
    for name, x, f in (("Wheel_FL", 1, 1), ("Wheel_FR", -1, 1), ("Wheel_RL", 1, -1), ("Wheel_RR", -1, -1)):
        expected = to_blender((x * TRACK / 2, f * WHEELBASE / 2, WHEEL_RADIUS))
        check(f"{name} origin error", (by_name[name].location - expected).length, 0, 1e-5)
        check(f"{name} ground contact", min(p.z for p in corners[name]), 0, 1e-4)
    check("steering pivot error", (by_name["Steering_Wheel"].location - to_blender(STEERING_PIVOT)).length, 0, 1e-5)
    for o in objects:
        if o.name.startswith("Signal_") and len(o.data.materials) != 1:
            problems.append(f"{o.name} needs exactly one material")

    if [o.name for o in children] != CHILD_NAMES or any(o.parent != by_name["Cockpit_Interior"] for o in children):
        problems.append(f"cockpit children are {[o.name for o in children]}, expected {CHILD_NAMES}")
    screen = children[0]
    uvs = sorted(tuple(round(c, 3) for c in loop.uv) for loop in screen.data.uv_layers[0].data)
    if uvs != [(0, 0), (0, 1), (1, 0), (1, 1)] or len(screen.data.materials) != 1:
        problems.append("Dash_GPS_Screen needs one material and UVs covering 0 to 1")
    if (screen.matrix_world.to_3x3() @ screen.data.polygons[0].normal).y < 0.9:
        problems.append("Dash_GPS_Screen does not face the driver")
    # Dash items may cover the hood but not the road, so keep them under the sight line to the nose.
    nose = surface(0, top_z(TIP))
    for o in children[:-1]:
        top = max((o.matrix_world @ v.co for v in o.data.vertices), key=lambda p: p.z)
        t = (-top.y - DRIVER_EYE[1]) / (nose[1] - DRIVER_EYE[1])
        limit = lerp(DRIVER_EYE[2], nose[2], t)
        if top.z + 0.015 > limit:
            problems.append(f"{o.name} reaches {top.z:.3f} m and would hide the road above {limit:.3f} m")

    if decal.name != DECAL_NAME or decal.parent != by_name["Car_Body"] or min(v.co.x for v in decal.data.vertices) < 0.8:
        problems.append("the decal must be a child of Car_Body on its left side")
    roof = [roof_edge_z(lerp(-0.3, ROOF_REAR, i / 8)) for i in range(9)]
    if any(b >= a for a, b in zip(roof, roof[1:])):
        problems.append("the roofline must fall steadily toward the spoiler")

    counts = {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in objects + children + [decal]}
    if sum(counts.values()) >= MAX_TRIANGLES:
        problems.append(f"{sum(counts.values())} triangles; the limit is under {MAX_TRIANGLES}: {counts}")
    if problems:
        raise RuntimeError("Nordic CX90 checks failed, nothing exported:\n  " + "\n  ".join(problems))
    return counts, [high[i] - low[i] for i in range(3)]


def output_path():
    """public/models next to this script's folder, or next to the saved .blend as a fallback."""
    starts = []
    if "__file__" in globals():
        starts.append(Path(__file__).resolve())
    text = getattr(getattr(bpy.context, "space_data", None), "text", None)
    if text and text.filepath:
        starts.append(Path(bpy.path.abspath(text.filepath)).resolve())
    if bpy.data.filepath:
        starts.append(Path(bpy.data.filepath).resolve())
    for start in starts:
        for folder in start.parents:
            if (folder / "package.json").exists() and (folder / "public").is_dir():
                return folder / "public" / "models" / "nordic_cx90.glb"
    raise RuntimeError("Project folder not found. Open this script from the project's scripts folder.")


def main():
    target = output_path()
    if bpy.context.object and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")

    old = bpy.data.collections.get(COLLECTION)
    if old:
        for obj in list(old.objects):
            mesh = obj.data
            bpy.data.objects.remove(obj)
            if mesh and mesh.users == 0:
                bpy.data.meshes.remove(mesh)
        bpy.data.collections.remove(old)
    collection = bpy.data.collections.new(COLLECTION)
    bpy.context.scene.collection.children.link(collection)

    body, body_width = build_body(collection)
    cockpit, fittings = build_interior(collection)
    objects = [body, cockpit, build_steering_wheel(collection)]
    for name, side, front in (("Wheel_FL", 1, True), ("Wheel_FR", -1, True), ("Wheel_RL", 1, False), ("Wheel_RR", -1, False)):
        objects.append(build_wheel(collection, name, side, front))
    for name, side, front in (("Signal_Left_F", 1, True), ("Signal_Left_R", 1, False),
                              ("Signal_Right_F", -1, True), ("Signal_Right_R", -1, False)):
        objects.append(build_signal(collection, name, side, front))
    children = [build_gps_screen(collection, objects[1])]
    if INCLUDE_MASCOT:
        children.append(build_mascot(collection, objects[1]))
    children.append(fittings)
    decal = build_decal(collection, body)
    counts, size = validate(objects, children, decal, body_width)

    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects + children + [decal]:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = body
    target.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(target), export_format="GLB", use_selection=True,
        export_apply=True, export_yup=True,
        export_animations=False, export_cameras=False, export_lights=False,
    )

    print("\n2008 Nordic CX90")
    for name, count in counts.items():
        print(f"  {name:<18}{count:>6} triangles")
    print(f"  {'Total':<18}{sum(counts.values()):>6} triangles (limit {MAX_TRIANGLES})")
    print(f"  Size: {size[1]:.3f} m long, {body_width:.3f} m wide ({size[0]:.3f} m with mirrors), {size[2]:.3f} m tall")
    print(f"  Saved {target} ({target.stat().st_size / 1024:.0f} KB)")


main()
