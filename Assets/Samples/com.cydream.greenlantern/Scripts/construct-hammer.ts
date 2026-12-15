const Vec3 = CS.UnityEngine.Vector3;
const Quat = CS.UnityEngine.Quaternion;
const UnityObject = CS.UnityEngine.Object;
const PxPhysics = CS.Px5.Unity.PxPhysics;
const QueryTriggerInteraction = CS.UnityEngine.QueryTriggerInteraction;
const ForceMode = CS.UnityEngine.ForceMode;
const ModAPI = VX.Mod.ModAPI;
const JsPropertiesType = puerts.$typeof(VX.Mod.JsProperties);
const CharacterType = puerts.$typeof(VX.Entity.EntityCharacter);
const VoxelType = puerts.$typeof(VX.Destruction.VoxelDestructor);
const VoxelVolumeType = puerts.$typeof(VX.Engine.VoxelVolume);
const MeshFilterType = puerts.$typeof(CS.UnityEngine.MeshFilter);
const AnimationType = puerts.$typeof(CS.UnityEngine.Animation);
const ParticleSystemType = puerts.$typeof(CS.UnityEngine.ParticleSystem);
const PxColliderType = puerts.$typeof(CS.Px5.Unity.PxCollider);

interface MaterialSoundPlayer {
    PlaySound(materialId: number, soundType: number, position: CS.UnityEngine.Vector3,
        intensity: number, soundTag: null, fallbackSoundType: number): void;
}

interface HammerPose {
    position: CS.UnityEngine.Vector3;
    rotation: CS.UnityEngine.Quaternion;
}

interface HammerRuntime {
    fx: CS.UnityEngine.GameObject;
    isLeft: boolean;
    headOffset: CS.UnityEngine.Vector3;
    radius: number;
    lastPose: HammerPose;
    swing: { anchor: HammerPose; elapsed: number } | null;
}

/**
 * Visual-only, weightless construct. Px5 queries provide hits without a physical
 * weapon body feeding mass, contact impulses, or joint resistance into the hand.
 */
export class ConstructHammer {
    private readonly source: CS.UnityEngine.Transform | null;
    private readonly hitSource: CS.UnityEngine.Transform | null;
    private readonly explosionSound: CS.Sonity.SoundEvent | null;
    private readonly soundEmitter: CS.UnityEngine.Transform;
    private runtime: HammerRuntime | null = null;
    private hitEffects: { fx: CS.UnityEngine.GameObject; expires: number }[] = [];
    private hitCooldowns = new Map<number, number>();
    private nextExplosionTime = 0;
    private readonly explosionRadius = 4.5;
    private readonly explosionForce = 95;
    private readonly launchSpeed = 38;
    private readonly spinSpeed = 16;
    private readonly minimumSwingSpeed = 0.8;
    private readonly gripLocalRotation = Quat.Euler(40, 0, 0);
    private readonly summonFxScale = 2.0;
    private readonly impactSoundIntensity = 30.0;
    private readonly desktopWindup = 0.18;
    private readonly desktopStrokeDuration = 0.24;
    private readonly desktopLifetime = 0.6;
    private warnedMissingExplosionSound = false;

    constructor(bindTo: VX.Mod.JsComponentProxy) {
        const props = bindTo.GetComponent(JsPropertiesType) as VX.Mod.JsProperties | null;
        this.source = this.getTemplate(props, "hammerFx");
        this.hitSource = this.getTemplate(props, "hammerHitFx");
        this.explosionSound = props?.Get("hammerExplosionSound") as CS.Sonity.SoundEvent | null;
        this.soundEmitter = bindTo.transform;
        if (this.alive(this.source)) this.source.gameObject.SetActive(false);
        if (this.alive(this.hitSource)) this.hitSource.gameObject.SetActive(false);
    }

    public get isDesktopSwinging(): boolean { return this.runtime?.swing != null; }

    public start(character: VX.Entity.EntityCharacter | null, isLeft: boolean, desktop = false): boolean {
        this.stop();
        if (!this.alive(character) || !this.alive(this.source)) {
            ModAPI.Log("GreenLantern: construct hammer requires a character and hammerFx.");
            return false;
        }

        const camera = desktop ? ModAPI.GetMainCamera() : null;
        if (desktop && !this.alive(camera)) return false;
        const swing = desktop ? {
            anchor: { position: camera!.transform.position, rotation: camera!.transform.rotation },
            elapsed: 0,
        } : null;
        const pose = swing != null ? this.getSwingPose(swing.anchor, 0) : this.getHandPose(character, isLeft);
        if (pose == null) return false;
        const fx = this.cloneFx(this.source, pose);
        // Enlarge the formation smoke, not the hammer mesh or its hit volume.
        const smoke = fx.transform.Find("smoke");
        if (smoke != null) {
            smoke.localScale = Vec3.op_Multiply(smoke.localScale, this.summonFxScale);
        }
        const geometry = this.getHeadGeometry(fx.transform);
        this.runtime = { fx, isLeft, headOffset: geometry.offset, radius: geometry.radius, lastPose: pose, swing };
        this.restartFx(fx, true);
        ModAPI.VibrateXRController(isLeft, 0.25, 0.06, 0);
        return true;
    }

    public update(character: VX.Entity.EntityCharacter | null, deltaTime: number): void {
        const now = CS.UnityEngine.Time.time;
        this.hitEffects = this.hitEffects.filter(effect => {
            if (!this.alive(effect.fx)) return false;
            if (now < effect.expires) return true;
            UnityObject.Destroy(effect.fx);
            return false;
        });
        this.hitCooldowns.forEach((expires, id) => {
            if (expires <= now) this.hitCooldowns.delete(id);
        });

        const runtime = this.runtime;
        if (runtime == null) return;
        if (!this.alive(character) || !this.alive(runtime.fx)) {
            this.stop();
            return;
        }
        const previousSwingTime = runtime.swing?.elapsed ?? 0;
        if (runtime.swing != null) {
            runtime.swing.elapsed += Math.max(0, deltaTime);
            if (runtime.swing.elapsed >= this.desktopLifetime) {
                this.stop();
                return;
            }
        }
        const pose = runtime.swing != null
            ? this.getSwingPose(runtime.swing.anchor, runtime.swing.elapsed)
            : this.getHandPose(character, runtime.isLeft);
        if (pose == null) {
            this.stop();
            return;
        }
        runtime.fx.transform.SetPositionAndRotation(pose.position, pose.rotation);
        const previous = runtime.lastPose;
        runtime.lastPose = pose;
        if (runtime.swing != null && (runtime.swing.elapsed <= this.desktopWindup
            || previousSwingTime >= this.desktopWindup + this.desktopStrokeDuration)) return;
        // Tracking reacquisition / teleports must not turn into cross-map swings.
        if (deltaTime <= 0 || deltaTime > 0.12 || Vec3.Distance(previous.position, pose.position) > 5) return;

        const start = this.headPosition(previous, runtime.headOffset);
        const end = this.headPosition(pose, runtime.headOffset);
        const angle = Quat.Angle(previous.rotation, pose.rotation) * Math.PI / 180;
        const travel = Vec3.Distance(previous.position, pose.position) + angle * runtime.headOffset.magnitude;
        const steps = Math.min(12, Math.max(1, Math.ceil(travel / Math.max(0.12, runtime.radius * 0.6))));
        const path = [start];
        let actualTravel = 0;
        let from = start;
        for (let step = 1; step <= steps; step++) {
            const t = step / steps;
            const to = step === steps ? end : this.headPosition({
                position: Vec3.Lerp(previous.position, pose.position, t),
                rotation: Quat.Slerp(previous.rotation, pose.rotation, t),
            }, runtime.headOffset);
            actualTravel += Vec3.Distance(from, to);
            path.push(to);
            from = to;
        }
        if (actualTravel / deltaTime < this.minimumSwingSpeed) return;

        const characters = ModAPI.GetAllCharacters();
        const owner = ModAPI.ControlledCharacter;
        const ignored = [character];
        if (this.alive(owner) && owner.GetInstanceID() !== character.GetInstanceID()) ignored.push(owner);
        const seen = new Set<number>();
        for (let step = 1; step < path.length; step++) {
            from = path[step - 1];
            const to = path[step];
            const delta = Vec3.op_Subtraction(to, from);
            const direction = this.direction(delta, runtime.fx.transform.forward);
            if (delta.sqrMagnitude > 0.000001) {
                const hits = PxPhysics.SphereCastAll(from, runtime.radius, direction, delta.magnitude, -1, QueryTriggerInteraction.Ignore);
                for (let i = 0; i < hits.Length; i++) {
                    const hit = hits.get_Item(i);
                    if (hit.collider != null) {
                        const materialId = puerts.$ref(0);
                        this.hit(hit.collider, hit.point, direction, ignored, characters, seen, runtime.isLeft,
                            hit.TryGetMaterialId(materialId) ? puerts.$unref(materialId) : 0);
                    }
                }
            }
            // Casts can miss shapes already overlapping the starting sphere.
            const colliders = PxPhysics.OverlapSphere(to, runtime.radius, -1, QueryTriggerInteraction.Ignore);
            for (let i = 0; i < colliders.Length; i++) {
                const collider = colliders.get_Item(i);
                if (collider != null) {
                    this.hit(collider, collider.ClosestPoint(to), direction, ignored, characters, seen, runtime.isLeft);
                }
            }
        }
    }

    public stop(): void {
        if (this.runtime != null && this.alive(this.runtime.fx)) {
            this.runtime.fx.SetActive(false);
            UnityObject.Destroy(this.runtime.fx);
        }
        this.runtime = null;
        // Keep cooldowns across rapid release/repress so summoning cannot bypass them.
    }

    public destroy(): void {
        this.stop();
        for (const effect of this.hitEffects) {
            if (this.alive(effect.fx)) UnityObject.Destroy(effect.fx);
        }
        this.hitEffects = [];
        this.hitCooldowns.clear();
    }

    private hit(
        collider: CS.Px5.Unity.PxCollider,
        point: CS.UnityEngine.Vector3,
        direction: CS.UnityEngine.Vector3,
        ignored: VX.Entity.EntityCharacter[],
        characters: CS.System.Array$1<VX.Entity.EntityCharacter>,
        seen: Set<number>,
        isLeft: boolean,
        hitMaterialId = 0
    ): void {
        if (!this.alive(collider)) return;
        const rb = collider.attachedRigidbody as CS.Px5.Unity.PxRigidBody | null;
        if (ignored.some(character => this.belongsTo(character, collider, rb))) return;
        const victim = this.findCharacter(collider, rb, characters);
        const id = victim != null ? victim.GetInstanceID() : collider.GetInstanceID();
        const now = CS.UnityEngine.Time.time;
        if (seen.has(id) || (this.hitCooldowns.get(id) ?? 0) > now) return;
        seen.add(id);
        if (victim == null && now < this.nextExplosionTime) return;
        // Sample the material before launching the victim or demolishing voxels.
        this.playImpactSounds(collider, point, direction, victim != null, hitMaterialId);

        if (victim != null) {
            this.hitCooldowns.set(id, now + 0.65);
            this.launch(victim, direction);
            this.playHitFx(point, direction);
        } else {
            this.nextExplosionTime = now + 0.25;
            this.hitCooldowns.set(id, now + 0.65);
            this.explode(point, direction, ignored, characters);
        }
        ModAPI.VibrateXRController(isLeft, 0.7, 0.08, 0);
    }

    private playImpactSounds(
        collider: CS.Px5.Unity.PxCollider,
        point: CS.UnityEngine.Vector3,
        direction: CS.UnityEngine.Vector3,
        characterHit: boolean,
        hitMaterialId: number
    ): void {
        if (this.alive(this.explosionSound)) {
            ModAPI.PlaySoundAtPosition(this.explosionSound, this.soundEmitter, point);
        } else if (!this.warnedMissingExplosionSound) {
            this.warnedMissingExplosionSound = true;
            ModAPI.Log("GreenLantern: assign hammerExplosionSound; named sound keys may be unavailable in this scene.");
        }
        // Same runtime bridge as the Homelander/OmniMan samples: ModAPI only
        // exposes bullet-hit audio, not the material BREAK sound table.
        const soundRuntime = CS.VoxelPlayground.Sound as unknown as {
            SoundManager: { ExistingInstance: MaterialSoundPlayer | null };
        };
        const sound = soundRuntime.SoundManager.ExistingInstance;
        if (sound == null) return;
        const soundTypes = (VX.Engine as unknown as {
            SoundEffectType: { Break: number; ImpactLarge: number };
        }).SoundEffectType;

        let materialId = hitMaterialId > 0 && hitMaterialId <= 31 ? hitMaterialId : 0;
        if (materialId === 0) {
            const volume = collider.GetComponentInParent(VoxelVolumeType) as VX.Engine.VoxelVolume | null;
            if (this.alive(volume)) {
                // Surface points can fall just outside a voxel; probe into the struck face.
                for (const depth of [0, 0.05, 0.15]) {
                    const sample = Vec3.op_Addition(point, Vec3.op_Multiply(direction, depth));
                    const voxel = ModAPI.GetVoxelAtWorld(volume, sample);
                    if (voxel.IsSolid() && voxel.ID !== 0) {
                        materialId = voxel.ID;
                        break;
                    }
                }
            }
        }
        if (materialId === 0) materialId = characterHit ? VX.Engine.PointDataV2.ID_SKIN : VX.Engine.PointDataV2.ID_STONE;
        // SoundManager forwards this value as Sonity intensity, not normalized volume.
        sound.PlaySound(materialId, soundTypes.Break, point, this.impactSoundIntensity, null, soundTypes.ImpactLarge);
    }

    private launch(character: VX.Entity.EntityCharacter, hitDirection: CS.UnityEngine.Vector3): void {
        const direction = this.direction(Vec3.op_Addition(hitDirection, Vec3.op_Multiply(Vec3.up, 0.18)), Vec3.forward);
        const velocity = Vec3.op_Multiply(direction, this.launchSpeed);
        const tumbleAxis = this.direction(Vec3.Cross(Vec3.up, direction), Vec3.right);
        const spin = Vec3.op_Addition(
            Vec3.op_Multiply(direction, this.spinSpeed),
            Vec3.op_Multiply(tumbleAxis, this.spinSpeed * 1.4)
        );
        ModAPI.SetCharacterHanging(character, false);
        ModAPI.SetCharacterCurrentState(character, "KnockedOut");
        ModAPI.AddCharacterMotion(character, velocity, ForceMode.VelocityChange);
        const torso = ModAPI.GetCharacterBody(character, "Torso") as CS.Px5.Unity.PxRigidBody | null;
        const center = torso != null && torso.valid ? torso.worldCenterOfMass : character.transform.position;
        const bodies = ModAPI.GetEntityRigidbodies(character);
        for (let i = 0; i < bodies.Length; i++) {
            const rb = bodies.get_Item(i);
            if (!this.alive(rb) || !rb.valid) continue;
            rb.isKinematic = false;
            const offset = Vec3.op_Subtraction(rb.worldCenterOfMass, center);
            const tangent = Vec3.op_Multiply(Vec3.Cross(tumbleAxis, offset), 6);
            rb.maxLinearVelocity = Math.max(rb.maxLinearVelocity, this.launchSpeed * 2);
            rb.maxAngularVelocity = Math.max(rb.maxAngularVelocity, spin.magnitude);
            // velocity and linearVelocity alias the same Px5 value; assign only once.
            rb.velocity = Vec3.op_Addition(velocity, Vec3.ClampMagnitude(tangent, 10));
            rb.angularVelocity = spin;
            rb.WakeUp();
        }
    }

    private explode(
        center: CS.UnityEngine.Vector3,
        direction: CS.UnityEngine.Vector3,
        ignored: VX.Entity.EntityCharacter[],
        characters: CS.System.Array$1<VX.Entity.EntityCharacter>
    ): void {
        this.playHitFx(center, direction);
        ModAPI.PlayVFX("Concrete_Debris", center, 8);
        ModAPI.PlayVFX("Concrete_Debris", center, 14);
        ModAPI.PlayVFX("Concrete_Debris", center, 28);
        const colliders = PxPhysics.OverlapSphere(center, this.explosionRadius, -1, QueryTriggerInteraction.Ignore);
        const voxels = new Set<number>();
        const bodies = new Set<number>();
        for (let i = 0; i < colliders.Length; i++) {
            const collider = colliders.get_Item(i);
            if (!this.alive(collider)) continue;
            const rb = collider.attachedRigidbody as CS.Px5.Unity.PxRigidBody | null;
            if (ignored.some(character => this.belongsTo(character, collider, rb))) continue;
            // Do not demolish NPC limbs; the hammer's direct hit owns their ragdoll launch.
            if (this.findCharacter(collider, rb, characters) != null) continue;
            const voxel = collider.GetComponentInParent(VoxelType) as VX.Destruction.VoxelDestructor | null;
            if (this.alive(voxel) && ModAPI.IsVoxelDestructible(voxel) && !voxels.has(voxel.GetInstanceID())) {
                voxels.add(voxel.GetInstanceID());
                ModAPI.DemolishVoxelSphere(voxel, center, this.explosionRadius, this.explosionForce, direction, Math.PI / 4, 72);
            }
            if (!this.alive(rb) || !rb.valid || rb.isKinematic || bodies.has(rb.GetInstanceID())) continue;
            bodies.add(rb.GetInstanceID());
            const outward = this.direction(Vec3.op_Addition(
                Vec3.op_Subtraction(rb.worldCenterOfMass, center),
                direction
            ), direction);
            const speed = 28 * Math.max(0, 1 - Vec3.Distance(rb.worldCenterOfMass, center) / this.explosionRadius);
            rb.maxLinearVelocity = Math.max(rb.maxLinearVelocity, rb.velocity.magnitude + speed);
            rb.AddForce(Vec3.op_Multiply(outward, speed), ForceMode.VelocityChange);
            rb.WakeUp();
        }
    }

    private getHandPose(character: VX.Entity.EntityCharacter, isLeft: boolean): HammerPose | null {
        const controller = ModAPI.GetXRControllerTransform(isLeft);
        if (this.alive(controller)) {
            return {
                position: controller.position,
                rotation: Quat.op_Multiply(controller.rotation, this.gripLocalRotation),
            };
        }
        const hand = ModAPI.GetCharacterBody(character, isLeft ? "LeftHand" : "RightHand");
        return this.alive(hand) && hand.valid
            ? { position: hand.worldCenterOfMass, rotation: Quat.op_Multiply(hand.rotation, this.gripLocalRotation) }
            : null;
    }

    private getSwingPose(anchor: HammerPose, elapsed: number): HammerPose {
        const t = Math.max(0, Math.min(1, (elapsed - this.desktopWindup) / this.desktopStrokeDuration));
        const eased = t * t * (3 - 2 * t);
        return {
            position: Vec3.op_Addition(anchor.position, Quat.op_Multiply(anchor.rotation, new Vec3(0.35, -0.35, 0.5))),
            rotation: Quat.op_Multiply(anchor.rotation, Quat.Euler(-35 + eased * 145, -12, -15)),
        };
    }

    private getHeadGeometry(root: CS.UnityEngine.Transform): { offset: CS.UnityEngine.Vector3; radius: number } {
        const mesh = root.GetComponentInChildren(MeshFilterType, true) as CS.UnityEngine.MeshFilter | null;
        if (mesh == null || mesh.sharedMesh == null) return { offset: new Vec3(0, 1.8, 0), radius: 0.65 };
        // The authored hammer's handle runs along +Y; only its top third is the head.
        const bounds = mesh.sharedMesh.bounds;
        const center = new Vec3(bounds.center.x, bounds.max.y - bounds.size.y * 0.18, bounds.center.z);
        const extents = new Vec3(bounds.extents.x, bounds.size.y * 0.18, bounds.extents.z);
        return {
            offset: Vec3.Scale(root.InverseTransformPoint(mesh.transform.TransformPoint(center)), root.lossyScale),
            radius: Math.max(0.15, mesh.transform.TransformVector(extents).magnitude),
        };
    }

    private headPosition(pose: HammerPose, offset: CS.UnityEngine.Vector3): CS.UnityEngine.Vector3 {
        return Vec3.op_Addition(pose.position, Quat.op_Multiply(pose.rotation, offset));
    }

    private getTemplate(props: VX.Mod.JsProperties | null, key: string): CS.UnityEngine.Transform | null {
        const value = props?.Get(key) as CS.UnityEngine.Transform | null;
        return this.alive(value) ? value.transform : null;
    }

    private cloneFx(source: CS.UnityEngine.Transform, pose: HammerPose): CS.UnityEngine.GameObject {
        const fx = UnityObject.Instantiate(source.gameObject) as CS.UnityEngine.GameObject;
        fx.transform.SetParent(null as never as CS.UnityEngine.Transform);
        fx.transform.localScale = source.lossyScale;
        fx.transform.SetPositionAndRotation(pose.position, pose.rotation);
        const colliders = fx.GetComponentsInChildren(PxColliderType, true);
        for (let i = 0; i < colliders.Length; i++) (colliders.get_Item(i) as CS.Px5.Unity.PxCollider).enabled = false;
        return fx;
    }

    private restartFx(fx: CS.UnityEngine.GameObject, hold = false): void {
        fx.SetActive(true);
        const animations = fx.GetComponentsInChildren(AnimationType, true);
        for (let i = 0; i < animations.Length; i++) {
            const animation = animations.get_Item(i) as CS.UnityEngine.Animation;
            animation.Stop();
            // Play the formation once, then keep the fully formed hammer visible.
            animation.wrapMode = hold ? CS.UnityEngine.WrapMode.ClampForever : CS.UnityEngine.WrapMode.Once;
            animation.Play();
        }
        const particles = fx.GetComponentsInChildren(ParticleSystemType, true);
        for (let i = 0; i < particles.Length; i++) {
            const system = particles.get_Item(i) as CS.UnityEngine.ParticleSystem;
            system.Stop(false, CS.UnityEngine.ParticleSystemStopBehavior.StopEmittingAndClear);
            system.Play(false);
        }
    }

    private playHitFx(position: CS.UnityEngine.Vector3, direction: CS.UnityEngine.Vector3): void {
        if (!this.alive(this.hitSource)) return;
        const up = Math.abs(Vec3.Dot(direction, Vec3.up)) > 0.98 ? Vec3.right : Vec3.up;
        const fx = this.cloneFx(this.hitSource, { position, rotation: Quat.LookRotation(direction, up) });
        this.restartFx(fx);
        let duration = 8;
        const particles = fx.GetComponentsInChildren(ParticleSystemType, true);
        for (let i = 0; i < particles.Length; i++) {
            const main = (particles.get_Item(i) as CS.UnityEngine.ParticleSystem).main;
            duration = Math.max(duration, main.duration + 2);
        }
        this.hitEffects.push({ fx, expires: CS.UnityEngine.Time.time + Math.min(duration + 0.5, 15) });
        if (this.hitEffects.length > 16) UnityObject.Destroy(this.hitEffects.shift()!.fx);
    }

    private findCharacter(
        collider: CS.Px5.Unity.PxCollider,
        rb: CS.Px5.Unity.PxRigidBody | null,
        characters: CS.System.Array$1<VX.Entity.EntityCharacter>
    ): VX.Entity.EntityCharacter | null {
        const direct = collider.GetComponentInParent(CharacterType) as VX.Entity.EntityCharacter | null;
        if (this.alive(direct)) return direct;
        for (let i = 0; i < characters.Length; i++) {
            const character = characters.get_Item(i);
            if (this.alive(character) && this.belongsTo(character, collider, rb)) return character;
        }
        return null;
    }

    private belongsTo(
        character: VX.Entity.EntityCharacter,
        collider: CS.Px5.Unity.PxCollider,
        rb: CS.Px5.Unity.PxRigidBody | null
    ): boolean {
        return collider.transform.IsChildOf(character.transform)
            || (this.alive(rb) && rb.valid && (
                ModAPI.CharacterContainsRigidbody(character, rb)
                || ModAPI.IsCharacterCarryingRigidbody(character, rb)
            ));
    }

    private direction(value: CS.UnityEngine.Vector3, fallback: CS.UnityEngine.Vector3): CS.UnityEngine.Vector3 {
        return value.sqrMagnitude > 0.000001 ? value.normalized : fallback.normalized;
    }

    private alive<T extends CS.UnityEngine.Object>(value: T | null): value is T {
        return value != null && !UnityObject.op_Equality(value, null as never as CS.UnityEngine.Object);
    }
}
