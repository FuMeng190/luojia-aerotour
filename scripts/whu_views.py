"""Re-import the actual binary asset before rendering. No extra preview meshes."""

import bpy
from mathutils import Vector

VIEWS = [
    ("01_campus", (260, -1100, 1550), (15, 24, 28), 2120),
    ("02_library", (-21, 61, 152), (-78, 223, 56), 234),
    ("03_gate", (-628.25, -506.3, 18.2), (-603.75, -498.36, 16.35), 26.5),
]


def render(path, preview, width, samples, comparison=None):
    preview.mkdir(exist_ok=True, parents=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_EEVEE"
    sc.eevee.taa_render_samples = samples
    sc.eevee.use_gtao = True
    sc.eevee.gtao_distance = 0.13
    sc.eevee.gtao_factor = 1.15
    sc.eevee.shadow_cascade_size = "4096"
    sc.eevee.use_soft_shadows = True
    sc.render.resolution_x = width
    sc.render.resolution_y = round(width * 10 / 16)
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGB"
    sc.view_settings.view_transform = "Standard"
    sc.world = bpy.data.worlds.new("Daylight")
    sc.world.use_nodes = True
    nodes = sc.world.node_tree.nodes
    links = sc.world.node_tree.links
    w = nodes["Background"]
    w.inputs[0].default_value = (0.83, 0.92, 1.0, 1.0)
    w.inputs[1].default_value = 0.78
    bg = nodes.new("ShaderNodeBackground")
    bg.inputs[0].default_value = (0.75, 0.815, 0.86, 1.0)
    mix = nodes.new("ShaderNodeMixShader")
    links.new(nodes.new("ShaderNodeLightPath").outputs[0], mix.inputs[0])
    links.new(w.outputs[0], mix.inputs[1])
    links.new(bg.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], nodes["World Output"].inputs[0])
    bpy.ops.object.light_add(type="SUN")
    sun = bpy.context.object
    sun.data.energy = 2.42
    sun.data.angle = 0.045
    sun.data.color = (1, 0.924, 0.79)
    sun.rotation_euler = Vector((0.53, 0.78, -0.81)).to_track_quat("-Z", "Y").to_euler()
    sun.data.shadow_cascade_max_distance = 95
    sun.data.shadow_cascade_count = 4
    sun.data.shadow_buffer_bias = 0.05
    sun.data.use_contact_shadow = True
    sun.data.contact_shadow_distance = 0.085
    sun.data.contact_shadow_bias = 0.001
    for delta, power in [
        ((-0.62, -0.45, -0.6), 0.85),
        ((-0.75, 0.95, -0.2), 0.51),
        ((0.45, -0.95, -0.1), 0.28),
    ]:
        bpy.ops.object.light_add(type="SUN")
        fill = bpy.context.object
        fill.data.energy = power
        fill.data.color = (0.81, 0.9, 1)
        fill.data.use_shadow = False
        fill.rotation_euler = Vector(delta).to_track_quat("-Z", "Y").to_euler()
    bpy.ops.object.camera_add()
    cam = sc.camera = bpy.context.object
    cam.data.clip_start = 0.004
    views = VIEWS
    suffix = ".png"
    if comparison:
        if comparison.startswith("facades_"):
            views = [(comparison, (-41, 99, 65), (-68, 205, 50), 112)]
        else:
            views = [(comparison, (-10, 90, 62), (25, 190, 46), 95)]
        suffix = ".jpg"
        sc.render.image_settings.file_format = "JPEG"
        sc.render.image_settings.quality = 93
    for name, eye, aim, span in views:
        cam.location = (Vector(eye) - Vector((0, 0, 20))) / 50
        v = Vector(aim) - Vector(eye)
        cam.rotation_euler = v.to_track_quat("-Z", "Y").to_euler()
        cam.data.type = "ORTHO" if name == "01_campus" else "PERSP"
        cam.data.ortho_scale = span / 50
        cam.data.lens = 36 * v.length / span
        sc.render.filepath = str(preview / (name + suffix))
        bpy.ops.render.render(write_still=True)
