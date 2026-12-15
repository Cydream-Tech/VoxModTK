const Vec3 = CS.UnityEngine.Vector3;
const Quat = CS.UnityEngine.Quaternion;
const UnityObject = CS.UnityEngine.Object;
const ModAPI = VX.Mod.ModAPI;
const PropertiesType = puerts.$typeof(VX.Mod.JsProperties);
const ColliderType = puerts.$typeof(CS.Px5.Unity.PxCollider);
const BodyType = puerts.$typeof(CS.Px5.Unity.PxRigidBody);
const ParticleType = puerts.$typeof(CS.UnityEngine.ParticleSystem);

interface ShieldCollisionBridge {
    CollisionIgnoreReason: { EntityAttachment: number; CarryItem: number };
    CollisionIgnoreToken: { Create(owner: CS.UnityEngine.Object, reason: number): unknown };
    CollisionIgnore: {
        Set(a: CS.UnityEngine.GameObject, b: CS.UnityEngine.GameObject, token: unknown, ignore: boolean): void;
        ClearToken(token: unknown): void;
        ClearOwner(ownerId: number): void;
    };
}

interface ShieldBody {
    body: CS.Px5.Unity.PxRigidBody;
    position: CS.UnityEngine.Vector3;
    rotation: CS.UnityEngine.Quaternion;
}

interface ShieldRuntime {
    object: CS.UnityEngine.GameObject;
    tokenOwnerId: number;
    owner: VX.Entity.EntityCharacter;
    bodies: ShieldBody[];
    carried: CS.UnityEngine.GameObject[];
    carryToken: unknown;
}

export class LanternShield {
    private readonly source: CS.UnityEngine.Transform | null;
    private runtime: ShieldRuntime | null = null;
    private readonly collision = (CS.VoxelPlayground.Engine as unknown as { Collision: ShieldCollisionBridge }).Collision;

    public get isActive(): boolean { return this.runtime != null; }

    constructor(private readonly bindTo: VX.Mod.JsComponentProxy) {
        const props = bindTo.GetComponent(PropertiesType) as VX.Mod.JsProperties | null;
        this.source = props?.Get("magicShield") as CS.UnityEngine.Transform | null;
        if (this.alive(this.source)) this.source.gameObject.SetActive(false);
    }

    public start(owner: VX.Entity.EntityCharacter | null): void {
        this.stop();
        if (!this.alive(owner) || !this.alive(this.source)) {
            ModAPI.Log("GreenLantern: shield requires a character and magicShield.");
            return;
        }
        // Generated Puerts bindings omit LayerMask's implicit conversion operators.
        const include = new CS.UnityEngine.LayerMask();
        include.value = -1;
        const exclude = new CS.UnityEngine.LayerMask();
        exclude.value = 0;
        const object = UnityObject.Instantiate(this.source.gameObject) as CS.UnityEngine.GameObject;
        object.SetActive(false);
        object.transform.SetParent(null as never as CS.UnityEngine.Transform);
        object.transform.localScale = this.source.lossyScale;
        object.transform.SetPositionAndRotation(this.center(owner), Quat.identity);
        const colliders = object.GetComponentsInChildren(ColliderType, true);
        const nativeBodies = object.GetComponentsInChildren(BodyType, true);
        if (colliders.Length === 0 || nativeBodies.Length === 0) {
            UnityObject.Destroy(object);
            ModAPI.Log("GreenLantern: magicShield must contain converted Px5 colliders and a kinematic rigidbody.");
            return;
        }
        const layer = VX.Engine.LayerMasksHelper.layerMask_Building.value;
        const bodies: ShieldBody[] = [];
        for (let i = 0; i < nativeBodies.Length; i++) {
            const body = nativeBodies.get_Item(i) as CS.Px5.Unity.PxRigidBody;
            body.enabled = true;
            body.isKinematic = true;
            body.useGravity = false;
            body.detectCollisions = true;
            body.indestructible = true;
            body.hasContactModify = false;
            body.collisionDetectionMode = CS.UnityEngine.CollisionDetectionMode.ContinuousSpeculative;
            body.solverIterations = 32;
            body.solverVelocityIterations = 8;
            body.includeLayers = include;
            body.excludeLayers = exclude;
            body.velocity = Vec3.zero;
            body.angularVelocity = Vec3.zero;
            bodies.push({
                body,
                position: object.transform.InverseTransformPoint(body.transform.position),
                rotation: Quat.op_Multiply(Quat.Inverse(object.transform.rotation), body.transform.rotation),
            });
        }
        for (let i = 0; i < colliders.Length; i++) {
            const collider = colliders.get_Item(i) as CS.Px5.Unity.PxCollider;
            collider.enabled = true;
            collider.isTrigger = false;
            collider.gameObject.layer = layer;
            collider.includeLayers = include;
            collider.excludeLayers = exclude;
            collider.layerOverridePriority = 100;
            collider.hasModifiableContacts = false;
            collider.hardness = Math.max(collider.hardness, VX.Engine.PointDataV2.MAX_HARDNESS);
            collider.UpdateLayer(layer);
        }
        const token = this.collision.CollisionIgnoreToken.Create(object, this.collision.CollisionIgnoreReason.EntityAttachment);
        this.runtime = {
            object, tokenOwnerId: object.GetInstanceID(), owner, bodies, carried: [],
            carryToken: this.collision.CollisionIgnoreToken.Create(object, this.collision.CollisionIgnoreReason.CarryItem),
        };
        object.SetActive(true);
        // Native token ownership also handles voxel colliders regenerated later.
        this.collision.CollisionIgnore.Set(object, owner.gameObject, token, true);
        const ownerBodies = ModAPI.GetEntityRigidbodies(owner);
        for (let i = 0; i < ownerBodies.Length; i++) {
            const body = ownerBodies.get_Item(i);
            if (this.validBody(body)) this.collision.CollisionIgnore.Set(object, body.gameObject, token, true);
        }
        this.syncCarried();
        const particles = object.GetComponentsInChildren(ParticleType, true);
        for (let i = 0; i < particles.Length; i++) {
            const particle = particles.get_Item(i) as CS.UnityEngine.ParticleSystem;
            particle.Stop(false, CS.UnityEngine.ParticleSystemStopBehavior.StopEmittingAndClear);
            particle.Play(false);
        }
    }

    public update(owner: VX.Entity.EntityCharacter | null): void {
        if (this.runtime == null) return;
        if (!this.alive(owner) || owner !== this.runtime.owner || !this.alive(this.runtime.object)) {
            this.stop();
            return;
        }
        this.syncCarried();
        this.syncPose();
    }

    public fixedUpdate(): void {
        if (this.runtime == null) return;
        if (!this.alive(this.runtime.owner) || !this.alive(this.runtime.object)) {
            this.stop();
            return;
        }
        this.syncPose();
    }

    public stop(): void {
        const runtime = this.runtime;
        this.runtime = null;
        if (runtime == null) return;
        // Clear only this construct's tokens, never the player's other ignore reasons.
        this.collision.CollisionIgnore.ClearOwner(runtime.tokenOwnerId);
        if (this.alive(runtime.object)) {
            runtime.object.SetActive(false);
            UnityObject.Destroy(runtime.object);
        }
    }

    private syncPose(): void {
        const runtime = this.runtime!;
        const center = this.center(runtime.owner);
        runtime.object.transform.SetPositionAndRotation(center, Quat.identity);
        for (const saved of runtime.bodies) {
            if (!this.validBody(saved.body)) continue;
            // A kinematic target, rather than a dynamic mass/force contest, makes
            // the barrier immovable even when very heavy ragdoll limbs hit it.
            saved.body.MovePose(runtime.object.transform.TransformPoint(saved.position), saved.rotation);
        }
    }

    private syncCarried(): void {
        const runtime = this.runtime!;
        const next: CS.UnityEngine.GameObject[] = [];
        for (const isLeft of [true, false]) {
            const body = ModAPI.GetCharacterCarriedRigidbody(runtime.owner, isLeft);
            if (this.validBody(body) && next.indexOf(body.gameObject) < 0) next.push(body.gameObject);
        }
        if (next.length === runtime.carried.length && next.every(object => runtime.carried.indexOf(object) >= 0)) return;
        this.collision.CollisionIgnore.ClearToken(runtime.carryToken);
        for (const object of next) this.collision.CollisionIgnore.Set(runtime.object, object, runtime.carryToken, true);
        runtime.carried = next;
    }

    private center(owner: VX.Entity.EntityCharacter): CS.UnityEngine.Vector3 {
        const head = ModAPI.GetCharacterBody(owner, "Head");
        if (this.validBody(head)) return head.worldCenterOfMass;
        const torso = ModAPI.GetCharacterBody(owner, "Torso");
        return this.validBody(torso) ? Vec3.op_Addition(torso.worldCenterOfMass, new Vec3(0, 0.65, 0))
            : Vec3.op_Addition(owner.transform.position, new Vec3(0, 1.6, 0));
    }

    private validBody(value: CS.Px5.Unity.PxRigidBody | null): value is CS.Px5.Unity.PxRigidBody {
        return this.alive(value) && value.valid;
    }
    private alive<T extends CS.UnityEngine.Object>(value: T | null): value is T {
        return value != null && !UnityObject.op_Equality(value, null as never as CS.UnityEngine.Object);
    }
}
