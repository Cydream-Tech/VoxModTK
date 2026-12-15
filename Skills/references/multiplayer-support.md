# Multiplayer mods

## Package and prefab config

Set `manifest.asset.supportsMultiplayer = true` after adapting the mod. The host
freezes supported enabled packages and valid exact dependencies as the room
catalogue. Unsupported packages and their dependents stay unavailable in the room
and are never required downloads. Clients reuse or acquire the exact catalogue
before admission; extra local mods remain inactive. Solo preferences are preserved
and restored on leaving. Export with ModTK; leave before changing or reloading mods.

| Content | Author responsibility |
| --- | --- |
| Scene | Register in `Scenes`; use shared operations for runtime changes. |
| Prop / weapon | Register in `Items`; gate player actions with `proxy.context.canReadInput`. Built-in ownership, melee and gun replication remain engine-owned. |
| Avatar | Use the standard avatar contract; gate input by context. Use the avatar instance's `moduleAddress` for custom state. |
| Character / NPC | Register as `Character`; host runs scripted AI actions (`context.isHost`). |
| Global | Runs on every peer; host owns shared timers/state, each peer presents it. |
| Projectile | Register in `Projectiles`: unique `name`, root `EntityPhysicBullet` prefab, positive `defaultLifetime`; configure damage on the bullet. |
| Vehicle | Driver reads input; driving forces require `ModAPI.CanExecuteVehiclePhysics`. Script vehicles share one simulation claim across up to 16 explicitly registered bodies. |

For articulated vehicles, keep one root `VehicleProxy`; its main body is slot 0.
Assign the remaining body transforms to `additionalSimulationBodyTransforms` in
stable order, without nested limb entities competing for ownership. Idle support
may run locally in solo (`proxy.context.isSolo`), or on the ready simulation owner
online (`GetEntityNetworkInfo(entity).IsPhysicsReady`). Solo does not require a
simulation authority or claim. Only the local driver reads input. Observers use
the existing body snapshots.

## Choose the right path

`const ModAPI = VX.Mod.ModAPI;` Context is live: `entity`, `character`, `isHost`,
`isSolo`, `isReady`, `canReadInput`, `moduleAddress`. Check ownership before reading a camera
or querying hits. Input ownership differs from physics ownership.

```ts
// Trigger callback: one holder reports; the engine routes voxel changes to host.
if (!proxy.context.canReadInput) return;
ModAPI.ModifyVoxelProperty(target, point, 0.4, VX.Engine.PointDataV2.Property.Temperature);

// Registered projectile; observers are visual, impact/lifetime cleanup is shared.
const options = new VX.Mod.ModProjectileOptions();
options.Position = origin;
options.Velocity = velocity;
ModAPI.SpawnProjectile(proxy, "projectile:example.mod/bolt", options);
// Inside the projectile constructor: presentation only, on every peer.
ModAPI.GetProjectile(proxy).onImpact = p => ModAPI.PlayVFX("NuclearBomb_Explode", p, 3);
```

`SpawnProjectile` also accepts `builtin:rocket` (5-second default) and
`builtin:energy-bolt` (2-second native piercing bullet), without a `Projectiles`
manifest entry. Supply position, rotation and velocity as usual. Built-in launch
sound, muzzle flash and trails are part of the spawn presentation; do not replay
them from an additional Mod event. The owner reports rocket contact, then the
host commits one native radial explosion. Observers never run projectile hits.
These IDs are an allowlist, not arbitrary resource paths.

`GetSoundEvent("Weapon_Energy_Charge")` resolves a built-in Sonity event for the
existing play/stop-on-transform APIs. Use a separate emitter per independently
cancelable hand/action; stop it on disable, death and input loss.

Use `ReportHit` / `ReportImpulse` for damage/forces (once per action), `SpawnItem`
and `DespawnEntity` for shared entities, and `TeleportEntity`, `SetEntityPinned`,
`SetEntityGravityEnabled`, `SetEntityActivated` for shared settings. Pass the proxy,
reporter cast or projectile as action source. Avoid local Instantiate/Destroy for
shared gameplay. Voxel APIs already route typed requests; state/event callbacks
only draw or play sound, never repeat mutations.

`SpawnItem(..., completed)` guarantees registration, not completed voxel collision
generation. A valid Rigidbody can still have `detectCollisions=false` during
initialization; wait for the main actor's collision readiness before capturing
temporary physics settings or beginning scripted return/equip. Never force an
initializing actor on. In Px5 that flag disables the whole actor, not just
contacts: restore owned overrides before requesting a native hand joint, and use
collider enable flags for observer-only phasing. Submit impulses only for bodies
with a non-null `GetBodyNetworkRef`; local fragments may have no registered slot.

## General data and event sync

Use `VX.GameplayNetworking` for custom modes, lines, shields and clocks. Reliable
requests express transitions, unreliable latest-value inputs carry aim/strokes,
durable state describes current presentation, events carry transient cues. Only
host sets state or emits events; validate the authenticated sender against the
current controller.

```ts
const { field, defineGameplayModule, bindGameplayModule } = VX.GameplayNetworking;
const definition = defineGameplayModule({
    state: { active: field.bool(), angle: field.number() },
    requests: { toggle: {} },
    events: { toggled: { active: field.bool() } },
    inputs: { aim: { angle: field.number() } }
});
const net = bindGameplayModule(proxy, "mode", proxy.context.moduleAddress, 1, definition);
const isController = (sender: number) => {
    const holder = proxy.context.character;
    return !!holder && ModAPI.GetEntityNetworkInfo(holder).OwnerPlayerId === sender;
};
net.onRequestReceived = sender => {
    if (!isController(sender)) return "Only the holder can toggle";
    net.setState({ ...net.state, active: !net.state.active });
    net.emit("toggled", { active: net.state.active });
    return null;
};
net.onInputReceived = (sender, _name, aim) => {
    if (isController(sender)) net.setState({ ...net.state, angle: aim.angle });
};
net.onStateChanged = state => presentMode(state.active, state.angle);
net.onEventReceived = (_name, event) => playToggleSound(event.active);
net.presentCurrentState();
// Local holder: request on button press; send replaceable aim around 10 Hz.
if (proxy.context.canReadInput) net.request("toggle");
if (proxy.context.canReadInput) net.sendUnreliableInput("aim", { angle: aimAngle });
```

`sendUnreliableInput` sends replaceable client-to-host samples; success does not
imply delivery or gameplay acceptance. The schema key `inputs` and callback
`onInputReceived` retain their names. Choose the observer path for each input:

- For durable presentation, the host consumes the input and calls `setState`, as
  above. Observers receive state changes; no input relay is needed.
- When observers need continuous samples, the host validates the sender and sample,
  then calls `relayUnreliableInput(sender, name, payload)`. Observers receive
  `onInputReceived` with that sender ID. Branch on `net.isHost` so only the host
  validates/relays and observers only present or drive their local simulation.
  Forwarding is explicit in the current API; inputs are not automatically relayed.

Keep start/stop transitions in reliable requests or durable state; unreliable
samples must not be the only record that an action started or ended.

Bind the same address, version and schema on every peer. State restores current
presentation; events have no history. `presentMode`/`playToggleSound` are mod helpers.
Bind once when context is ready (usually `onStart`); cancel predicted actions on
ownership loss/disable. Assign author cleanup before binding; bindings are
script-owned. Deduplicate predicted sound against echoed events. Use host-time
anchors for timers. Publish changing state around 10 Hz; payload limit is 4096
bytes, 128 elements per array and 256 total. Never send Unity instance IDs: use
`GetEntityNetworkInfo` or `GetBodyNetworkRef` plus body-local anchor coordinates.

For ropes/forces, `ClaimSimulation` must be ready before applying forces; register
real D6 joints with `RegisterSimulationJoint`, then dispose handles on release.
`IgnoreEntityCollision` excludes a wearer without removing world collisions.

## Multiplayer abilities

Put `AbilitySetProxy` beside `JsComponentProxy` on the avatar/item source, with a
stable `Id="pulse"`, `Kind=Charge` definition. Bind once in the script constructor
**on every peer**, without an input/host guard; entity registration is handled by
the binding. Player owners run gameplay callbacks; the host does so for NPCs.

```ts
const abilities = ModAPI.BindAbilities(proxy);
const pulse = abilities.Bind("pulse", {
    onBegin: cast => startCharge(cast),
    onCommit: cast => firePulse(cast), // Reporter only; use shared ModAPI operations.
    onEnd: cast => stopCharge(cast),
    onCancel: cast => stopCharge(cast),
    onPresent: (cast, phase) => presentPulse(cast.Id, phase, cast.AimRay)
});
// Optional custom gesture input; built-in ability shortcuts already drive casts.
const cast = proxy.context.canReadInput
    ? pulse.TryBegin(proxy.context.character, aimRay, VX.Mod.AbilityHand.Right) : null;
cast?.UpdateAim(aimRay); // While held; retain the cast between callbacks.
cast?.Release();        // On release: Charge commits and ends; Cancel() interrupts.
```

Helpers above are mod-defined. `onPresent` runs locally and remotely for
`begin/commit/end/cancel`; draw effects only, never repeat gameplay. Phase, cast ID,
host-time anchors and aim sync automatically; use GameplayModule for custom data.
Ownership/holder loss, death and disable cancel casts: clean gameplay in `onCancel`
and visuals in the terminal presentation phase. Bindings suspend/resume with the
script and dispose on destruction; dispose before rebinding, not on every enable.

## Examples and verification

- `com.cydream.asteroid`: shared launch and impact cue.
- `com.cydream.flamesword`: holder-only voxel fire; built-in melee and local flame visuals.
- `com.cydream.katana`: holder-only cuts, bounded stroke input, observer lines/audio.

Run `npm run lint:mod -- <id>` from `Puer-Project`, export, then test with identical
packages on host/client: fire once, observe once, transfer/drop mid-action, disable,
disconnect and clear the level. Test solo too. Join before gameplay; late join and
in-session package/script reload are unsupported.
