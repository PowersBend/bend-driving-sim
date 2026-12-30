"""
Builds the low-poly traffic fleet: public/models/traffic/{wagon,pickup,sedan,van,bus,cyclist}.glb

    blender --background --factory-startup --python-exit-code 1 --python scripts/build_traffic_fleet.py
    (add `-- --preview some/folder` to also render a picture of each)

Meters, +Z forward, Y up, left is +X, origin on the ground under the middle. Sizes must match KINDS in
src/world/trafficModels.ts. The game recolors the `Paint` material, and draws the wheels and lamps that
blink or brake itself, so they are left out here. No badges or logos.
"""
import argparse
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

OUT = Path(__file__).resolve().parent.parent / 'public' / 'models' / 'traffic'
MAX_TRIANGLES = 2500

#        length width  wheel  wheelbase
SIZES = {
    'wagon': (4.86, 1.86, 0.35, 2.75),
    'pickup': (5.8, 2.03, 0.4, 3.6),
    'sedan': (4.65, 1.8, 0.33, 2.7),
    'van': (5.9, 2.02, 0.36, 3.65),
    'bus': (12.2, 2.55, 0.5, 6.2),
    'cyclist': (1.8, 0.6, 0.34, 1.05),
}

COLORS = {
    'Paint': 0xffffff, 'Glass': 0x18222b, 'Trim': 0x1d2023, 'Well': 0x0c0d0e, 'Chrome': 0xb9c0c5, 'Head': 0xf2f6ff,
    'Tail': 0x7a1512, 'Plate': 0xe9e6da, 'Teal': 0x1f7a6b, 'Sign': 0xffa62b, 'Skin': 0xc99b78, 'Shorts': 0x23262d,
    'Shoe': 0xe8e8e8, 'Frame': 0x2f3b46,
}


def linear(value):
    c = value / 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def material(name):
    found = bpy.data.materials.get(name)
    if found:
        return found
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    rgb = [linear(COLORS[name] >> s & 255) for s in (16, 8, 0)]
    shader = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    shader.inputs['Base Color'].default_value = (*rgb, 1)
    shader.inputs['Roughness'].default_value = 0.2 if name == 'Glass' else 0.45
    m.diffuse_color = (*rgb, 1)
    return m


def at(x, y, z):
    """Game axes to Blender's, which the exporter turns back."""
    return Vector((x, -z, y))


class Builder:
    """Collects the parts of one vehicle."""

    def __init__(self, name):
        self.name, self.parts = name, []

    def add(self, verts, faces, mat):
        mesh = bpy.data.meshes.new(mat)
        mesh.from_pydata([at(*v) for v in verts], [], faces)
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(mesh)
        bm.free()
        mesh.materials.append(material(mat))
        part = bpy.data.objects.new(mat, mesh)
        bpy.context.collection.objects.link(part)
        self.parts.append(part)
        return part

    def loft(self, rings, mat):
        """A closed skin through rings with the same number of points."""
        n = len(rings[0])
        faces = [(i * n + k, i * n + (k + 1) % n, (i + 1) * n + (k + 1) % n, (i + 1) * n + k)
                 for i in range(len(rings) - 1) for k in range(n)]
        faces += [tuple(range(n)), tuple(range((len(rings) - 1) * n, len(rings) * n))]
        return self.add([p for ring in rings for p in ring], faces, mat)

    def body(self, stations, mat='Paint'):
        """
        The shell, nose to tail. Each station is (z, half width, bottom, shoulder, deck): the sides bulge a
        little below the shoulder, and the deck is the hood, roof or trunk, slightly crowned.
        """
        rings = []
        for z, w, low, shoulder, deck in stations:
            tall = shoulder - low
            half = [(0, low), (w * 0.9, low), (w * 0.985, low + tall * 0.16), (w, low + tall * 0.55),
                    (w * 0.965, shoulder), (w * 0.86, shoulder + (deck - shoulder) * 0.75), (w * 0.45, deck), (0, deck + 0.012)]
            rings.append([(x, y, z) for x, y in half] + [(-x, y, z) for x, y in half[-2:0:-1]])
        return self.loft(rings, mat)

    def box(self, x, y, z, w, h, d, mat, pinch=0.0):
        """Centered on (x, y, z). `pinch` pulls in the far edges of the top."""
        a, b, c = w / 2, h / 2, d / 2
        verts = [(x + i * (a - (pinch if j > 0 else 0)), y + j * b, z + k * (c - (pinch if j > 0 else 0)))
                 for j in (-1, 1) for i, k in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        return self.add(verts, [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)], mat)

    def both(self, x, *rest, **more):
        for side in (1, -1):
            self.box(side * x, *rest, **more)

    def slab(self, corners, thick, mat):
        """A flat panel standing `thick` proud of four corners, away from the vehicle's middle."""
        p = [Vector(c) for c in corners]
        normal = (p[1] - p[0]).cross(p[2] - p[0]).normalized()
        middle = sum(p, Vector()) / 4
        if normal.dot(middle - Vector((0, 1.0, middle.z * 0.6))) < 0:
            normal.negate()
        low, high = [q - normal * thick for q in p], [q + normal * thick for q in p]
        return self.add([tuple(q) for q in low + high],
                        [(0, 1, 2, 3), (7, 6, 5, 4), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)], mat)

    def tube(self, a, b, r0, r1, mat, sides=6, flat=1.0):
        """A tapered rod. `flat` squashes it front to back."""
        a, b = Vector(a), Vector(b)
        along = (b - a).normalized()
        u = along.cross(Vector((0, 0, 1)) if abs(along.z) < 0.9 else Vector((0, 1, 0))).normalized()
        v = along.cross(u)
        ring = lambda c, r: [tuple(c + u * (math.cos(t) * r) + v * (math.sin(t) * r * flat))
                             for t in (2 * math.pi * i / sides for i in range(sides))]
        return self.loft([ring(a, r0), ring(b, r1)], mat)

    def ball(self, x, y, z, rx, ry, rz, mat, sides=10, rings=6, top_only=False):
        out = []
        for i in range(rings + 1):
            t = math.pi * (0.03 + 0.94 * i / rings) * (0.55 if top_only else 1)
            out.append([(x + rx * math.sin(t) * math.cos(a), y + ry * math.cos(t), z + rz * math.sin(t) * math.sin(a))
                        for a in (2 * math.pi * k / sides for k in range(sides))])
        return self.loft(out, mat)

    def cabin(self, base, roof, wide_base, wide_roof, posts, roof_mat='Paint', roof_thick=0.05):
        """
        Glass sides leaning in to a painted roof, with painted pillars. `base` and `roof` are
        (front z, rear z, y); `posts` are the fractions along the side where a pillar stands.
        """
        zf0, zr0, y0 = base
        zf1, zr1, y1 = roof
        low = [(wide_base, y0, zf0), (wide_base, y0, zr0), (-wide_base, y0, zr0), (-wide_base, y0, zf0)]
        high = [(wide_roof, y1, zf1), (wide_roof, y1, zr1), (-wide_roof, y1, zr1), (-wide_roof, y1, zf1)]
        self.loft([low, high], 'Glass')
        w, t = wide_roof + 0.025, roof_thick
        ring = lambda y, inset: [(w - inset, y, zf1 + 0.05 - inset), (w - inset, y, zr1 - 0.05 + inset),
                                 (-w + inset, y, zr1 - 0.05 + inset), (-w + inset, y, zf1 + 0.05 - inset)]
        self.loft([ring(y1 - 0.015, 0), ring(y1 + t * 0.5, 0.03), ring(y1 + t, 0.16)], roof_mat)
        for side in (1, -1):
            for f, thick in [(0.0, 0.045), *[(p, 0.04) for p in posts], (1.0, 0.055)]:
                a = (side * (wide_base + 0.004), y0 - 0.03, zf0 + (zr0 - zf0) * f)
                b = (side * (wide_roof + 0.004), y1 + 0.01, zf1 + (zr1 - zf1) * f)
                self.tube(a, b, thick, thick * 0.9, 'Paint', sides=4)

    def wells(self, shell):
        """Cuts round wheel arches into the shell and lines them in black."""
        _, width, r, base = SIZES[self.name]
        for z in (base / 2, -base / 2):
            for side in (1, -1):
                inner, outer = side * (width / 2 - 0.34), side * (width / 2 + 0.2)
                ring = lambda x: [(x, r + math.sin(t) * r * 1.16, z + math.cos(t) * r * 1.16)
                                  for t in (2 * math.pi * i / 18 for i in range(18))]
                cutter = self.loft([ring(inner), ring(outer)], 'Well')
                self.parts.remove(cutter)
                cut = shell.modifiers.new('well', 'BOOLEAN')
                cut.operation, cut.solver, cut.object, cut.material_mode = 'DIFFERENCE', 'EXACT', cutter, 'TRANSFER'
                bpy.context.view_layer.objects.active = shell
                bpy.ops.object.modifier_apply(modifier=cut.name)
                bpy.data.objects.remove(cutter)

    def arches(self, mat='Trim', wide=0.05):
        """Dark flares around the wheel openings."""
        _, width, r, base = SIZES[self.name]
        for z in (base / 2, -base / 2):
            for side in (1, -1):
                arc = [math.radians(d) for d in range(-10, 191, 20)]
                rows = []
                for t in arc:
                    for radius, x in ((1.16, width / 2 - 0.06), (1.16, width / 2 + 0.012), (1.16 + wide / r, width / 2 + 0.006),
                                      (1.16 + wide / r, width / 2 - 0.06)):
                        rows.append((side * x, r + math.sin(t) * r * radius, z + math.cos(t) * r * radius))
                self.loft([rows[i:i + 4] for i in range(0, len(rows), 4)], mat)

    def seams(self, zs, low, high):
        """Thin dark lines between the doors."""
        width = SIZES[self.name][1]
        for z in zs:
            self.both(width / 2 - 0.003, (low + high) / 2, z, 0.012, high - low, 0.014, 'Trim')

    def mirrors(self, x, y, z, size=1.0):
        self.both(x, y, z, 0.2 * size, 0.13 * size, 0.1 * size, 'Paint', pinch=0.015)

    def finish(self):
        """Joins everything, keeps hard edges hard and saves the model."""
        bpy.ops.object.select_all(action='DESELECT')
        for part in self.parts:
            part.select_set(True)
        bpy.context.view_layer.objects.active = self.parts[0]
        bpy.ops.object.join()
        whole = bpy.context.object
        whole.name = whole.data.name = self.name.capitalize()
        bm = bmesh.new()
        bm.from_mesh(whole.data)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bmesh.ops.dissolve_degenerate(bm, dist=1e-4, edges=bm.edges)
        bm.to_mesh(whole.data)
        bm.free()
        whole.data.shade_smooth()
        whole.data.set_sharp_from_angle(angle=math.radians(32))
        self.check(whole)
        OUT.mkdir(parents=True, exist_ok=True)
        bpy.ops.export_scene.gltf(filepath=str(OUT / f'{self.name}.glb'), export_format='GLB', use_selection=True,
                                  export_yup=True, export_texcoords=False, export_animations=False)
        return whole

    def check(self, whole):
        length, width, _, _ = SIZES[self.name]
        mesh = whole.data
        triangles = len(mesh.polygons)
        xs, ys, zs = zip(*((v.co.x, v.co.z, -v.co.y) for v in mesh.vertices))
        print(f'{self.name}: {triangles} triangles, {max(xs) - min(xs):.2f} wide, {max(ys):.2f} tall, {max(zs) - min(zs):.2f} long')
        assert triangles < MAX_TRIANGLES, f'{self.name} has {triangles} triangles'
        assert min(ys) >= 0, f'{self.name} reaches below the ground'
        if self.name != 'cyclist':
            assert abs(max(zs) - length / 2) < 0.06 and abs(min(zs) + length / 2) < 0.06, f'{self.name} is the wrong length'
            # Mirrors reach past the body, as they do on the road.
            assert max(xs) < width / 2 + 0.35, f'{self.name} is too wide'


def face_of(b, front, rear, w, low, lamp_y, grille_y, grille_h, lamp_w=0.36, lamp_h=0.13):
    """Bumpers, grille, headlights, taillights and plates shared by the cars."""
    for z, way in ((front, 1), (rear, -1)):
        b.box(0, low + 0.13, z - way * 0.05, w * 1.86, 0.22, 0.14, 'Trim', pinch=0.02)
        b.box(0, low + 0.2, z + way * 0.022, 0.32, 0.12, 0.015, 'Plate')
    b.box(0, grille_y, front - 0.025, w * 1.0, grille_h, 0.06, 'Trim')
    b.box(0, grille_y, front - 0.0, w * 0.92, 0.025, 0.03, 'Chrome')
    b.both(w - lamp_w / 2 - 0.05, lamp_y, front - 0.05, lamp_w, lamp_h, 0.09, 'Head', pinch=0.012)
    b.both(w - lamp_w / 2 - 0.05, lamp_y - lamp_h * 0.75, front - 0.06, lamp_w, 0.03, 0.09, 'Trim')


def wagon():
    b = Builder('wagon')
    shell = b.body([
        (2.40, 0.74, 0.34, 0.66, 0.74), (2.28, 0.86, 0.25, 0.76, 0.86), (1.9, 0.91, 0.23, 0.86, 0.95), (1.05, 0.93, 0.23, 0.95, 1.04),
        (0.6, 0.93, 0.23, 0.98, 1.06), (-1.6, 0.93, 0.23, 1.0, 1.08), (-2.2, 0.91, 0.26, 1.0, 1.08), (-2.38, 0.86, 0.32, 0.98, 1.05),
    ])
    b.wells(shell)
    b.cabin((0.98, -2.28, 1.03), (0.22, -1.92, 1.56), 0.83, 0.68, (0.36, 0.64))
    face_of(b, 2.40, -2.38, 0.84, 0.28, 0.74, 0.62, 0.17)
    b.both(0.73, 0.88, -2.35, 0.2, 0.3, 0.09, 'Tail')
    b.both(0.64, 1.67, -0.8, 0.045, 0.05, 1.9, 'Trim')
    b.arches()
    b.both(0.915, 0.31, 0, 0.05, 0.14, 1.9, 'Trim')
    b.seams((0.72, -0.28, -1.18), 0.42, 0.98)
    b.both(0.94, 0.86, 0.02, 0.025, 0.035, 0.17, 'Chrome')
    b.both(0.94, 0.88, -0.92, 0.025, 0.035, 0.17, 'Chrome')
    b.mirrors(1.0, 1.1, 0.62)
    return b


def sedan():
    b = Builder('sedan')
    shell = b.body([
        (2.29, 0.7, 0.32, 0.6, 0.66), (2.16, 0.83, 0.22, 0.68, 0.76), (1.8, 0.88, 0.19, 0.77, 0.86), (1.0, 0.9, 0.19, 0.86, 0.95),
        (0.5, 0.9, 0.19, 0.89, 0.97), (-1.3, 0.9, 0.19, 0.92, 1.0), (-1.75, 0.89, 0.21, 0.93, 1.02), (-2.18, 0.85, 0.26, 0.9, 1.0),
        (-2.28, 0.78, 0.33, 0.84, 0.92),
    ])
    b.wells(shell)
    b.cabin((0.95, -1.72, 0.95), (0.08, -0.98, 1.42), 0.79, 0.61, (0.47,))
    face_of(b, 2.29, -2.28, 0.8, 0.24, 0.65, 0.5, 0.14)
    b.both(0.6, 0.8, -2.25, 0.3, 0.13, 0.09, 'Tail')
    b.seams((0.66, -0.3, -1.12), 0.36, 0.88)
    b.both(0.91, 0.77, -0.02, 0.025, 0.03, 0.16, 'Chrome')
    b.both(0.91, 0.79, -0.9, 0.025, 0.03, 0.16, 'Chrome')
    b.both(0.885, 0.25, 0, 0.05, 0.09, 1.9, 'Trim')
    b.mirrors(0.96, 1.01, 0.58, 0.9)
    return b


def pickup():
    b = Builder('pickup')
    front = b.body([
        (2.87, 0.84, 0.46, 0.9, 1.0), (2.74, 0.96, 0.36, 1.0, 1.1), (2.3, 1.0, 0.34, 1.06, 1.17), (1.35, 1.015, 0.34, 1.1, 1.2),
        (1.0, 1.015, 0.34, 1.12, 1.2), (-0.72, 1.015, 0.34, 1.12, 1.2),
    ])
    b.wells(front)
    # The bed is an open box: sides, tailgate and a dark floor.
    for side in (1, -1):
        wall = b.loft([[(side * 1.005, 0.4, z), (side * 1.015, 0.75, z), (side * 0.985, 1.2, z), (side * 0.86, 1.2, z), (side * 0.86, 0.4, z)]
                       for z in (-0.76, -2.82)], 'Paint')
        b.wells(wall)
    b.box(0, 0.86, -2.82, 1.96, 0.68, 0.09, 'Paint', pinch=0.01)
    b.box(0, 0.6, -1.8, 1.72, 0.08, 2.05, 'Trim')
    b.both(0.78, 0.74, -1.8, 0.2, 0.24, 1.0, 'Trim')
    b.box(0, 0.42, -1.8, 0.9, 0.2, 2.0, 'Well')
    b.cabin((1.18, -0.68, 1.18), (0.5, -0.5, 1.84), 0.91, 0.74, (0.5,), roof_thick=0.06)
    face_of(b, 2.87, -2.87, 0.94, 0.4, 0.94, 0.8, 0.32, lamp_w=0.3, lamp_h=0.2)
    b.both(0.92, 0.95, -2.85, 0.15, 0.34, 0.08, 'Tail')
    b.arches(wide=0.06)
    b.both(1.0, 0.36, 0.05, 0.12, 0.06, 1.7, 'Trim')
    b.seams((0.98, 0.18, -0.66), 0.5, 1.1)
    b.both(1.02, 0.97, 0.34, 0.025, 0.04, 0.18, 'Chrome')
    b.both(1.02, 0.97, -0.5, 0.025, 0.04, 0.18, 'Chrome')
    b.mirrors(1.12, 1.27, 0.92, 1.25)
    return b


def van():
    b = Builder('van')
    shell = b.body([
        (2.92, 0.8, 0.42, 0.78, 0.86), (2.78, 0.93, 0.3, 0.98, 1.08), (2.3, 0.99, 0.28, 1.14, 1.27), (2.12, 1.0, 0.28, 1.2, 1.34),
        (1.28, 1.01, 0.28, 2.0, 2.32), (0.95, 1.01, 0.28, 2.2, 2.5), (0.3, 1.01, 0.28, 2.28, 2.58), (-2.7, 1.01, 0.28, 2.28, 2.58),
        (-2.92, 0.98, 0.34, 2.22, 2.5),
    ])
    b.wells(shell)
    b.slab([(0.78, 1.42, 2.1), (-0.78, 1.42, 2.1), (-0.72, 2.24, 1.38), (0.72, 2.24, 1.38)], 0.035, 'Glass')
    for side in (1, -1):
        b.slab([(side * 1.0, 1.26, 1.92), (side * 1.0, 1.26, 0.98), (side * 0.985, 1.92, 0.98), (side * 0.985, 1.92, 1.42)], 0.02, 'Glass')
    b.both(0.46, 1.75, -2.93, 0.62, 0.6, 0.03, 'Glass')
    face_of(b, 2.92, -2.92, 0.9, 0.34, 0.92, 0.72, 0.2, lamp_w=0.28, lamp_h=0.24)
    b.both(0.92, 1.15, -2.92, 0.12, 0.5, 0.05, 'Tail')
    b.box(0, 1.3, -2.94, 0.02, 1.8, 0.02, 'Trim')
    b.seams((1.98, 0.92, -0.5), 0.42, 1.24)
    b.both(1.013, 1.5, -1.4, 0.015, 0.03, 2.4, 'Trim')
    b.both(1.0, 0.36, 0, 0.05, 0.12, 2.6, 'Trim')
    b.both(1.02, 1.12, 1.12, 0.025, 0.04, 0.18, 'Trim')
    b.mirrors(1.14, 1.5, 1.86, 1.3)
    return b


def bus():
    b = Builder('bus')
    shell = b.body([
        (6.08, 1.12, 0.36, 2.72, 2.96), (5.92, 1.24, 0.3, 2.86, 3.1), (5.4, 1.275, 0.28, 2.9, 3.14), (0, 1.275, 0.28, 2.9, 3.14),
        (-5.7, 1.275, 0.28, 2.9, 3.14), (-6.0, 1.24, 0.34, 2.84, 3.06), (-6.06, 1.18, 0.4, 2.78, 2.98),
    ])
    b.wells(shell)
    b.slab([(1.02, 1.12, 6.1), (-1.02, 1.12, 6.1), (-1.0, 2.42, 6.08), (1.0, 2.42, 6.08)], 0.03, 'Glass')
    b.box(0, 2.66, 6.07, 1.7, 0.26, 0.06, 'Trim')
    b.box(0, 2.66, 6.095, 1.3, 0.14, 0.03, 'Sign')
    b.box(0, 2.1, -6.05, 1.8, 0.8, 0.05, 'Glass')
    b.box(0, 0.98, -6.06, 1.6, 0.7, 0.04, 'Trim')
    # Side windows in bays; the right side (-X) has the doors.
    for i in range(8):
        z = 4.35 - i * 1.28
        b.box(1.272, 1.98, z, 0.03, 0.98, 1.16, 'Glass')
        if i not in (0, 4):
            b.box(-1.272, 1.98, z, 0.03, 0.98, 1.16, 'Glass')
    b.box(1.262, 1.98, 5.4, 0.03, 0.98, 0.7, 'Glass')
    for z in (5.0, -0.77):
        b.box(-1.272, 1.42, z, 0.035, 2.1, 1.16, 'Trim')
        for d in (-0.28, 0.28):
            b.box(-1.29, 1.46, z + d, 0.02, 1.86, 0.46, 'Glass')
    for low, high in ((5.6, 3.75), (2.45, -2.45), (-3.75, -5.75)):
        b.both(1.275, 0.98, (low + high) / 2, 0.02, 0.24, low - high, 'Teal')
    b.both(1.275, 2.66, -0.2, 0.02, 0.12, 11.0, 'Teal')
    b.box(0, 0.5, 6.06, 2.3, 0.3, 0.12, 'Trim', pinch=0.03)
    b.box(0, 0.52, -6.04, 2.3, 0.3, 0.12, 'Trim', pinch=0.03)
    b.both(0.95, 0.84, 6.06, 0.34, 0.18, 0.08, 'Head')
    b.both(1.02, 1.5, -6.06, 0.16, 0.5, 0.05, 'Tail')
    b.box(0, 3.24, -3.6, 1.5, 0.22, 2.4, 'Paint', pinch=0.12)
    b.box(0, 3.22, 2.6, 1.3, 0.18, 1.6, 'Paint', pinch=0.12)
    # A bicycle rack folded up on the front, as Bend's buses carry.
    b.box(0, 0.8, 6.13, 1.3, 0.04, 0.03, 'Chrome')
    b.both(1.4, 2.35, 5.95, 0.12, 0.42, 0.14, 'Trim')
    return b


def cyclist():
    b = Builder('cyclist')
    rear, front, r = -0.525, 0.525, 0.34
    crank, seat, head = (0, 0.3, -0.08), (0, 0.86, -0.27), (0, 0.84, 0.36)
    for a, c in ((crank, seat), (crank, (0, 0.72, 0.4)), ((0, 0.8, -0.25), head), ((0, 0.72, 0.4), head)):
        b.tube(a, c, 0.022, 0.022, 'Frame')
    for side in (1, -1):
        x = side * 0.05
        b.tube((x, r, rear), (side * 0.02, 0.3, -0.08), 0.012, 0.014, 'Frame', sides=4)
        b.tube((x, r, rear), (side * 0.02, 0.8, -0.25), 0.012, 0.012, 'Frame', sides=4)
        b.tube((x, r, front), (side * 0.03, 0.72, 0.4), 0.014, 0.018, 'Frame', sides=4)
    b.box(0, 0.93, -0.29, 0.13, 0.05, 0.27, 'Trim', pinch=0.02)
    b.tube((-0.22, 0.95, 0.42), (0.22, 0.95, 0.42), 0.015, 0.015, 'Trim')
    b.tube((0, 0.84, 0.36), (0, 0.95, 0.42), 0.018, 0.018, 'Trim')
    b.tube((-0.03, 0.3, -0.08), (0.03, 0.3, -0.08), 0.09, 0.09, 'Chrome', sides=10)
    # The rider leans to the bars, with one foot down on the pedals and one up.
    hip, chest = Vector((0, 1.0, -0.24)), Vector((0, 1.36, 0.06))
    b.loft([[(p.x + math.cos(t) * w, p.y + math.sin(t) * d * 0.62, p.z - math.sin(t) * d * 0.78) for t in
             (2 * math.pi * i / 10 for i in range(10))]
            for p, w, d in ((hip, 0.15, 0.11), (hip.lerp(chest, 0.45), 0.155, 0.12), (chest, 0.19, 0.13),
                            (Vector((0, 1.44, 0.12)), 0.12, 0.09))], 'Paint')
    b.tube((0, 1.43, 0.12), (0, 1.53, 0.17), 0.055, 0.05, 'Skin', sides=8)
    b.ball(0, 1.61, 0.2, 0.085, 0.115, 0.1, 'Skin')
    b.ball(0, 1.645, 0.185, 0.115, 0.115, 0.145, 'Paint', top_only=True, rings=4)
    b.box(0, 1.645, 0.31, 0.15, 0.02, 0.07, 'Trim')
    for side in (1, -1):
        shoulder, elbow, hand = (side * 0.19, 1.37, 0.08), (side * 0.25, 1.14, 0.2), (side * 0.2, 0.98, 0.41)
        b.tube(shoulder, elbow, 0.055, 0.045, 'Paint', sides=7)
        b.tube(elbow, hand, 0.04, 0.03, 'Skin', sides=7)
        b.ball(*hand, 0.04, 0.035, 0.05, 'Trim', sides=6, rings=4)
        pedal = Vector((side * 0.11, 0.3 - side * 0.16, -0.08 + side * 0.04))
        knee = Vector((side * 0.13, 0.76 - side * 0.09, 0.13 + side * -0.05))
        b.tube((side * 0.09, 1.0, -0.22), knee, 0.085, 0.06, 'Shorts', sides=8)
        b.tube(knee, pedal + Vector((0, 0.07, -0.04)), 0.055, 0.035, 'Skin', sides=8)
        b.ball(*knee, 0.06, 0.06, 0.06, 'Shorts', sides=8, rings=4)
        b.box(pedal.x, pedal.y + 0.03, pedal.z + 0.04, 0.085, 0.07, 0.25, 'Shoe', pinch=0.015)
        b.tube((side * 0.03, 0.3, -0.08), tuple(pedal), 0.014, 0.014, 'Chrome', sides=4)
    return b


def preview(name, whole, folder):
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'MATERIAL'
    scene.display.shading.show_cavity = True
    scene.render.resolution_x, scene.render.resolution_y = 640, 420
    bpy.data.materials['Paint'].diffuse_color = (0.05, 0.16, 0.28, 1)
    length, width, r, base = SIZES[name]
    wheels = []
    for z in (base / 2, -base / 2):
        for side in ((0,) if name == 'cyclist' else (1, -1)):
            bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=0.04 if name == 'cyclist' else r * 0.56, vertices=20,
                                                location=at(side * (width / 2 - r * 0.33), r, z), rotation=(0, math.pi / 2, 0))
            wheels.append(bpy.context.object)
            wheels[-1].data.materials.append(material('Trim'))
    camera = bpy.data.objects.new('camera', bpy.data.cameras.new('camera'))
    scene.collection.objects.link(camera)
    scene.camera = camera
    camera.data.lens = 60
    for view, (x, y, z) in {'front': (0.75, 0.42, 1.0), 'rear': (-0.8, 0.5, -0.95)}.items():
        far = length * 1.55 + 0.9
        camera.location = at(x * far, y * far + 0.6, z * far)
        aim = at(0, 0.85 if name != 'bus' else 1.4, 0) - camera.location
        camera.rotation_euler = aim.to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = str(Path(folder) / f'{name}_{view}.png')
        bpy.ops.render.render(write_still=True)
    for thing in [camera, whole, *wheels]:
        bpy.data.objects.remove(thing)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--preview')
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
    for thing in list(bpy.data.objects):
        bpy.data.objects.remove(thing)
    for build in (wagon, pickup, sedan, van, bus, cyclist):
        whole = build().finish()
        if args.preview:
            preview(build.__name__, whole, args.preview)
        else:
            bpy.data.objects.remove(whole)


main()
