# VR Hand Rigidbody Coordinates

User-confirmed on November 6, 2026, using the left/right physical hand rigidbody
rotations shown below. This is the `handRb` frame, not an XR device/controller
aim pose.

![Left and right hand Rigidbody axes](images/vr-hand-rb-axes-2026-11-06.jpg)

| Local Axis | Left Hand | Right Hand |
| --- | --- | --- |
| `+Y` (green) | Fist direction; middle-finger direction with fingers straight | Same |
| `+Z` (blue) | Palm-facing direction | Same |
| `+X` (red) | Thumb direction | Opposite the thumb direction |

Use world-space `PxRigidBody.rotation` to convert these local axes:

```ts
const fingers = Quat.op_Multiply(handRb.rotation, Vec3.up);
const palm = Quat.op_Multiply(handRb.rotation, Vec3.forward);
const thumb = Quat.op_Multiply(handRb.rotation, isLeft ? Vec3.right : Vec3.left);
```

Important implications:

- Fist/finger aiming uses `rotation * Vector3.up` for BOTH hands. Do not negate
  the right hand's Y axis just because its thumb X convention differs.
- `transform.forward` and `rotation * Vector3.forward` are +Z: the palm axis,
  not the fist/finger throwing direction.
- An XR controller's `forward` and rotation may represent a different device
  grip/aim pose. Do not substitute them for the physical hand frame.
- Prefer `ModAPI.GetCharacterBody(character, "LeftHand"/"RightHand")` for physical
  hand position/rotation. If unavailable, camera aiming is an explicit fallback,
  not evidence of a matching XR device axis.
- A card whose mesh uses +Y for its long edge and +Z for its face can follow the
  hand rotation directly while using the hand's +Y axis for its launch aim.

## Throwing And Preview

Do not replace the chosen aim direction with any sufficiently large recent hand
velocity. A deliberate wind-up moves backward and can otherwise reverse the
throw, especially with velocity smoothing or release-order delays.

For aim-assisted charged throwing, keep the hand axis as the baseline; use the
positive projection of hand velocity along that axis to increase speed. Ignore
backward wind-up and bound any lateral assistance. The preview and the eventual
release must call the same launch calculation.

For non-ranged held weapons/props with a `GripPoint`, its world-space `up`
overrides the bare-hand axis. This preserves a sword/spear's authored grip
orientation. Bare hands/cards and props without a grip retain the hand-frame
fallback. Ranged-grip weapons must not have their native trigger behavior hijacked.

The Gambit implementation follows this policy. These axis conventions describe
the current game's physical hands; they are not universal Unity/XR conventions.
