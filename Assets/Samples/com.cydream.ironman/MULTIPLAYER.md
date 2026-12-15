# Multiplayer Ironman

No hidden gun entities are spawned. Ability presses launch shoulder rockets;
hold a palm trigger for at least 0.3 seconds and release to fire an energy bolt.
A short press, input loss, disable or death cancels charge without firing.
The palm direction remains physical-hand +Z. Energy bolts now travel at 120 m/s
and use the native piercing bullet; they are not the previous instant laser beam.

## Flatscreen controls

Configure these skills in the game's Abilities settings. No keyboard or mouse
buttons are hard-coded; raw VR trigger/ability inputs are ignored in flatscreen.

| ID | Kind | Control |
| --- | --- | --- |
| `flight` | Sustain | Hold to thrust toward the crosshair; look upward to take off. Sprint boosts speed; release stops added thrust. |
| `repulsor` | Charge | Hold at least 0.3 seconds, then release to fire one palm energy bolt. Short holds cancel. |
| `rocket` | Instant | Fire one shoulder rocket, with a 0.25-second cooldown. |

The shortcut hand chooses the emission side (right by default). Camera-relative
virtual emitters aim toward the nearest non-self, non-carried crosshair hit, with
head/root fallbacks. No physical hands or XR controllers are required. Flight,
charging and rockets can operate together, using separate ability channels.
Death, input loss, pause, disable and mode changes cancel held casts without firing.
Flight checks simulation ownership/readiness and does not change native gravity
or player flight mode. VR controls and palm-forward aiming remain unchanged.
The prefab includes the ability definitions; re-export/reinstall to enable them.

## Shared projectile path

Both attacks use the existing `ModAPI.SpawnProjectile(source, id, options)`:

- `rocket`: native Rocket, 5-second default life, 40 m/s from Ironman.
- `energy_bolt`: native Lasergun_Pierce_Bullet, 2-second default life.

These IDs are a fixed allowlist, not arbitrary resource paths. Existing
`projectile:<mod>/<name>` definitions remain supported.

The reporter spawns immediately. Observers have collision-disabled cosmetic
projectiles and ignore the reporter's echoed spawn. Each dedicated launch owns
its source identity, lifespan and collision exclusions, not a hidden weapon.
Native bullets and rockets report player damage through the native player hit
damage channel and submit voxel mutations from the reporter. On terminal impact,
the reporter sends one `projectileImpact`; each remote peer plays impact VFX/SFX
and applies explosion physics only to its locally simulated bodies, while the
host also runs `AddEffectInRange` for chain ignition.

## Sound and effects

Ironman plays its own launch audio and muzzle flash locally on fire, while the
native projectiles own flight trails and impact cues:

- Rocket: Weapon_RocketLauncherShot, Gunshot_Smoke_Big and native RocketTrail.
- Energy bolt: Weapon_PlasmaGun_Beam, Lasergun_Smoke and Lasergun_Pierce_BulletTrail.

Charge uses local cosmetic palm rings and Weapon_Energy_Charge. The new generic
`ModAPI.GetSoundEvent(key)` resolves a built-in event for the existing
play/stop-on-transform APIs; each palm owns its emitter, so canceling one does
not stop another player's sound. Existing jet FX and moveJetSound properties
are retained. No new prefab properties need manual wiring.
Both foot thrusters are inactive children of their corresponding avatar foot,
so the avatar-extra transfer retains them before the temporary source root is
destroyed. Script presentation uses Unity's destroyed-object check, not JS
truthiness, and drops expired FX references during avatar teardown.

The Mod module only sends revisioned jet/left-charge/right-charge transitions,
not hand transforms or aim streams. Observers derive pose from avatar replication.
Flight physics remains input-owner-local and checks simulation ownership/readiness.
Flatscreen charge visuals on observers use replicated hands/head rather than a
new camera or virtual-emitter stream. Aim is queried only when a shot is fired.
Disabling the avatar clears local charge/jet presentation; already-fired shots
retain their launch identity and finish through normal expiry/impact/disconnect.

## Validation

```text
node Puer-Project/node_modules/typescript/bin/tsc -p Assets/Samples/com.cydream.ironman/tsconfig.json --noEmit
```

Rebuild/re-export the game API and reinstall identical Mod packages on both
peers. Native trail/impact timing, charge-ring shader inclusion on target
builds and rocket/energy hit feel still require two-peer verification.
