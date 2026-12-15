# Entity Reference

Entity component hierarchy, component-specific fields, and weapon configuration patterns.

**Important**: In TypeScript modding you cannot derive from C# entity classes. Instead, you select the appropriate C# entity component in the Unity inspector on your prefab, then hook into its events from TypeScript via `JsComponentProxy`. See the katana and asteroid samples for working examples of this pattern.

## 1. Entity Component Hierarchy

```
Entity
  EntityItem (cached rigidbody, grab/ungrab callbacks)
    EntityAttachmentItem (equippable/attachable — used for most weapons and tools)
      EntityDestructibleItem (destructible carried/scene items)
      EntityBuildingElement (construction parts with attachment/snapping logic)
      EntityFirableWeapon (trigger/ability input, ammo, firePoint, reload helpers)
        EntityHoldWeapon (continuous fire while trigger held)
          EntityGunItem (projectile spawning, spread, recoil, muzzle FX, casing)
            EntityChamberedGun (explicit chamber state)
              EntityRifle (automatic next-round feeding)
        EntityToggleWeapon (press-to-toggle active state)
    EntityCharacter (health, state machine, ragdoll — configure via CharacterPresetProxy instead)
```

Notes:
- Not every weapon prefab should use `EntityGunItem`. Specialized weapons (gravity, linker, saber) may use `EntityFirableWeapon` as their C# component instead.
- `EntityItem` lives under the `Weapons` folder in code, even though it is used as a broader pickup-item base.
- To extend entity behavior in TypeScript, add a `JsComponentProxy` to the same prefab and hook the entity's events/actions from your TS script.

## 2. Melee Weapons

For simple melee objects (bat, hammer):

- **Entity component**: `EntityAttachmentItem`
- **Prefab setup**: See [prefab-conventions.md](prefab-conventions.md) for `GripPoint` transform placement.

## 3. Bladed Weapons

For sharp weapons (swords, knives):

- **Entity component**: `EntityAttachmentItem` + `BladeTrigger` component
- `BladeTrigger` handles slicing, stabbing, and voxel destruction

Read [blade-authoring.md](blade-authoring.md) for current and legacy configuration.
Current authoring uses `damageMode`, `attachmentMode`, `bladeBounds`,
`sharpFaces`, and `sharpBandVoxels`. Historical `sharpness` is now
`legacyExpansionScale`: it expands a legacy contact box, not penetration depth.
Do not confuse current `damageMode = Legacy` with old configuration version zero.

## 4. Ranged Weapons

- **Standard projectile gun**: `EntityGunItem` component
- **Weapon with trigger semantics but not a normal gun**: `EntityFirableWeapon` component

`EntityFirableWeapon` requires a `FirePoint` child transform. See [prefab-conventions.md](prefab-conventions.md) for transform placement and orientation rules.
For chambered guns, physical magazines, and charging handles, read
[gun-authoring.md](gun-authoring.md). Use the actual built-in component names
and fields, rather than inventing a custom firing loop.

### EntityFirableWeapon Common Fields

| Field | Description |
| :--- | :--- |
| `magAmmo` | Legacy/timed-reload capacity; physical magazines own their capacity |
| `reloadTime` | Reload timing setting; not a replacement for physical insertion |
| `windUpTime` | Delay before first shot (e.g. minigun spin-up) |
| `attackRange` | Max range for AI usage |

### EntityGunItem Fields

| Field | Description |
| :--- | :--- |
| `bulletInitSpeed` | Projectile speed |
| `shotBias` | Spread/inaccuracy setting |
| `numBulletsPerFire` | Pellets per shot (shotgun) |
| `fireEffectName` | Pooled firing-effect key; uses `fireEffectPoint` or `firePoint` |
| `casingPoint` / `needCasing` | Ejection anchor and whether to eject casings |

## 5. Weapon Patterns

| Pattern | Class | Behavior |
| :--- | :--- | :--- |
| Hold | `EntityHoldWeapon` | Fires/updates continuously while trigger held |
| Toggle | `EntityToggleWeapon` | Trigger press toggles active state on/off |
| Standard gun | `EntityGunItem` | Per-shot projectile + FX + casing |

`Activate()` / `Deactivate()` is the runtime state switch. Trigger callbacks decide when to enter or leave that state.

## 6. Ammo & Reloading

- `CheckAmmoOtherwiseDestroy()` — Lower-level ammo hook; do not call it again from a TS firing callback when the gun already owns consumption.
- `UpdateReload(float deltaTime)` — Use this if the weapon owns its own reload timing instead of relying on a base implementation.

Physical-magazine guns use `EntityGunMagazine` and, for chambered guns, a
separate chambered-round state. Do not apply legacy disposable/timed-reload
assumptions to them. See [gun-authoring.md](gun-authoring.md) for the complete
replacement-box and required-cycle checks.

## 7. Custom Axis Input (Advanced)

For custom axis control (movement, distance, rotation), use `ModAPI.Input`.

Pattern:
1. Create a `VX.Mod.ModAPI.Input` instance
2. Call `input.GetMoveInput()` for directional input (returns `Vector2`)
3. Call `input.GetVehicleSecondaryControl()` for additional axes if needed
4. Call `input.Dispose()` in your `onDestroy` callback

See `com.cydream.gipsy/Scripts/mech-controller.ts` for a full working example.

This is the advanced path. Prefer standard weapon hooks when possible.

## 8. Characters

Characters use `EntityCharacter` but are configured through `CharacterPresetProxy`. See gameplay-engine-overview for the conceptual model and prefab-conventions for the prefab structure.
