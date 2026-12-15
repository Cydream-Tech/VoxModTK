const ModAPI = VX.Mod.ModAPI;
const Vec3 = CS.UnityEngine.Vector3;
const JointType = puerts.$typeof(CS.Px5.Unity.PxD6Joint);
const CharacterType = puerts.$typeof(VX.Entity.EntityCharacter);
const Motion = CS.UnityEngine.ConfigurableJointMotion;
const { field, defineGameplayModule, bindGameplayModule } = VX.GameplayNetworking;
const MAX_PASSENGERS = 16;
const definition = defineGameplayModule({
    state: {
        departureAt: field.number(-1),
        origin: field.numberArray({ maxLength: 3, default: [0, 0, 0] }),
        ids: field.stringArray({ maxLength: MAX_PASSENGERS }),
        anchors: field.numberArray({ maxLength: MAX_PASSENGERS * 3 }),
    },
});
type TrainNetwork = ReturnType<typeof createNetwork>;
type PassengerState = typeof definition.initialState;
type PendingPassenger = {
    character: VX.Entity.EntityCharacter;
    worldToTrain: CS.UnityEngine.Matrix4x4;
};
type Passenger = {
    id: string;
    anchor: CS.UnityEngine.Vector3;
    character: VX.Entity.EntityCharacter | null;
    animationSpeed: number;
    joint: VX.Mod.ModSharedJoint | null;
    collision: VX.Mod.ModCollisionExclusion | null;
};

function createNetwork(proxy: VX.Mod.JsComponentProxy) {
    return bindGameplayModule(proxy, "train", proxy.context.moduleAddress, 1, definition);
}

/** One timetable, local kinematic motion, and shared native passenger joints. */
export class Train {
    private readonly bindTo: VX.Mod.JsComponentProxy;
    private trainRigidbody: CS.Px5.Unity.PxRigidBody | null = null;
    private spawnPoints: CS.UnityEngine.Transform | null = null;
    private network: TrainNetwork | null = null;
    private passengers: Passenger[] = [];
    private pendingPassengers: PendingPassenger[] = [];
    private enabled = true;
    private destroyed = false;
    private started = false;
    private spawned = false;
    private generation = 0;
    private elapsedTime = 0;
    private origin: CS.UnityEngine.Vector3 | null = null;
    private readonly speed = 5.2;
    private readonly startDelaySeconds = 10;
    private readonly spawnCharacterIds = [
        "Characters/Worker 1",
        "Characters/Worker 2",
        "Characters/Soldier Normal 1",
        "Characters/Soldier Normal 2",
    ];

    constructor(bindTo: VX.Mod.JsComponentProxy) {
        this.bindTo = bindTo;
        bindTo.onStart = () => {
            const props = bindTo.GetComponent(puerts.$typeof(VX.Mod.JsProperties)) as VX.Mod.JsProperties | null;
            this.spawnPoints = props?.Get("SpawnPoints") as CS.UnityEngine.Transform | null
                ?? bindTo.transform.Find("SpawnPoints");
            this.started = true;
        };
        bindTo.onEnable = () => {
            this.enabled = true;
            this.network?.presentCurrentState();
        };
        bindTo.onFixedUpdate = dt => this.onFixedUpdate(dt);
        bindTo.onDisable = () => this.onDisable();
        bindTo.onDestroy = () => {
            this.onDisable();
            this.destroyed = true;
            this.network?.dispose();
            this.network = null;
        };
    }

    private onFixedUpdate(dt: number): void {
        if (!this.enabled || this.destroyed || !this.started) return;
        const context = this.bindTo.context;
        const entity = context.entity;
        if (!entity || (!context.isSolo && !context.isReady)) return;
        this.trainRigidbody = ModAPI.GetEntityMainRigidbody(entity);
        const body = this.trainRigidbody;
        if (!this.bodyReady(body)) return;

        if (!context.isSolo && !this.network && context.moduleAddress) {
            this.network = createNetwork(this.bindTo);
            this.network.onStateChanged = state => this.presentPassengers(state);
            this.network.presentCurrentState();
        }
        if (!context.isSolo && (!this.network || this.network.isClosed)) return;

        if (!this.origin) this.origin = new Vec3(body.position.x, body.position.y, body.position.z);
        if (this.network && context.isHost && this.network.state.departureAt < 0) {
            const p = body.position;
            this.network.setState({ departureAt: this.network.hostTime + this.startDelaySeconds,
                origin: [p.x, p.y, p.z], ids: [], anchors: [] });
        }
        if (context.isSolo || context.isHost) {
            if (!this.spawned) this.spawnCharacters();
            this.resolvePendingPassengers();
        }
        this.attachPassengers();

        this.elapsedTime += dt;
        const state = this.network?.state;
        if (this.network && (!this.network.hasState || state!.departureAt < 0)) return;
        const movingSeconds = this.network
            ? this.network.hostTime - state!.departureAt : this.elapsedTime - this.startDelaySeconds;
        if (movingSeconds <= 0) return;
        // Authored kinematic carriers can have no motion adapter at all.
        const info = ModAPI.GetEntityNetworkInfo(entity);
        if (!context.isSolo && !body.isKinematic && info?.SimulationOwner && !info.IsPhysicsReady) return;
        const origin = state ? new Vec3(state.origin[0], state.origin[1], state.origin[2]) : this.origin;
        body.MovePosition(new Vec3(origin.x + this.speed * movingSeconds, origin.y, origin.z));
    }

    private spawnCharacters(): void {
        this.spawned = true;
        if (!this.spawnPoints) return;
        const generation = this.generation;
        for (let i = 0; i < Math.min(this.spawnPoints.childCount, MAX_PASSENGERS); i++) {
            const point = this.spawnPoints.GetChild(i);
            const worldToTrain = this.trainRigidbody!.transform.worldToLocalMatrix;
            const id = this.spawnCharacterIds[Math.floor(Math.random() * this.spawnCharacterIds.length)];
            ModAPI.SpawnItem(id, point.position, point.rotation, (root, error) => {
                if (error || !this.alive(root)) {
                    CS.UnityEngine.Debug.LogWarning(`[Train] Failed to spawn ${id}: ${error}`);
                    return;
                }
                const character = root.GetComponentInChildren(CharacterType, true) as VX.Entity.EntityCharacter | null;
                if (!this.alive(character)) return;
                if (generation !== this.generation || !this.enabled || this.destroyed) {
                    this.despawnPassenger(character);
                    return;
                }
                const ai = (CS.VoxelPlayground as any).AI;
                const controller = character.GetComponent(puerts.$typeof(ai.AIController)) as any;
                controller?.SetBlockState(ai.AIController.BlockState.Disabled);
                this.pendingPassengers.push({ character, worldToTrain });
            });
        }
    }

    private resolvePendingPassengers(): void {
        let changed = false;
        for (let i = this.pendingPassengers.length - 1; i >= 0; i--) {
            const pending = this.pendingPassengers[i];
            const character = pending.character;
            if (!this.alive(character)) {
                this.pendingPassengers.splice(i, 1);
                continue;
            }
            const body = ModAPI.GetCharacterBody(character, "Hip");
            const info = ModAPI.GetEntityNetworkInfo(character);
            if (!info || !this.bodyReady(body) || !ModAPI.GetBodyNetworkRef(body)) continue;
            this.pendingPassengers.splice(i, 1);
            this.passengers.push({
                id: info.Id,
                // Async spawning can finish after departure; retain its original seat frame.
                anchor: pending.worldToTrain.MultiplyPoint3x4(body.position),
                character: null, animationSpeed: 0, joint: null, collision: null,
            });
            changed = true;
        }
        if (changed) this.publishPassengers();
    }

    private publishPassengers(): void {
        const anchors: number[] = [];
        for (const passenger of this.passengers) anchors.push(passenger.anchor.x, passenger.anchor.y, passenger.anchor.z);
        this.network?.setState({
            ...this.network.state,
            ids: this.passengers.map(passenger => passenger.id),
            anchors,
        });
    }

    private presentPassengers(state: PassengerState): void {
        if (!this.enabled) return;
        for (const passenger of this.passengers) {
            if (!state.ids.includes(passenger.id)) this.releasePassenger(passenger);
        }
        this.passengers = state.ids.map((id, i) => this.passengers.find(passenger => passenger.id === id) ?? {
            id, anchor: new Vec3(state.anchors[i * 3], state.anchors[i * 3 + 1], state.anchors[i * 3 + 2]),
            character: null, animationSpeed: 0, joint: null, collision: null,
        });
    }

    private attachPassengers(): void {
        const train = this.trainRigidbody!;
        if (!ModAPI.GetBodyNetworkRef(train)) return;
        for (const passenger of this.passengers) {
            if (passenger.joint) continue;
            const character = ModAPI.ResolveEntity(passenger.id) as VX.Entity.EntityCharacter | null;
            if (!this.alive(character)) continue;
            const body = ModAPI.GetCharacterBody(character, "Hip");
            if (!this.bodyReady(body) || !ModAPI.GetBodyNetworkRef(body)) continue;

            // Replicas use the host's train-local anchor, never a delayed NPC world pose.
            const joint = train.gameObject.AddComponent(JointType) as CS.Px5.Unity.PxD6Joint;
            joint.enabled = false;
            joint.autoConfigureConnectedAnchor = false;
            joint.connectedBody = body;
            joint.anchor = passenger.anchor;
            joint.connectedAnchor = Vec3.zero;
            joint.xMotion = joint.yMotion = joint.zMotion = Motion.Locked;
            joint.angularXMotion = joint.angularYMotion = joint.angularZMotion = Motion.Free;
            joint.breakForce = joint.breakTorque = Number.POSITIVE_INFINITY;
            try {
                passenger.joint = ModAPI.RegisterSharedJoint(this.bindTo, joint);
                passenger.collision = ModAPI.IgnoreEntityCollision(this.bindTo, this.bindTo.context.entity, character);
                passenger.character = character;
                const animated = character as VX.Entity.EntityCharacter & { minimalSpeedForMoveAnimation: number };
                passenger.animationSpeed = animated.minimalSpeedForMoveAnimation;
                animated.minimalSpeedForMoveAnimation = 5;
            } catch (error) {
                if (passenger.joint) passenger.joint.Dispose();
                else CS.UnityEngine.Object.Destroy(joint);
                passenger.joint = null;
                passenger.collision?.Dispose();
                passenger.collision = null;
                CS.UnityEngine.Debug.LogWarning(`[Train] Cannot attach passenger ${passenger.id}: ${error}`);
            }
        }
    }

    private releasePassenger(passenger: Passenger): void {
        passenger.joint?.Dispose();
        passenger.collision?.Dispose();
        if (this.alive(passenger.character)) {
            (passenger.character as VX.Entity.EntityCharacter & { minimalSpeedForMoveAnimation: number })
                .minimalSpeedForMoveAnimation = passenger.animationSpeed;
        }
    }

    private onDisable(): void {
        if (!this.enabled) return;
        this.enabled = false;
        this.generation++;
        const managesPassengers = this.bindTo.context.isSolo || this.bindTo.context.isHost;
        for (const passenger of this.passengers) {
            this.releasePassenger(passenger);
            if (managesPassengers) this.despawnPassenger(ModAPI.ResolveEntity(passenger.id));
        }
        if (managesPassengers) {
            for (const pending of this.pendingPassengers) this.despawnPassenger(pending.character);
        }
        this.passengers = [];
        this.pendingPassengers = [];
        this.spawned = false;
        this.origin = null;
        this.elapsedTime = 0;
        if (managesPassengers && this.network && !this.network.isClosed) {
            this.network.setState({ ...this.network.state, departureAt: -1, ids: [], anchors: [] });
        }
    }

    private despawnPassenger(character: VX.Entity.Entity | null): void {
        if (!this.alive(character)) return;
        const info = ModAPI.GetEntityNetworkInfo(character);
        if (info) ModAPI.DespawnEntity(new VX.Mod.ModActionSource(info.Id, info.OwnerPlayerId), character);
    }

    private bodyReady(body: CS.Px5.Unity.PxRigidBody | null): body is CS.Px5.Unity.PxRigidBody {
        return this.alive(body) && body.valid && body.detectCollisions;
    }

    private alive<T extends CS.UnityEngine.Object>(value: T | null): value is T {
        return value != null && !CS.UnityEngine.Object.op_Equality(value, null as never);
    }
}
