# Gojo Abilities MVP

The playable `Satoru Gojo` avatar now has an `AbilitySetProxy` with five skills.
The NPC and its existing casting-focus weapon retain their previous controls.
The manifest currently points to `Prefab/Gojo simp.prefab`, not `Gojo.prefab`.
The setup script resolves the avatar from the manifest so it edits the exported asset.

## Flatscreen

| Default key | Skill | Operation |
| --- | --- | --- |
| 4 | Infinity | Press to toggle the slow field |
| 5 | Blue | Press to toggle; aim to move the singularity up to 8 m ahead |
| 6 | Red | Hold to prepare, release to fire |
| 7 | Red Ball | Hold to prepare, release to fire |
| 8 | Purple | Hold to combine, release to fire |

With no right-hand item skills, these are the five shortcuts in definition-array
order, not hardcoded keys in the script. Right-hand item skills take the first
slots and push avatar skills back; only the first five are shown and mapped.
Left-hand item skills have no shortcut. Rebinding in the
game input settings updates the lower-right hint list in `FlatscreenHUD`.
The list shows assigned skill names and actual keys, highlights active casts,
and stays noninteractive; no skill-button panel is required.

Starting another skill cancels the previous preparation rather than firing it.
The projectile skills follow camera aim instead of the idle animation's hand
orientation. Blue follows the aim ray and stops at the nearest non-self hit.
Purple is directly selectable on flatscreen and retains its combination FX.
The ability core has no cooldown; emission points remain script-owned.

VR keeps the existing gestures and two-handed combination logic.

## Try It

1. Use the engine with the ability-system changes.
2. Export `Assets/Samples/com.cydream.jjk` from the toolkit and install it locally.
3. Restart the play session or reload the mod, then select `Satoru Gojo`.
4. In flatscreen, the five skills and their current bindings appear at bottom-right.

Generate PuerTS bindings updates the engine API, not an already exported mod.
Re-exporting this prefab is necessary so the game receives `AbilitySetProxy`.

`Tools/GojoAbilities/configure-gojo.cs` can reapply the five prefab definitions
through Unity Pipeline `eval_file` in VoxModTK. TypeScript can be checked with:

```text
node node_modules/typescript/bin/tsc -p ../Assets/Samples/com.cydream.jjk/tsconfig.json --noEmit
```
