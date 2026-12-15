const ModAPI = VX.Mod.ModAPI;
const Vec3 = CS.UnityEngine.Vector3;
const JointType = puerts.$typeof(CS.Px5.Unity.PxD6Joint);
const Motion = CS.UnityEngine.ConfigurableJointMotion;
const { field, defineGameplayModule, bindGameplayModule } = VX.GameplayNetworking;

const anchorFields = {
    entity: field.string(), slot: field.int(),
    generation: field.numberArray({ maxLength: 5 }),
    point: field.numberArray({ maxLength: 3 })
};
const effects = { jet: field.bool(), reel: field.bool(), smoke: field.int() };
const definition = defineGameplayModule({
    state: {
        controller: field.int(), lastId: field.int(),
        ids: field.intArray({ maxLength: 2 }), hands: field.intArray({ maxLength: 2 }),
        entities: field.stringArray({ maxLength: 2 }), slots: field.intArray({ maxLength: 2 }),
        generations: field.numberArray({ maxLength: 10 }), points: field.numberArray({ maxLength: 6 }),
        lengths: field.numberArray({ maxLength: 2 }), materials: field.intArray({ maxLength: 2 }),
        ...effects
    },
    requests: {
        open: { id: field.int(), hand: field.int(), length: field.number(), material: field.int(), ...anchorFields },
        close: { id: field.int() },
        effects
    },
    inputs: { ropes: { ids: field.intArray({ maxLength: 2 }), lengths: field.numberArray({ maxLength: 2 }) } }
});
type Anchor = VX.GameplayNetworking.Payload<typeof anchorFields>;
type Effects = VX.GameplayNetworking.Payload<typeof effects>;
type State = typeof definition.initialState;
export interface OdmRope extends Anchor {
    id: number;
    hand: number;
    length: number;
    material: number;
}
interface LocalRope { rope: OdmRope; confirmed: boolean; end: () => void }

function bodyReference(anchor: Anchor): VX.Gaming.BodyNetworkRef | null {
    const g = anchor.generation;
    return anchor.entity ? new VX.Gaming.BodyNetworkRef(anchor.entity, anchor.slot, g[0], g[1], g[2], g[3], g[4]) : null;
}
export function resolveOdmAnchor(anchor: Anchor): CS.UnityEngine.Vector3 | null {
    const point = new Vec3(anchor.point[0], anchor.point[1], anchor.point[2]);
    const reference = bodyReference(anchor);
    if (!reference) return point;
    const body = ModAPI.ResolveBody(reference);
    return body?.valid ? body.transform.TransformPoint(point) : null;
}

/** The holder chooses hits immediately; the host only authenticates and distributes rope facts. */
export class OdmNetwork {
    private readonly net;
    private readonly address: string;
    private nextId = 0;
    private current: OdmRope[] = [];
    private readonly local = new Map<number, LocalRope>();
    private readonly physics = new Map<number, { joint: CS.Px5.Unity.PxD6Joint; resource: VX.Mod.ModSharedJoint }>();
    private readonly ended = new Set<number>();
    private readonly pending = new Map<number, number>();
    private issuing: { id: number; completed: boolean } | null = null;
    private lastSample = -Infinity;
    private lastLengths = "";
    private lastEffects = "";
    private effectsAt = -Infinity;
    private presentingInitialState = true;

    constructor(
        private readonly owner: VX.Mod.JsComponentProxy,
        private readonly shot: (rope: OdmRope) => void
    ) {
        this.address = owner.context.moduleAddress;
        const net = this.net = bindGameplayModule(owner, "odm", this.address, 1, definition);
        net.onRequestReceived = (sender, name, value) => {
            if (sender <= 0 || sender !== this.controller() || owner.context.moduleAddress !== this.address)
                return "Not the avatar controller";
            if (name === "close") {
                this.commit(this.current.filter(rope => rope.id !== value.id));
                return null;
            }
            if (!this.sourceValid()) return "Avatar unavailable";
            if (name === "effects") {
                if (value.smoke < 0 || value.smoke > 25) return "Invalid smoke rate";
                this.commit(net.state.controller === sender ? this.current : [], value, false);
                return null;
            }
            if (value.id <= net.state.lastId || (value.hand !== 0 && value.hand !== 1)
                || !this.validLength(value.length) || value.material < 0 || value.material > 65535
                || !this.validAnchor(value)) return "Invalid or stale rope";
            const active = net.state.controller === sender ? this.current : [];
            this.commit([...active.filter(rope => rope.hand !== value.hand), { ...value }], undefined, true, value.id);
            return null;
        };
        net.onInputReceived = (sender, _name, value) => {
            if (!net.isHost || sender !== this.controller() || sender !== net.state.controller || !this.sourceValid()
                || value.ids.length !== value.lengths.length || !value.lengths.every(length => this.validLength(length))) return;
            const ropes = this.current.map(rope => {
                const index = value.ids.indexOf(rope.id);
                return index < 0 ? rope : { ...rope, length: value.lengths[index] };
            });
            if (ropes.some((rope, index) => rope.length !== this.current[index].length)) this.commit(ropes, undefined, false);
        };
        net.onStateChanged = state => {
            const previous = this.current;
            this.current = state.ids.map((id, i) => ({
                id, hand: state.hands[i], entity: state.entities[i], slot: state.slots[i],
                generation: state.generations.slice(i * 5, i * 5 + 5), point: state.points.slice(i * 3, i * 3 + 3),
                length: state.lengths[i], material: state.materials[i]
            }));
            for (const [id, local] of this.local) {
                if (this.current.some(rope => rope.id === id)) local.confirmed = true;
                else if (local.confirmed) this.endLocal(id);
            }
            for (const id of this.ended)
                if (state.lastId >= id && !this.current.some(rope => rope.id === id)) this.ended.delete(id);
            if (!this.presentingInitialState && !owner.context.canReadInput)
                for (const rope of this.current)
                    if (!previous.some(old => old.id === rope.id)) this.shot(rope);
        };
        net.onRequestCompleted = (request, error) => {
            const id = this.pending.get(request) ?? this.issuing?.id;
            this.pending.delete(request);
            if (this.issuing) this.issuing.completed = true;
            if (error && id != null) this.endLocal(id);
        };
        net.onFailed = () => this.clear();
        net.presentCurrentState();
        this.presentingInitialState = false;
    }

    get ready(): boolean { return !this.net.isClosed && this.net.hasState && this.net.lastError === null; }
    get records(): readonly OdmRope[] { return this.current; }
    get presentation(): Effects { return this.ready ? this.net.state : { jet: false, reel: false, smoke: 0 }; }

    create(hand: number, body: CS.Px5.Unity.PxRigidBody | null, point: CS.UnityEngine.Vector3, material: number): OdmRope | null {
        if (!this.ready || !this.owner.context.canReadInput) return null;
        const ref = body ? ModAPI.GetBodyNetworkRef(body) : null;
        // Only fixed scenery may fall back to a world anchor, never a moving unregistered fragment.
        if (body && !ref && !ModAPI.IsFixedWorldBody(body)) return null;
        const anchor = body && ref ? body.transform.InverseTransformPoint(point) : point;
        const character = this.owner.context.character;
        const source = character ? ModAPI.GetCharacterBody(character, "LocoBall") : null;
        if (!source?.valid || !ModAPI.GetBodyNetworkRef(source)) return null;
        const rope: OdmRope = {
            id: this.nextId = Math.max(this.nextId, this.net.state.lastId) + 1, hand, material,
            entity: ref?.EntityId ?? "", slot: ref?.BodyId ?? 0,
            generation: ref ? [ref.Session, ref.Level, ref.Topology, ref.AvatarVersion, ref.BodyGeneration] : [0, 0, 0, 0, 0],
            point: [anchor.x, anchor.y, anchor.z], length: Math.max(0.01, Vec3.Distance(source.transform.position, point))
        };
        return this.validAnchor(rope) && this.validLength(rope.length) && this.getJoint(rope) ? rope : null;
    }

    open(rope: OdmRope, end: () => void): void {
        this.local.set(rope.id, { rope, end, confirmed: false });
        // Local-host completion may run inside request(), before it returns its request ID.
        const previous = this.issuing;
        const issuing = this.issuing = { id: rope.id, completed: false };
        let request: number;
        try { request = this.net.request("open", rope); }
        finally { this.issuing = previous; }
        if (!request) this.endLocal(rope.id);
        else if (!issuing.completed) this.pending.set(request, rope.id);
    }

    close(id: number): void {
        const hadLocal = this.local.delete(id);
        this.ended.add(id);
        this.releasePhysics(id);
        if (hadLocal && this.ready) this.net.request("close", { id });
    }

    update(): void {
        if (!this.ready) { this.clear(); return; }
        if (this.net.isHost) {
            const valid = this.sourceValid() && this.controller() === this.net.state.controller;
            const ropes = valid
                ? this.current.filter(rope => resolveOdmAnchor(rope) !== null) : [];
            if (ropes.length !== this.current.length || (!valid
                && (this.net.state.jet || this.net.state.reel || this.net.state.smoke)))
                this.commit(ropes, valid ? this.net.state : { jet: false, reel: false, smoke: 0 });
        }
        const active = new Map(this.current.filter(rope => !this.ended.has(rope.id)).map(rope => [rope.id, rope]));
        for (const local of this.local.values()) active.set(local.rope.id, local.rope);
        for (const id of this.physics.keys()) if (!active.has(id)) this.releasePhysics(id);
        for (const rope of active.values()) {
            const joint = this.getJoint(rope);
            if (!joint) {
                const local = this.local.get(rope.id);
                if (local) { this.close(rope.id); local.end(); }
                continue;
            }
            const limit = joint.linearLimit;
            if (limit.limit !== rope.length) { limit.limit = rope.length; joint.linearLimit = limit; }
        }
        const ropes = Array.from(this.local.values(), value => value.rope);
        const lengths = ropes.map(rope => Math.round(rope.length * 100) / 100);
        const signature = JSON.stringify([ropes.map(rope => rope.id), lengths]);
        if (ropes.every((rope, i) => this.current.some(remote => remote.id === rope.id
            && Math.round(remote.length * 100) / 100 === lengths[i])))
            this.lastLengths = signature;
        if (ropes.length && signature !== this.lastLengths && this.net.hostTime - this.lastSample >= 0.1) {
            // Repeat until the durable state acknowledges the sample, so a lost final sample recovers.
            if (this.net.sendUnreliableInput("ropes", { ids: ropes.map(rope => rope.id), lengths })) {
                this.lastSample = this.net.hostTime;
            }
        }
    }

    setEffects(value: Effects): void {
        const signature = JSON.stringify(value);
        if (!this.ready || signature === this.lastEffects) return;
        const stopping = !value.jet && !value.reel && value.smoke === 0;
        if (!stopping && this.net.hostTime - this.effectsAt < 0.1) return;
        if (this.net.request("effects", value)) {
            this.lastEffects = signature;
            this.effectsAt = this.net.hostTime;
        }
    }

    getJoint(rope: OdmRope): CS.Px5.Unity.PxD6Joint | null {
        const existing = this.physics.get(rope.id);
        if (existing) return existing.resource.IsClosed ? null : existing.joint;
        if (this.ended.has(rope.id)) return null;
        const character = this.owner.context.character;
        const source = character ? ModAPI.GetCharacterBody(character, "LocoBall") : null;
        const reference = bodyReference(rope);
        const target = reference ? ModAPI.ResolveBody(reference) : null;
        if (!source?.valid || (reference && !target?.valid)) return null;
        const joint = source.gameObject.AddComponent(JointType) as CS.Px5.Unity.PxD6Joint;
        joint.enabled = false;
        joint.autoConfigureConnectedAnchor = false;
        joint.connectedBody = target as CS.Px5.Unity.PxRigidBody;
        joint.connectedAnchor = new Vec3(rope.point[0], rope.point[1], rope.point[2]);
        joint.anchor = Vec3.zero;
        joint.enableCollision = true;
        joint.breakForce = joint.breakTorque = Number.POSITIVE_INFINITY;
        joint.xMotion = joint.yMotion = joint.zMotion = Motion.Limited;
        joint.angularXMotion = joint.angularYMotion = joint.angularZMotion = Motion.Free;
        const limit = joint.linearLimit;
        limit.limit = rope.length; limit.bounciness = 0; limit.contactDistance = 0;
        joint.linearLimit = limit;
        const spring = joint.linearLimitSpring;
        spring.spring = 50000; spring.damper = 500;
        joint.linearLimitSpring = spring;
        try {
            const resource = ModAPI.RegisterSharedJoint(this.owner, joint);
            this.physics.set(rope.id, { joint, resource });
            return joint;
        } catch (error) {
            CS.UnityEngine.Object.Destroy(joint);
            console.warn(`[ODM] Cannot register rope: ${error}`);
            return null;
        }
    }

    disable(): void {
        for (const id of Array.from(this.local.keys())) {
            const end = this.local.get(id)!.end;
            this.close(id); end();
        }
        this.setEffects({ jet: false, reel: false, smoke: 0 });
        if (this.net.isHost && (this.current.length || this.net.state.jet || this.net.state.reel || this.net.state.smoke))
            this.commit([], { jet: false, reel: false, smoke: 0 });
        this.clear();
    }
    dispose(): void { this.disable(); this.net.dispose(); this.pending.clear(); }
    private endLocal(id: number): void {
        const local = this.local.get(id);
        this.local.delete(id);
        this.ended.add(id);
        this.releasePhysics(id);
        local?.end();
    }
    private releasePhysics(id: number): void { this.physics.get(id)?.resource.Dispose(); this.physics.delete(id); }
    private clear(): void {
        for (const id of Array.from(this.local.keys())) this.endLocal(id);
        for (const id of this.physics.keys()) this.releasePhysics(id);
        this.current = [];
    }
    private controller(): number {
        const character = this.owner.context.character;
        return character ? ModAPI.GetEntityNetworkInfo(character)?.OwnerPlayerId ?? 0 : 0;
    }
    private sourceValid(): boolean {
        const c = this.owner.context;
        return this.owner.isActiveAndEnabled && c.isReady && c.moduleAddress === this.address
            && !!c.character && !ModAPI.IsCharacterDead(c.character);
    }
    private validLength(value: number): boolean { return Number.isFinite(value) && value >= 0.01 && value <= 1000; }
    private validAnchor(anchor: Anchor): boolean {
        if (anchor.point.length !== 3 || anchor.generation.length !== 5
            || !anchor.point.every(n => Number.isFinite(n) && Math.abs(n) <= 1000000)
            || !anchor.generation.every(n => Number.isInteger(n) && n >= 0 && n <= 4294967295)
            || anchor.slot < 0 || anchor.slot > 65535) return false;
        if (!anchor.entity) return anchor.slot === 0 && anchor.generation.every(n => n === 0);
        const character = this.owner.context.character;
        return /^[1-9][0-9]{0,18}$/.test(anchor.entity)
            && (!character || anchor.entity !== ModAPI.GetEntityNetworkInfo(character)?.Id)
            && resolveOdmAnchor(anchor) !== null;
    }
    private commit(ropes: readonly OdmRope[], fx: Effects = this.net.state, flush = true, lastId = this.net.state.lastId): void {
        const state: State = {
            controller: this.controller(), lastId,
            ids: ropes.map(r => r.id), hands: ropes.map(r => r.hand),
            entities: ropes.map(r => r.entity), slots: ropes.map(r => r.slot),
            generations: ([] as number[]).concat(...ropes.map(r => Array.from(r.generation))),
            points: ([] as number[]).concat(...ropes.map(r => Array.from(r.point))),
            lengths: ropes.map(r => r.length), materials: ropes.map(r => r.material),
            jet: fx.jet, reel: fx.reel, smoke: fx.smoke
        };
        this.net.setState(state);
        if (flush) this.net.flushState();
    }
}
