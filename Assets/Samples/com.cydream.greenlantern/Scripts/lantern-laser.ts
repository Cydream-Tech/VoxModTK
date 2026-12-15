const Vec3 = CS.UnityEngine.Vector3;
const Quat = CS.UnityEngine.Quaternion;
const UnityObject = CS.UnityEngine.Object;
const ModAPI = VX.Mod.ModAPI;
const PxPhysics = CS.Px5.Unity.PxPhysics;
const PropertiesType = puerts.$typeof(VX.Mod.JsProperties);
const CharacterType = puerts.$typeof(VX.Entity.EntityCharacter);
const VoxelType = puerts.$typeof(VX.Destruction.VoxelDestructor);
const ParticleType = puerts.$typeof(CS.UnityEngine.ParticleSystem);
const ColliderType = puerts.$typeof(CS.Px5.Unity.PxCollider);

interface LaserPose {
    origin: CS.UnityEngine.Vector3;
    forward: CS.UnityEngine.Vector3;
    rotation: CS.UnityEngine.Quaternion;
}

interface LaserFx {
    object: CS.UnityEngine.GameObject;
    scale: CS.UnityEngine.Vector3;
    particles: CS.UnityEngine.ParticleSystem[];
}

interface LaserRuntime {
    owner: VX.Entity.EntityCharacter;
    isLeft: boolean;
    desktop: boolean;
    beam: LaserFx;
    begin: LaserFx | null;
    hit: LaserFx | null;
    victim: VX.Entity.EntityCharacter | null;
    victimBody: CS.Px5.Unity.PxRigidBody | null;
    pushDirection: CS.UnityEngine.Vector3;
    lastRayTime: number;
    nextHitPulseTime: number;
    soundOwner: CS.UnityEngine.Transform | null;
}

export class LanternLaser {
    private readonly beamSource: CS.UnityEngine.Transform | null;
    private readonly beginSource: CS.UnityEngine.Transform | null;
    private readonly hitSource: CS.UnityEngine.Transform | null;
    private readonly loopSound: CS.Sonity.SoundEvent | null;
    private runtime: LaserRuntime | null = null;
    private readonly range = 80;
    // The two authored mesh layers span local -Z from 0 to -10m.
    private readonly referenceLength = 10;
    private readonly beamRotation = Quat.Euler(0, 180, 0);
    private readonly pushSpeed = 28.75;
    private readonly damageInterval = 0.035;
    private readonly damageRadius = 0.7;
    private readonly hitPulseInterval = 0.18;
    private nextDamageTime = 0;

    constructor(private readonly bindTo: VX.Mod.JsComponentProxy) {
        const props = bindTo.GetComponent(PropertiesType) as VX.Mod.JsProperties | null;
        this.beamSource = props?.Get("laserFX") as CS.UnityEngine.Transform | null;
        this.beginSource = props?.Get("laserBeginFX") as CS.UnityEngine.Transform | null;
        this.hitSource = props?.Get("laserHitFX") as CS.UnityEngine.Transform | null;
        this.loopSound = props?.Get("laserLoopSound") as CS.Sonity.SoundEvent | null;
        for (const source of [this.beamSource, this.beginSource, this.hitSource]) {
            if (this.alive(source)) source.gameObject.SetActive(false);
        }
    }

    public get isActive(): boolean { return this.runtime != null; }

    public start(character: VX.Entity.EntityCharacter | null, isLeft: boolean, desktop = false): void {
        this.stop();
        if (!this.alive(character) || !this.alive(this.beamSource)) {
            ModAPI.Log("GreenLantern: laser requires a character and laserFX.");
            return;
        }
        this.runtime = {
            owner: character, isLeft, desktop,
            beam: this.cloneFx(this.beamSource),
            begin: this.alive(this.beginSource) ? this.cloneFx(this.beginSource) : null,
            hit: this.alive(this.hitSource) ? this.cloneFx(this.hitSource) : null,
            victim: null, victimBody: null, pushDirection: Vec3.forward,
            lastRayTime: Number.NEGATIVE_INFINITY, nextHitPulseTime: 0,
            soundOwner: null,
        };
    }

    public update(character: VX.Entity.EntityCharacter | null, deltaTime: number): void {
        const runtime = this.runtime;
        if (runtime == null) return;
        if (!this.alive(character) || character !== runtime.owner || !this.alive(runtime.beam.object)) {
            this.stop();
            return;
        }
        const pose = this.getPose(character, runtime.isLeft, runtime.desktop);
        if (pose == null) {
            this.stop();
            return;
        }
        const hit = this.firstHit(character, pose);
        const length = hit == null ? this.range : hit.distance;
        const endpoint = hit == null ? Vec3.op_Addition(pose.origin, Vec3.op_Multiply(pose.forward, length)) : hit.point;
        runtime.beam.object.transform.SetPositionAndRotation(pose.origin, Quat.op_Multiply(pose.rotation, this.beamRotation));
        runtime.beam.object.transform.localScale = new Vec3(
            runtime.beam.scale.x, runtime.beam.scale.y, length / this.referenceLength);
        this.showFx(runtime.beam, length > 0.001);
        if (runtime.begin != null) {
            runtime.begin.object.transform.SetPositionAndRotation(pose.origin, pose.rotation);
            this.showFx(runtime.begin, true);
        }
        if (runtime.soundOwner == null && this.alive(this.loopSound)) {
            runtime.soundOwner = runtime.begin?.object.transform ?? runtime.beam.object.transform;
            ModAPI.PlaySoundOnTransform(this.loopSound, runtime.soundOwner);
        }
        if (runtime.hit != null) {
            runtime.hit.object.transform.SetPositionAndRotation(endpoint, pose.rotation);
            const wasVisible = runtime.hit.object.activeSelf;
            this.showFx(runtime.hit, hit != null);
            if (hit != null && !wasVisible) runtime.nextHitPulseTime = CS.UnityEngine.Time.time + this.hitPulseInterval;
            if (hit != null && CS.UnityEngine.Time.time >= runtime.nextHitPulseTime) {
                // The authored impact ring is one-shot; emit repeated rings without
                // restarting its animation every rendered frame.
                for (const particle of runtime.hit.particles) {
                    if (!particle.isPlaying) particle.Play(false);
                    particle.Emit(1);
                }
                runtime.nextHitPulseTime = CS.UnityEngine.Time.time + this.hitPulseInterval;
            }
        }

        const victim = hit == null ? null : this.findCharacter(hit);
        if (victim !== runtime.victim) {
            runtime.victim = victim;
            runtime.victimBody = this.alive(victim) ? this.getPushBody(victim) : null;
            runtime.pushDirection = pose.forward;
            if (this.alive(victim)) {
                const state = ModAPI.GetCharacterCurrentState(victim) as unknown as { GetType(): { Name: string } } | null;
                if (state == null || state.GetType().Name !== "DeadState") ModAPI.SetCharacterCurrentState(victim, "KnockedOut");
            }
        } else if (victim != null) {
            runtime.pushDirection = this.direction(
                Vec3.Lerp(runtime.pushDirection, pose.forward, Math.max(0, Math.min(1, deltaTime / 0.1))),
                pose.forward);
        }
        runtime.lastRayTime = CS.UnityEngine.Time.time;
        if (hit != null && victim == null && CS.UnityEngine.Time.time >= this.nextDamageTime) {
            this.nextDamageTime = CS.UnityEngine.Time.time + this.damageInterval;
            this.damageEnvironment(character, hit, pose.forward);
        }
    }

    public fixedUpdate(): void {
        const runtime = this.runtime;
        if (runtime == null || !this.alive(runtime.owner) || !this.alive(runtime.victim)
            || !this.validBody(runtime.victimBody) || CS.UnityEngine.Time.time - runtime.lastRayTime > 0.1) return;
        const body = runtime.victimBody;
        body.isKinematic = false;
        body.maxLinearVelocity = Math.max(body.maxLinearVelocity, this.pushSpeed * 1.5);
        body.velocity = Vec3.op_Multiply(runtime.pushDirection, this.pushSpeed);
        body.WakeUp();
    }

    public stop(): void {
        if (this.runtime == null) return;
        if (this.alive(this.loopSound) && this.alive(this.runtime.soundOwner)) {
            ModAPI.StopSoundOnTransform(this.loopSound, this.runtime.soundOwner);
        }
        for (const fx of [this.runtime.beam, this.runtime.begin, this.runtime.hit]) {
            if (fx != null && this.alive(fx.object)) {
                fx.object.SetActive(false);
                UnityObject.Destroy(fx.object);
            }
        }
        // No final damage, blast, or velocity impulse on release.
        this.runtime = null;
    }

    private getPose(character: VX.Entity.EntityCharacter, isLeft: boolean, desktop = false): LaserPose | null {
        const hand = ModAPI.GetCharacterBody(character, isLeft ? "LeftHand" : "RightHand");
        if (desktop) {
            const camera = ModAPI.GetMainCamera();
            if (!this.alive(camera)) return null;
            const view = camera.transform;
            const ray = { origin: view.position, forward: view.forward, rotation: view.rotation };
            const hit = this.firstHit(character, ray);
            const target = hit?.point ?? Vec3.op_Addition(view.position, Vec3.op_Multiply(view.forward, this.range));
            const origin = this.validBody(hand) ? hand.worldCenterOfMass : view.position;
            const forward = this.direction(Vec3.op_Subtraction(target, origin), view.forward);
            const up = Math.abs(Vec3.Dot(forward, Vec3.up)) > 0.98 ? Vec3.right : Vec3.up;
            // The second ray in update starts at the muzzle, so nearby cover still blocks the beam.
            return { origin, forward, rotation: Quat.LookRotation(forward, up) };
        }
        const controller = ModAPI.GetXRControllerTransform(isLeft);
        const camera = ModAPI.GetMainCamera();
        const position = this.validBody(hand) ? hand.worldCenterOfMass
            : this.alive(controller) ? controller.position : null;
        if (position == null) return null;
        const fallback = camera != null ? camera.transform.forward
            : this.validBody(hand) ? hand.transform.forward : this.bindTo.transform.forward;
        const forward = this.direction(this.alive(controller) && controller.gameObject.activeInHierarchy ? controller.forward : fallback, Vec3.forward);
        const up = Math.abs(Vec3.Dot(forward, Vec3.up)) > 0.98 ? Vec3.right : Vec3.up;
        return {
            origin: Vec3.op_Addition(position, Vec3.op_Multiply(forward, 0.08)),
            forward, rotation: Quat.LookRotation(forward, up),
        };
    }

    private firstHit(character: VX.Entity.EntityCharacter, pose: LaserPose): CS.Px5.UnityExtensions.RaycastHit | null {
        const hits = PxPhysics.RaycastAll(pose.origin, pose.forward, this.range,
            VX.Engine.LayerMasksHelper.bulletHitLayerMask.value, CS.UnityEngine.QueryTriggerInteraction.Ignore);
        let chosen: CS.Px5.UnityExtensions.RaycastHit | null = null;
        for (let i = 0; i < hits.Length; i++) {
            const hit = hits.get_Item(i);
            if (!this.alive(hit.collider) || !Number.isFinite(hit.distance) || hit.distance < 0 || hit.distance > this.range
                || !this.finite(hit.point)) continue;
            const body = this.validBody(hit.rigidbody) ? hit.rigidbody : hit.collider.attachedRigidbody;
            if (hit.collider.transform.IsChildOf(character.transform)) continue;
            if (this.validBody(body) && (ModAPI.CharacterContainsRigidbody(character, body)
                || ModAPI.IsCharacterCarryingRigidbody(character, body))) continue;
            if (chosen == null || hit.distance < chosen.distance) chosen = hit;
        }
        return chosen;
    }

    private damageEnvironment(character: VX.Entity.EntityCharacter, hit: CS.Px5.UnityExtensions.RaycastHit, direction: CS.UnityEngine.Vector3): void {
        const colliders = PxPhysics.OverlapSphere(hit.point, this.damageRadius,
            VX.Engine.LayerMasksHelper.bulletHitLayerMask.value, CS.UnityEngine.QueryTriggerInteraction.Ignore);
        const seen = new Set<number>();
        const candidates: CS.Px5.Unity.PxCollider[] = [hit.collider];
        for (let i = 0; i < colliders.Length; i++) candidates.push(colliders.get_Item(i));
        for (const collider of candidates) {
            if (!this.alive(collider) || collider.transform.IsChildOf(character.transform)) continue;
            const body = collider.attachedRigidbody;
            if (this.validBody(body) && (ModAPI.CharacterContainsRigidbody(character, body)
                || ModAPI.IsCharacterCarryingRigidbody(character, body))) continue;
            if (this.findCharacter({ collider, rigidbody: body }) != null) continue;
            const voxel = collider.GetComponentInParent(VoxelType) as VX.Destruction.VoxelDestructor | null;
            if (!this.alive(voxel) || !ModAPI.IsVoxelDestructible(voxel) || seen.has(voxel.GetInstanceID())) continue;
            seen.add(voxel.GetInstanceID());
            ModAPI.DemolishVoxelSphere(voxel, hit.point, this.damageRadius, 42, direction, Math.PI / 3, 18,
                VX.Engine.PointDataV2.HardnessCap_LaserGun);
            if (this.alive(voxel)) {
                ModAPI.ModifyVoxelProperty(voxel, hit.point, this.damageRadius * 2,
                    VX.Engine.PointDataV2.Property.Temperature, 7, true);
            }
        }
    }

    private findCharacter(hit: { collider: CS.Px5.Unity.PxCollider; rigidbody: CS.Px5.Unity.PxRigidBody | null }): VX.Entity.EntityCharacter | null {
        const direct = hit.collider.GetComponentInParent(CharacterType) as VX.Entity.EntityCharacter | null;
        if (this.alive(direct)) return direct;
        const body = this.validBody(hit.rigidbody) ? hit.rigidbody : hit.collider.attachedRigidbody;
        if (!this.validBody(body)) return null;
        const characters = ModAPI.GetAllCharacters();
        for (let i = 0; i < characters.Length; i++) {
            const character = characters.get_Item(i);
            if (this.alive(character) && ModAPI.CharacterContainsRigidbody(character, body)) return character;
        }
        return null;
    }

    private getPushBody(character: VX.Entity.EntityCharacter): CS.Px5.Unity.PxRigidBody | null {
        for (const name of ["Hip", "Pelvis", "Torso", "Chest"]) {
            const body = ModAPI.GetCharacterBody(character, name);
            if (this.validBody(body)) return body;
        }
        const main = ModAPI.GetEntityMainRigidbody(character);
        return this.validBody(main) ? main : null;
    }

    private cloneFx(source: CS.UnityEngine.Transform): LaserFx {
        const object = UnityObject.Instantiate(source.gameObject) as CS.UnityEngine.GameObject;
        object.SetActive(false);
        object.transform.SetParent(null as never as CS.UnityEngine.Transform);
        object.transform.localScale = source.lossyScale;
        const particles: CS.UnityEngine.ParticleSystem[] = [];
        const systems = object.GetComponentsInChildren(ParticleType, true);
        for (let i = 0; i < systems.Length; i++) particles.push(systems.get_Item(i) as CS.UnityEngine.ParticleSystem);
        const colliders = object.GetComponentsInChildren(ColliderType, true);
        for (let i = 0; i < colliders.Length; i++) (colliders.get_Item(i) as CS.Px5.Unity.PxCollider).enabled = false;
        return { object, scale: source.lossyScale, particles };
    }

    private showFx(fx: LaserFx, visible: boolean): void {
        if (fx.object.activeSelf === visible) return;
        fx.object.SetActive(visible);
        for (const particle of fx.particles) {
            particle.Stop(false, CS.UnityEngine.ParticleSystemStopBehavior.StopEmittingAndClear);
            if (visible) particle.Play(false);
        }
    }

    private direction(value: CS.UnityEngine.Vector3, fallback: CS.UnityEngine.Vector3): CS.UnityEngine.Vector3 {
        return value.sqrMagnitude > 0.0001 ? value.normalized : fallback.normalized;
    }
    private finite(value: CS.UnityEngine.Vector3): boolean {
        return Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z);
    }
    private validBody(value: CS.Px5.Unity.PxRigidBody | null): value is CS.Px5.Unity.PxRigidBody {
        return this.alive(value) && value.valid;
    }
    private alive<T extends CS.UnityEngine.Object>(value: T | null): value is T {
        return value != null && !UnityObject.op_Equality(value, null as never as CS.UnityEngine.Object);
    }
}
