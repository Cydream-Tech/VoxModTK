# BladeTrigger Authoring

Use this reference for swords, knives and spears. The supported setup is
`EntityAttachmentItem` (Melee grip), a `WeaponItem` voxel proxy, `RigidbodyProxy`,
`GripPoint`, and native `BladeTrigger`. No replacement scripted damage loop is
needed. Match the actual installed API; old sample prefabs are not a current
field-name reference.

## Current Configuration Versus Legacy

There are TWO independent distinctions:

- **Configuration version**: the full game stores `configurationVersion`.
  Zero retains compatibility booleans; one uses the current enums and face mask.
- **Damage mode**: current `damageMode` can be `Legacy` or `Penetration`.
  Selecting `Legacy` damage does NOT mean the component uses old configuration.

Current fields:

| Field | Meaning |
| --- | --- |
| `damageMode` | `Legacy = 0` uses legacy voxel-clearing contacts; `Penetration = 1` uses native voxel penetration |
| `attachmentMode` | `None = 0`, `Sliding = 1`, `Fixed = 2`; controls stabbing attachment joints, NOT sharpness |
| `bladeBounds` | Child GameObject containing an authored trigger `BoxCollider`; Px5 handles runtime conversion |
| `sharpFaces` | Flags in the **bounds transform's frame**, not the hand/controller frame |
| `sharpBandVoxels` | Thickness of the band marked sharp near selected box faces, in voxel units |
| `legacyExpansionScale` | Expands the legacy contact tip box; also used by legacy contacts while damage mode is Penetration |
| `legacyHardnessCap` | Limit used by legacy voxel clearing, NOT a native penetration strength slider |
| `jointOverride` | Optional stabbing joint parameters |
| `poisonRadius` | Optional attachment-related poison; normally zero |

Face bits: Right `1` (+X), Left `2` (-X), Tip `4` (+Y), Bottom `8` (-Y),
Forward `16` (+Z), Back `32` (-Z). A forward-pointing spear uses bounds +Y.
`GripPoint.up` should agree with that direction for Gambit's throw assistance.
Keep the blade collider GameObject on the weapon's Item layer, as Sword does;
a correctly oriented Default-layer helper is not an equivalent contact setup.

The native initializer marks solid voxels inside/near the authored box that
are within `sharpBandVoxels` of an enabled face. It sets an **IsSharp bit**;
this is not a continuous damage multiplier. Increasing the band just marks
more voxels. A tapered tip can be missed by side-face bands because its sides
are not near the rectangular box's widest edges. Thin blade-front/back bands
can cover the tapered head without marking the long shaft.

Material hardness, actual sharp voxels, impact speed, mass and geometry all
matter to native penetration. Use appropriate existing material IDs, a thin
head, a bounded sharp box and a practical mass. Do not mark the entire handle
sharp or use a giant legacy collision box to advertise a sharper weapon.

`None` disables attachment joints, not native penetration. `Sliding` is
appropriate when sticking into a target and pulling out is desired. The game's
Sword uses `Penetration / Sliding`, sharp band `2.5` and legacy contact
expansion `4`. Kinetic Spear now matches those contact settings, rather than
assuming `Penetration / None` plus harder material guarantees Sword-like handling.
For a summoned/returning blade with Sliding, call native `BladeTrigger.Reset`
when it is actually stabbed BEFORE phasing, to release its attachment joints.
Do not destroy unknown game joints by hand.
Do not add another scripted voxel explosion to a normal spear hit.

## Legacy Compatibility

Historical names and their replacements:

| Old field | Current field |
| --- | --- |
| `shadowGo` | `bladeBounds` |
| `sharpness` | `legacyExpansionScale`, not penetration depth |
| `sharpVoxelBand` | `sharpBandVoxels` |
| `cutHardnessCap` | `legacyHardnessCap` |
| `extraJointData` | `jointOverride` |
| `enabledDirs` | `sharpFaces`, same six-direction bit order |

Old private booleans include `enableStab`, `damageVoxel`,
`attachOnLegacyCollision`, `attachOnPenetration`, `enableSliceOut`,
`initializeSharpVoxels` and `disableColliderOnHit`. Standard combinations
migrate during native JSON import/export. Unusual old combinations remain
on the compatibility path. Do not blindly overwrite those controls in old
game prefabs.

## ModTK Export Compatibility

For newly authored blades, explicitly store `configurationVersion = 1` whenever
the SDK exposes it. Zero requests legacy migration even if the Inspector shows
current enums; export can replace the authored damage mode and sharp-face mask.
The Tip face must survive export for native Flatscreen tip aiming.

Older reference stubs omit that version field. For those SDKs the project
exporter calls `BladeTriggerExportCompatibility.Preserve` after native prefab
serialization, before packaging. It restores the authored damage/attachment
modes and face mask and writes version one into the JSON.
Bounds references, voxel data, other fields and other component DTOs remain
under the native serializer. Full game/newer SDK types with the version field
are left alone. This is not a TXT converter or a reason to edit voxel outputs.

Legacy configuration cannot be faithfully edited through a reference type
that has stripped its compatibility fields. Preserve the old asset in the
full game editor or update the SDK, rather than relying on missing controls.
Always check the exported JSON and deserialize the **actual exported prefab**.
Inspector values alone do not prove the final package retains them.

Older SDKs' bundled `BladeTriggerEditorGizmos` also dereference the absent
`configurationVersion` in `OnInspectorGUI`, `ReadSharpDirections`, and its
new-component callback. These are EDITOR exceptions; they do not prove the game
failed to load BladeTrigger. `ModTkBladeTriggerEditor` is the project-local
replacement, selected by Unity's normal CustomEditor resolution and checked by
`BuildGambitSpear.TestInspector`. It treats an absent version property as current
reference fields, checks properties before reading, draws bounded sharp
candidates, and removes only the SDK new-component hook that cannot operate
without the missing version field. The game project's components are unchanged.

## Validation

- Generate `.vox`, then convert with **Vox Mod Tools > Assets Processor**,
  `WeaponItem`, or `ConverterSceneVoxToPrefab.ConvertInModTK`.
- Check material IDs, native-decoded voxel occupancy and sharp candidates in
  world-space bounds. The editor's candidate overlay does not run penetration.
- Check `GripPoint`, blade box and tip direction. Ensure the blunt shaft lies
  outside sharp bands.
- Confirm exported mode, attachment mode, face mask and bounds reference survive
  native deserialization. Reject stale legacy fields in new content.
- Playtest thrusting, throwing, side strikes, retrieving and cancelling recall.
  ModTK contains no-op physics reference stubs, so it cannot validate real
  penetration, damage, ragdoll joints or VR handling.

Source of truth in the game project: `BladeTrigger.cs`,
`BladeTriggerEditorGizmos.cs`, `ReflectedComponentDto.BladeTrigger.cs`, and
`BladeTriggerSerializationTests.cs`. Local authoring/export checks for the
Kinetic Spear live in `Tools/Gambit/BuildSpear.cs`.
