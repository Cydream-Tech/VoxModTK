# SpiderMan multiplayer

The avatar owner performs hit tests, grapple movement, and web physics immediately.
The host validates the sender, body references, and transitions, then records the
webs. Observers only render lines and play shot cues. Character and prop motion use
the existing Entity replication; the mod sends no per-frame rope vertices, forces,
controller poses, or rope lengths.

## Flatscreen controls

The mod polls the existing `ModAPI.Input` values; it does not consume or override
native actions and does not require empty hands:

- LMB / Use / `GetFireRInput()`: hold the right grapple; release to detach.
- Q / Ability: while grappling, hold to pull active ropes. Otherwise press on two
  different bodies in succession to link them.
- Ability slots also expose Left web, Right web and Link / pull. With no held-item
  skills these use 4, 5 and 6 by default; held-item skills retain slot priority.

The left web uses its ability shortcut; RMB retains its native behavior.
Native punching and firing may also happen while using webs, including with a held weapon. This overlap is
intentional; there is no avatar-specific input capture or arbitration layer.
Skill shortcuts retain the standard ability-slot lifecycle.

Hits use the camera/cast crosshair ray; the visible web starts at the corresponding
physical hand. VR keeps its existing controller-trigger and hand-pull controls.
`GetFireLInput()` retains its original left-trigger meaning for every mod.
The three abilities disable continuous aim replication because the web module
already publishes resolved anchors; local aiming still updates normally.

Flatscreen mouse/Q reading requires the updated game-side `ModAPI.Input`
implementation. `AbilitySetProxy` on the prefab only defines the three optional
skills; it does not configure mouse bindings.

## Physics and limits

- Every peer reconstructs a real D6 from the host-approved web record and registers
  it with `RegisterSharedJoint`. Endpoint ownership changes preserve the connection;
  no endpoint claims are required. Registration alone does not replicate a D6.
- World grapples use an explicit fixed world anchor.
- Fixed, unregistered scene geometry also uses world anchors. Links can connect a
  registered prop to scenery in either selection order; two world-only endpoints
  cannot form a physical link. A fixed world anchor does not follow later destruction.
- Pull input moves the initiating player and shortens the shared rope target.
  Target response travels through the joint on its existing owner; the script does
  not apply authority forces directly to another peer's target. Grapple mass scaling
  does not change either body's actual mass.
- Link completion animation starts only after local link creation succeeds.
  Rejected web requests report their reason to the console.
- Unregistered dynamic bodies cannot be web targets. Other players can be targets;
  normal aiming keeps the shooter's own body and held items filtered out.
- Left and right grapples release independently. Drag is saved once and restored
  after the last grapple, including disable, death, and control loss.
- Each avatar supports two grapples and up to eight object links. Links expire
  after 60 seconds on the host clock. Baselines do not replay old shot sounds.
- A topology/body-generation change ends an affected web instead of rebinding it
  to a replacement body. Session/level teardown closes the module.
- Aiming previews and reel-loop audio remain local. Selecting an avatar does not
  provide whole-world late joining or host migration.

## Checks

From the project root:

```powershell
node Puer-Project/node_modules/typescript/bin/tsc -p Assets/Samples/com.cydream.spiderman/tsconfig.json --noEmit
```

After exporting with ModTK, test identical packages on host and client: static
grapples, swinging, two hands on the same/different targets, two-object links,
competing simulation claims, fast release/re-fire, target destruction, death,
avatar changes, disconnect, level exit, and 60-second expiry. Confirm local input
stays immediate under latency, observers never create D6s, and idle webs generate
no custom motion traffic. Also verify the original single-player behavior.
