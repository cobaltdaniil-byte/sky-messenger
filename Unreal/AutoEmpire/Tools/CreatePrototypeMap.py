"""Create a tiny editor-only blockout map for networking smoke tests.

This is deliberately NOT the final city art. It gives the host/join code a real
map and two PlayerStarts while the City Sample content is being migrated.
Run from Unreal Editor: Tools -> Execute Python Script.
"""
import unreal

MAP_PATH = "/Game/AutoEmpire/Maps/MP_TestCity"
CUBE_PATH = "/Engine/BasicShapes/Cube.Cube"


def spawn_cube(label, location, scale):
    actor = unreal.EditorLevelLibrary.spawn_actor_from_class(
        unreal.StaticMeshActor, unreal.Vector(*location), unreal.Rotator(0, 0, 0)
    )
    actor.set_actor_label(label)
    component = actor.static_mesh_component
    component.set_static_mesh(unreal.load_asset(CUBE_PATH))
    actor.set_actor_scale3d(unreal.Vector(*scale))
    return actor


if unreal.EditorAssetLibrary.does_asset_exist(MAP_PATH):
    unreal.EditorLevelLibrary.load_level(MAP_PATH)
else:
    unreal.EditorLevelLibrary.new_level(MAP_PATH)

# Simple ground and crossing. All dimensions use centimetres.
spawn_cube("Blockout_Ground", (0, 0, -60), (80, 60, 1))
spawn_cube("Road_Main", (0, 0, -35), (80, 8, 0.15))
spawn_cube("Road_Cross", (0, 0, -20), (8, 60, 0.15))

# Neutral building masses are temporary placeholders only.
spawn_cube("Blockout_Building_North", (0, 1700, 450), (650, 400, 5))
spawn_cube("Blockout_Building_South", (0, -1700, 450), (650, 400, 5))
spawn_cube("Blockout_Showroom", (2300, 0, 350), (450, 700, 4))
spawn_cube("Blockout_Workshop", (-2300, 0, 300), (450, 600, 3))

for x in (-350, 350):
    start = unreal.EditorLevelLibrary.spawn_actor_from_class(
        unreal.PlayerStart, unreal.Vector(x, -500, 120), unreal.Rotator(0, 0, 0)
    )
    start.set_actor_label("PlayerStart_" + str(x))

unreal.EditorLevelLibrary.save_current_level()
unreal.log("Auto Empire prototype map created. Replace all blockout geometry with licensed City Sample assets.")
