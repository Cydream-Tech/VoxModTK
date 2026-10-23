# M60

Mod ID: `com.cydream.gun-m60`

This VoxModTK folder is the canonical authoring location.
Both spawn-menu entries are registered in `manifest.asset`:

- `Prefab/M60.prefab`: automatic gun, right-side charging-handle joint, left-side
  ammo socket, and a dormant reload template.
- `Prefab/M60 Ammo Box.prefab`: a separately spawnable 100-round replacement box.

The mod uses the built-in DLL components `EntityRifle`, `EntityGunMagazine`,
and `EntityGunMovableAttachment`. TypeScript is only a content-module marker.

## Controls And Tuning

Hold the trigger to fire. In VR, insert a box and pull/return the right-side
charging handle when the chamber is empty. On spawn, the gun synchronously
creates and attaches its full box, then chambers the initial round (100 total).
Flatscreen uses the built-in gun controls.

Initial gameplay settings:

- 100 rounds per box; 0.10-second firing interval.
- Reload duration setting: 4.5 seconds.
- Recoil scale: 0.9; spread setting: 0.6.
- Gun mass: 6.5; box mass: 1.2.
- Handle travel: 0.075 meters; voxel scale: 0.00768 meters.

The rifle's projectile, firing audio, closed-chamber ammo logic, and per-shot
bolt presentation are reused. This is not a faithful open-bolt/non-reciprocating
M60 simulation. The belt moves with the box; there is no round-by-round belt
animation, overheating, feed-cover interaction, or deployable bipod.

## Assets

`Vox/` contains the three editable source models. `Data/` contains voxel data
and persisted settings. `Audio/` contains the local impact clips. Prefabs have
been rebuilt with ModTK DLL script references, not copied main-project GUIDs.
No main-game project asset is required to author or export this mod.

The inactive `Templates` holder intentionally contains an active-self ammo-box
template. Do not activate the holder. Cloning its child independently produces
an active replacement box without a cross-prefab JSON reference.
`Data/Settings/M60 Ammo Mount.asset` is assigned through the exported `jointData`
field. Keeping this setting only in `attachObj.attachmentHelper` loses it during
JSON export and makes the box fall off.

## Version 1.0.1 Runtime Requirements

The main game also needs the accompanying fixes in `PlayerInfo`,
`VRController`, and `EntityGunItem`:

- An unlisted mod magazine must not throw during chest-pouch recipe lookup.
- A dormant default-magazine template must not count as an installed child box.

Replacing only the mod ZIP does not patch an older game executable.
The current main-game policy supplies Mod guns' default magazines for free,
including this ammo box, without requiring a built-in crafting recipe.
This generic game-side policy does not require changing the M60 prefab.

## Version 1.0.2 Reload Sockets

Both attachment points use Y toward gun-local +X (inward from the left box),
and Z toward gun-local +Z (muzzle forward). The gun enables Down only and the
box enables Up only. Both have positive-sized trigger boxes on the Attachable
layer, so normal physical socket queries can discover them after ejection.

Charging-handle grip follows the built-in gun policy: it is available only with
magazine ammo present and an empty chamber. A gun with no rounds, or one already
chambered, intentionally does not offer this grip. Insert a full replacement
after running empty, then pull and return the handle to chamber it.

The user confirmed the 1.0.2 physical setup works, including magazine removal,
and confirmed that required-only handle grip is intentional.
Magazine purchasing is a separate game-side supply policy, not a socket setting.

## Validation And Export

Use the normal Mod Exporter with `manifest.asset`.
Validated output: `Export/com.cydream.gun-m60.zip` in the VoxModTK project.

The optional migration/validation helper is `Tools/M60/MigrateM60.cs`.
It checks persistent references, missing scripts, gun anchors, charging-handle
ownership/joint, magazine settings, icons, and manifest inclusion.

Type-check directly if the existing `lint:mod` wrapper reports Windows EINVAL:

```powershell
cd Puer-Project
node node_modules/typescript/bin/tsc --noEmit -p ../Assets/Mod/com.cydream.gun-m60/tsconfig.json
```

Gameplay method bodies in the toolkit DLLs are stripped, so runtime verification
was performed in the main-game project. Version 1.0.1 was checked in Play Mode:
automatic box spawn, a live physics joint, 100 total rounds at startup, successful
UI-to-hand equip, and a real FireOnce consuming one round (100 -> 99).
Left-side box/right-side handle checks also passed.
63 focused reload/recipe regression cases passed. The wider chamber suite has
four existing Glock lockback-grab expectation failures in unchanged code.
Extended VR handling and multiplayer still require playtesting.
