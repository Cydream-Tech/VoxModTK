const ModAPI = VX.Mod.ModAPI;
const Vec3 = CS.UnityEngine.Vector3;
const JointType = puerts.$typeof(CS.Px5.Unity.PxD6Joint);
const Motion = CS.UnityEngine.ConfigurableJointMotion;
const { field, defineGameplayModule, bindGameplayModule } = VX.GameplayNetworking;

/** Lifecycle-only diagnostics; no per-frame rope or body motion logging. */
export function traceWeb(owner: VX.Mod.JsComponentProxy, event: string, detail: Record<string, unknown>): void {
    console.log(`[SpidermanTrace] ${JSON.stringify({ peer: owner.context.isHost ? "host" : "client",
        source: owner.context.moduleAddress, frame: CS.UnityEngine.Time.frameCount, event, ...detail })}`);
}

export const MAX_OBJECT_LINKS = 8;
export const WEB_LIFETIME = 60;
const MAX_WEBS = MAX_OBJECT_LINKS + 2;

export interface WebAnchor {
    reference: VX.Gaming.BodyNetworkRef | null;
    point: readonly number[];
}

export interface WebRecord {
    id: number;
    // 0/1: left/right grapple; 2/3: object link fired by the left/right hand.
    kind: number;
    first: WebAnchor;
    second: WebAnchor;
    startedAt: number;
    expiresAt: number;
    length: number;
}

const geometry = {
    entities: field.stringArray({ maxLength: 2 }),
    slots: field.intArray({ maxLength: 2 }),
    references: field.numberArray({ maxLength: 10 }),
    anchors: field.numberArray({ maxLength: 6 })
};
const definition = defineGameplayModule({
    // Ten records occupy 250 array elements, below the engine's 256-element limit.
    state: {
        controller: field.int(), lastId: field.int(),
        ids: field.intArray({ maxLength: MAX_WEBS }),
        kinds: field.intArray({ maxLength: MAX_WEBS }),
        entities: field.stringArray({ maxLength: MAX_WEBS * 2 }),
        slots: field.intArray({ maxLength: MAX_WEBS * 2 }),
        references: field.numberArray({ maxLength: MAX_WEBS * 10 }),
        anchors: field.numberArray({ maxLength: MAX_WEBS * 6 }),
        started: field.numberArray({ maxLength: MAX_WEBS }),
        expires: field.numberArray({ maxLength: MAX_WEBS }),
        lengths: field.numberArray({ maxLength: MAX_WEBS })
    },
    requests: {
        open: { id: field.int(), kind: field.int(), material: field.int(), length: field.number(), ...geometry },
        close: { id: field.int() },
        rope: { id: field.int(), length: field.number() }
    },
    events: { shot: { id: field.int(), material: field.int() } }
});

type WebState = typeof definition.initialState;
type Geometry = VX.GameplayNetworking.Payload<typeof geometry>;
interface LocalWeb {
    record: WebRecord;
    confirmed: boolean;
    end: () => void;
}

function packAnchors(first: WebAnchor, second: WebAnchor): Geometry {
    const entities: string[] = [], slots: number[] = [], references: number[] = [], anchors: number[] = [];
    for (const anchor of [first, second]) {
        const ref = anchor.reference;
        entities.push(ref ? ref.EntityId : "");
        slots.push(ref ? ref.BodyId : 0);
        references.push(...(ref
            ? [ref.Session, ref.Level, ref.Topology, ref.AvatarVersion, ref.BodyGeneration]
            : [0, 0, 0, 0, 0]));
        anchors.push(...anchor.point);
    }
    return { entities, slots, references, anchors };
}

function unpackAnchor(value: Geometry, index: number): WebAnchor {
    const r = index * 5;
    return {
        reference: value.entities[index] === "" ? null : new VX.Gaming.BodyNetworkRef(
            value.entities[index], value.slots[index], value.references[r], value.references[r + 1],
            value.references[r + 2], value.references[r + 3], value.references[r + 4]),
        point: value.anchors.slice(index * 3, index * 3 + 3)
    };
}

function unpackState(state: WebState): WebRecord[] {
    return state.ids.map((id, index) => {
        const value = {
            entities: state.entities.slice(index * 2, index * 2 + 2),
            slots: state.slots.slice(index * 2, index * 2 + 2),
            references: state.references.slice(index * 10, index * 10 + 10),
            anchors: state.anchors.slice(index * 6, index * 6 + 6)
        };
        return { id, kind: state.kinds[index], first: unpackAnchor(value, 0), second: unpackAnchor(value, 1),
            startedAt: state.started[index], expiresAt: state.expires[index], length: state.lengths[index] };
    });
}

export function captureWebAnchor(
    body: CS.Px5.Unity.PxRigidBody | null, worldPoint: CS.UnityEngine.Vector3
): WebAnchor | null {
    const reference = body ? ModAPI.GetBodyNetworkRef(body) : null;
    // Fixed scene geometry need not participate in prop simulation ownership.
    // Never freeze an unregistered dynamic fragment into a world-space anchor.
    if (body && !reference && !ModAPI.IsFixedWorldBody(body)) {
        console.warn("[Spiderman] Endpoint has no stable body registration.");
        return null;
    }
    const point = reference && body ? body.transform.InverseTransformPoint(worldPoint) : worldPoint;
    return { reference, point: [point.x, point.y, point.z] };
}

export function resolveWebAnchor(anchor: WebAnchor): CS.UnityEngine.Vector3 | null {
    const point = new CS.UnityEngine.Vector3(anchor.point[0], anchor.point[1], anchor.point[2]);
    if (!anchor.reference) return point;
    const body = ModAPI.ResolveBody(anchor.reference);
    return body && body.valid ? body.transform.TransformPoint(point) : null;
}

/** Shared facts reconstruct real constraints on every peer. Motion retains per-entity ownership. */
export class SpidermanNetwork {
    private readonly net;
    private nextId = 0;
    private readonly address: string;
    private readonly local = new Map<number, LocalWeb>();
    private readonly pending = new Map<number, (error: string | null) => void>();
    private issuing: ((error: string | null) => void) | null = null;
    private predictedShot = 0;
    private current: WebRecord[] = [];
    private readonly physics = new Map<number, { joint: CS.Px5.Unity.PxD6Joint; resource: VX.Mod.ModSharedJoint }>();
    private readonly ended = new Set<number>();
    private readonly lastRope = new Map<number, { at: number; length: number }>();

    constructor(
        private readonly owner: VX.Mod.JsComponentProxy,
        private readonly shot: (record: WebRecord, material: number) => void
    ) {
        this.address = owner.context.moduleAddress;
        const net = this.net = bindGameplayModule(owner, "webs", this.address, 2, definition);
        net.onRequestReceived = (sender, name, payload) => {
            if (name !== "rope") traceWeb(owner, "host-request", { sender, name, id: payload.id });
            if (sender !== this.controller() || sender <= 0 || owner.context.moduleAddress !== this.address)
                return "The avatar is not controlled by this sender";
            if (name === "rope") {
                if (!this.sourceValid()) return "The avatar is unavailable";
                if (!("length" in payload) || !Number.isFinite(payload.length) || payload.length < 0.01 || payload.length > 1000000)
                    return "Invalid rope length";
                const web = this.current.find(web => web.id === payload.id && web.kind < 2);
                if (!web) return "The grapple has ended";
                this.commit(this.current.map(value => value.id === web.id ? { ...value, length: payload.length } : value), net.state.lastId);
                return null;
            }
            if (name === "close") {
                if (!this.current.some(web => web.id === payload.id)) return "The web has already ended";
                this.commit(this.current.filter(web => web.id !== payload.id), net.state.lastId);
                return null;
            }
            if (!this.sourceValid()) return "The avatar is unavailable";
            if (!("kind" in payload) || payload.id <= net.state.lastId || payload.id <= 0
                || payload.kind < 0 || payload.kind > 3 || payload.material < 0 || payload.material > 65535
                || !Number.isFinite(payload.length) || payload.length < 0.01 || payload.length > 1000000)
                return "Invalid or stale web";
            const error = this.validateGeometry(payload, payload.kind);
            if (error) return error;
            const active = net.state.controller === sender ? this.current : [];
            if (payload.kind >= 2 && active.filter(web => web.kind >= 2).length >= MAX_OBJECT_LINKS)
                return "Too many object links";
            const record: WebRecord = {
                id: payload.id, kind: payload.kind,
                first: unpackAnchor(payload, 0), second: unpackAnchor(payload, 1),
                startedAt: net.hostTime, expiresAt: payload.kind >= 2 ? net.hostTime + WEB_LIFETIME : 0, length: payload.length
            };
            const remaining = active.filter(web => payload.kind >= 2 || web.kind !== payload.kind);
            this.commit([...remaining, record], payload.id);
            net.emit("shot", { id: record.id, material: payload.material });
            return null;
        };
        net.onStateChanged = state => {
            const previous = this.current.map(web => `${web.id}:${web.kind}`).join(",");
            this.current = unpackState(state);
            const current = this.current.map(web => `${web.id}:${web.kind}`).join(",");
            if (previous !== current) traceWeb(owner, "state", { previous, current, lastId: state.lastId });
            for (const [id, local] of Array.from(this.local)) {
                const accepted = this.current.find(web => web.id === id);
                if (accepted) {
                    local.confirmed = true;
                    local.record.startedAt = accepted.startedAt;
                    local.record.expiresAt = accepted.expiresAt;
                } else if (local.confirmed) this.endLocal(id);
            }
        };
        net.onRequestCompleted = (id, error) => {
            const complete = this.pending.get(id) ?? this.issuing;
            this.pending.delete(id);
            complete?.(error);
        };
        net.onEventReceived = (_name, event) => {
            if (event.id <= this.predictedShot) return;
            const record = this.current.find(web => web.id === event.id);
            if (record) this.shot(record, event.material);
        };
        net.onFailed = () => { this.endAllLocal(); this.clearPhysics(); };
        net.presentCurrentState();
    }

    get records(): readonly WebRecord[] { return this.current; }
    get hostTime(): number { return this.net.hostTime; }
    get ready(): boolean { return !this.net.isClosed && this.net.hasState && this.net.lastError === null; }

    create(kind: number, first: WebAnchor, second: WebAnchor): WebRecord | null {
        if (!this.ready || !this.owner.context.canReadInput) return null;
        if (kind >= 2 && Array.from(this.local.values()).filter(web => web.record.kind >= 2).length >= MAX_OBJECT_LINKS)
            return null;
        if (first.reference && second.reference && first.reference.EntityId === second.reference.EntityId
            && first.reference.BodyId === second.reference.BodyId) return null;
        this.nextId = Math.max(this.nextId, this.net.state.lastId) + 1;
        const a = resolveWebAnchor(first), b = resolveWebAnchor(second);
        if (!a || !b) return null;
        const record = { id: this.nextId, kind, first, second, startedAt: this.hostTime,
            expiresAt: kind >= 2 ? this.hostTime + WEB_LIFETIME : 0, length: Math.max(0.01, Vec3.Distance(a, b)) };
        if ((first.reference || second.reference) && !this.getJoint(record)) return null;
        return record;
    }

    open(record: WebRecord, material: number, end: () => void): void {
        if (!this.ready) { end(); return; }
        traceWeb(this.owner, "open", { id: record.id, kind: record.kind,
            first: record.first.reference ? `${record.first.reference.EntityId}/${record.first.reference.BodyId}` : "world",
            second: record.second.reference ? `${record.second.reference.EntityId}/${record.second.reference.BodyId}` : "world" });
        this.local.set(record.id, { record, confirmed: false, end });
        this.predictedShot = Math.max(this.predictedShot, record.id);
        this.issue(() => this.net.request("open", {
            id: record.id, kind: record.kind, material, length: record.length, ...packAnchors(record.first, record.second)
        }), error => {
            if (error) {
                console.warn(`[Spiderman] Web rejected: ${error}`);
                this.endLocal(record.id);
            }
        });
    }

    close(id: number): void {
        const hadLocal = this.local.delete(id);
        traceWeb(this.owner, "close", { id, hadLocal, ready: this.ready });
        this.ended.add(id);
        this.releasePhysics(id);
        if (!hadLocal || !this.ready) return;
        this.issue(() => this.net.request("close", { id }), () => {});
    }

    update(): void {
        if (!this.ready) {
            if (this.net.isClosed || this.net.lastError !== null) {
                this.current = [];
                this.endAllLocal();
                this.clearPhysics();
            }
            return;
        }
        if (this.net.isHost) {
            const records = this.sourceValid() && this.controller() === this.net.state.controller
                ? this.current.filter(web => (web.expiresAt === 0 || this.hostTime < web.expiresAt)
                    && resolveWebAnchor(web.first) !== null && resolveWebAnchor(web.second) !== null)
                : [];
            if (records.length !== this.current.length) this.commit(records, this.net.state.lastId);
        }
        this.updatePhysics();
        for (const [id, local] of Array.from(this.local))
            if (local.record.expiresAt > 0 && this.hostTime >= local.record.expiresAt) {
                this.close(id);
                local.end();
            }
    }

    disable(): void {
        for (const [id, local] of Array.from(this.local)) {
            this.close(id);
            local.end();
        }
        if (this.net.isHost && this.current.length) this.commit([], this.net.state.lastId);
        this.clearPhysics();
    }

    dispose(): void {
        this.disable();
        this.pending.clear();
        this.net.dispose();
        this.current = [];
    }

    getJoint(record: WebRecord): CS.Px5.Unity.PxD6Joint | null {
        if (this.ended.has(record.id)) return null;
        const existing = this.physics.get(record.id);
        if (existing && !existing.resource.IsClosed) return existing.joint;
        if (existing) this.releasePhysics(record.id);
        const first = record.first.reference ? ModAPI.ResolveBody(record.first.reference) : null;
        const second = record.second.reference ? ModAPI.ResolveBody(record.second.reference) : null;
        if (record.first.reference && (!first || !first.valid) || record.second.reference && (!second || !second.valid)) return null;
        const hostBody = second ?? first;
        if (!hostBody) return null;
        const other = second ? first : second;
        const local = second ? record.second : record.first;
        const connected = second ? record.first : record.second;
        const joint = hostBody.gameObject.AddComponent(JointType) as CS.Px5.Unity.PxD6Joint;
        joint.enabled = false;
        joint.autoConfigureConnectedAnchor = false;
        joint.enableCollision = true;
        joint.connectedBody = other as CS.Px5.Unity.PxRigidBody;
        joint.anchor = new Vec3(local.point[0], local.point[1], local.point[2]);
        joint.connectedAnchor = new Vec3(connected.point[0], connected.point[1], connected.point[2]);
        joint.xMotion = joint.yMotion = joint.zMotion = Motion.Limited;
        joint.angularXMotion = joint.angularYMotion = joint.angularZMotion = Motion.Free;
        joint.breakForce = joint.breakTorque = Number.POSITIVE_INFINITY;
        joint.massScale = record.kind < 2 && record.first.reference ? 0.1 : 1;
        const limit = joint.linearLimit;
        limit.limit = record.length; limit.bounciness = 0; limit.contactDistance = 0;
        joint.linearLimit = limit;
        const spring = joint.linearLimitSpring;
        spring.spring = record.kind < 2 ? 50000 : 90000;
        spring.damper = record.kind < 2 ? 500 : 0;
        joint.linearLimitSpring = spring;
        try {
            const resource = ModAPI.RegisterSharedJoint(this.owner, joint);
            this.physics.set(record.id, { joint, resource });
            traceWeb(this.owner, "joint-create", { id: record.id, kind: record.kind,
                joint: joint.GetInstanceID(), body: hostBody.name, connected: other?.name ?? "world" });
        } catch (error) {
            CS.UnityEngine.Object.Destroy(joint);
            console.warn(`[Spiderman] Cannot register shared web: ${error}`);
            return null;
        }
        return joint;
    }

    setRopeLength(record: WebRecord, length: number): void {
        record.length = length;
        const previous = this.lastRope.get(record.id);
        if (previous && (this.hostTime - previous.at < 0.1 || Math.abs(previous.length - length) < 0.005)) return;
        this.lastRope.set(record.id, { at: this.hostTime, length });
        if (this.ready && this.local.has(record.id))
            this.issue(() => this.net.request("rope", { id: record.id, length }), () => {});
    }

    private updatePhysics(): void {
        const records = new Map(this.current.filter(web => !this.ended.has(web.id)).map(web => [web.id, web]));
        for (const local of this.local.values()) if (!records.has(local.record.id)) records.set(local.record.id, local.record);
        for (const id of this.physics.keys()) if (!records.has(id)) this.releasePhysics(id);
        for (const web of records.values()) {
            const joint = this.getJoint(web);
            if (!joint) continue;
            const predicted = this.local.get(web.id);
            const length = web.kind >= 2 ? Math.max(0.25, web.length - 0.7 * Math.max(0, this.hostTime - web.startedAt))
                : predicted ? predicted.record.length : web.length;
            if (Math.abs(joint.linearLimit.limit - length) < 0.0001) continue;
            const limit = joint.linearLimit; limit.limit = length; joint.linearLimit = limit;
        }
    }
    private releasePhysics(id: number): void {
        const physical = this.physics.get(id);
        if (physical) traceWeb(this.owner, "joint-dispose", { id, joint: physical.joint.GetInstanceID(), closed: physical.resource.IsClosed });
        physical?.resource.Dispose();
        this.physics.delete(id); this.lastRope.delete(id);
    }
    private clearPhysics(): void { for (const id of this.physics.keys()) this.releasePhysics(id); }

    private issue(send: () => number, completed: (error: string | null) => void): void {
        let synchronous = false;
        const complete = (error: string | null) => { synchronous = true; completed(error); };
        const previous = this.issuing;
        this.issuing = complete;
        let id: number;
        try { id = send(); }
        finally { this.issuing = previous; }
        if (!id) completed("Web request could not be sent");
        else if (!synchronous) this.pending.set(id, complete);
    }

    private endLocal(id: number): void {
        const local = this.local.get(id);
        this.local.delete(id);
        this.ended.add(id);
        this.releasePhysics(id);
        local?.end();
    }

    private endAllLocal(): void {
        for (const id of Array.from(this.local.keys())) this.endLocal(id);
    }

    private controller(): number {
        const character = this.owner.context.character;
        return character ? ModAPI.GetEntityNetworkInfo(character)?.OwnerPlayerId ?? 0 : 0;
    }

    private sourceValid(): boolean {
        const context = this.owner.context;
        return this.owner.isActiveAndEnabled && context.isReady && context.moduleAddress === this.address
            && !!context.character && !ModAPI.IsCharacterDead(context.character);
    }

    private validateGeometry(value: Geometry, kind: number): string | null {
        if (value.entities.length !== 2 || value.slots.length !== 2
            || value.references.length !== 10 || value.anchors.length !== 6
            || !value.anchors.every(number => Number.isFinite(number) && Math.abs(number) <= 1000000))
            return "Invalid web geometry";
        for (let i = 0; i < 2; i++) {
            const numbers = value.references.slice(i * 5, i * 5 + 5);
            if (value.slots[i] < 0 || value.slots[i] > 65535
                || !numbers.every(number => Number.isInteger(number) && number >= 0 && number <= 4294967295))
                return "Invalid body reference";
            if (value.entities[i] === "") {
                if (value.slots[i] !== 0 || numbers.some(number => number !== 0)) return "Invalid world anchor";
            } else {
                if (!/^[1-9][0-9]{0,18}$/.test(value.entities[i])) return "Invalid entity identity";
                const anchor = unpackAnchor(value, i);
                const entity = ModAPI.ResolveEntity(value.entities[i]);
                if (!entity || !resolveWebAnchor(anchor)) return "The anchor body no longer exists";

            }
        }
        if (value.entities[0] && value.entities[0] === value.entities[1] && value.slots[0] === value.slots[1])
            return "A web cannot connect a body to itself";
        if (kind < 2) {
            const character = this.owner.context.character;
            const source = unpackAnchor(value, 1).reference;
            if (!character || !source || source.EntityId !== ModAPI.GetEntityNetworkInfo(character)?.Id || source.BodyId !== 16)
                return "Invalid grapple source body";
        }
        return null;
    }

    private commit(records: readonly WebRecord[], lastId: number): void {
        const ids: number[] = [], kinds: number[] = [], entities: string[] = [], slots: number[] = [];
        const references: number[] = [], anchors: number[] = [], started: number[] = [], expires: number[] = [], lengths: number[] = [];
        for (const record of records) {
            const packed = packAnchors(record.first, record.second);
            ids.push(record.id); kinds.push(record.kind);
            entities.push(...packed.entities); slots.push(...packed.slots);
            references.push(...packed.references); anchors.push(...packed.anchors);
            started.push(record.startedAt); expires.push(record.expiresAt); lengths.push(record.length);
        }
        this.net.setState({ controller: this.controller(), lastId, ids, kinds, entities, slots,
            references, anchors, started, expires, lengths });
        this.net.flushState();
    }
}
