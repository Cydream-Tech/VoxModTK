# Gun Authoring And Physical Magazines

Use for gun prefabs, physical magazines, charging handles, and export checks.
For layout see [mod-constitution.md](mod-constitution.md); for general wiring see
[prefab-conventions.md](prefab-conventions.md).
M60 is a working example, not a universal prefab structure. Check the target
game's code/DLL version before relying on serialization or grip behavior.

## Component Choice

- `EntityGunItem`: standard projectiles, recoil, ammo, and FX.
- `EntityChamberedGun`: explicit chamber state; does not imply automatic feeding.
- `EntityRifle`: chambered gun with automatic next-round feeding.
- `EntityGunMagazine`: detachable magazine/ammo box.
- `EntityGunMovableAttachment`: charging handle.
- Select built-in components on the prefab. Do not duplicate firing, ammo
  consumption, or recoil in TypeScript, which cannot derive from these classes.

## Gun Anchors

| Anchor | Contract |
| --- | --- |
| `GripPoint` | Palm contact in the grip; found by name at startup. Copy a compatible hand-pose rotation and verify in hand. |
| Support grip | Handguard contact; use `carryRigidbodyGripPoints` for fixed support poses. |
| `FirePoint` | Barrel centerline beyond the muzzle; assign `firePoint`. Usually local `+Z`; check `upAsForward`. |
| `CasingPoint` | Ejection port; assign `casingPoint` and copy orientation from the consuming code or a working gun. |
| `InfoPose` | Optional readable ammo/info anchor, clear of the receiver. |

- VOX is Z-up; the importer maps `(x, y, z)` to Unity `(x, z, y)` before
  model rotation, origin offsets, and scale. Include parent scales and crop offsets.
- When mirroring, update geometry, anchors, and joint anchors together.
  `VoxelObjectProxy` rejects negative/nonuniform scale; mirror voxel data instead.

## Magazine Socket Axes And Directions

- In the installed pose, match both attachment-point frames.
- Local `+Y` points along insertion into the gun; local `+Z` points to the muzzle.
- Gun: **Down only**, `[false, true, false, false, false, false]`.
- Magazine: **Up only**, `[true, false, false, false, false, false]`.
- `enabledDirs` order: Up, Down, Right, Left, Front, Back.
- Ejection/guide outward direction is `-gun.MagazineEjectReference.up`,
  not necessarily world-down.
- Left-fed M60 uses `Quaternion.LookRotation(Vector3.forward, Vector3.right)`.
  Do not copy this rotation to bottom-fed guns.

## Query Colliders And Compatibility

- Put an enabled trigger `BoxCollider` on each `AttachmentPoint` GameObject,
  on the `Attachable` layer. A point without a query collider is not discoverable.
- Use small positive point scales and bounds, not a one-meter default.
  M60's `(0.10, 0.02, 0.14)` point scale with unit collider size is an example.
- Configure reciprocal `attachmentType` / `acceptedAttachmentTypes`.
- Match `gun.acceptedAmmoType` with `magazine.ammoType`; ammo compatibility
  is separate from socket compatibility.
- Register points in `attachObj.attachPoints`. Put the gun magazine socket first:
  `MagazineEjectReference` reads entry zero.
- Startup's explicit attachment plan can succeed without query colliders.
  Always test physical reinsertion, not only automatic initial installation.

## Charging Handle Grip

- Wire `gun.chamberPart`, `part.parentGun`, its rigidbody, a joint to the gun,
  a reachable `GripPoint`, and solid queryable colliders.
- `gunLocalRearAxis` points toward the pulled pose; `travelDistance` is in meters.
- Built-in grip requires physical-magazine mode, ammo available but no chambered
  round (`RequiresManualChamberCycle`), and this part assigned as `chamberPart`.
- A ready gun or a gun with no ammo refusing handle grip is intentional.
  After an empty reload, pull and return the handle to chamber one round.
- Verify the other hand holds the gun for trigger-grip testing. Do not loosen
  global grip policy to fix a prefab or make an already-ready gun cycle freely.

## Export And Startup Traps

- Verify `JointInfoData` survives JSON export. The inspected `AttachObjDataDto`
  omits `attachObj.attachmentHelper.jointData`; M60 uses exported legacy
  `entity.jointData`, copied into the helper by `OnSerialAwake`.
  Recheck the DTO before treating this workaround as necessary.
- A Unity reference to another prefab is not automatically a valid JSON reference.
  The original loader resolves object IDs within one hierarchy; an external
  `defaultMagazinePrefab` can become null. `AttachPoint` connects existing
  entities; it does not load the missing prefab.
- M60's legacy workaround embeds a template under an inactive `Templates`
  holder, with the child's `activeSelf` true so independent clones activate.
  It needs game-side exclusion of that template from existing-magazine checks.
  Do not generalize this structure or remove its exception without migrating
  the asset and verifying the target loader's cross-prefab reference support.
- Let `spawnDefaultMagazineOnStart` create/attach before initial chambering;
  do not also preplace a second box that attaches later.
- Rebuild main-project MonoScript references against ModTK DLLs in the Editor.
  Persist voxel TextAssets, audio, and settings before saving/exporting.

## Runtime Checks And Purchase Scope

1. Inspect exported/reloaded references, then spawn normally: hand equip,
   info anchor, initial magazine, and ammo including the chambered round.
2. Empty/eject the box, move it clear of the reattachment lockout, and physically
   reinsert both the spent box and a newly spawned compatible replacement.
3. Confirm handle grip with ammo and an empty chamber; cycle exactly one round.
4. Check purchase labels, stock retrieval, and spawning separately from sockets.
   Missing recipe is not zero price; cheat supply is a separate rule.

ModTK's stripped gameplay DLLs cannot prove runtime firing or VR correctness.
Do not assume Mod magazines are free or invent recipes/APIs to fix attachment.
Keep M60 assets/probes in ModTK; use its README and `Tools/M60/MigrateM60.cs`
for model-specific details. See [testing-and-debugging.md](testing-and-debugging.md)
for install paths and logs.
