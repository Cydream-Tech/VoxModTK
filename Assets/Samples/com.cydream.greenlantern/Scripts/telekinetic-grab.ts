const Vec3 = CS.UnityEngine.Vector3;
const Quat = CS.UnityEngine.Quaternion;
const UnityObject = CS.UnityEngine.Object;
const PxPhysics = CS.Px5.Unity.PxPhysics;
const ModAPI = VX.Mod.ModAPI;
const Giz = VX.Utility.Giz;
const EntityType = puerts.$typeof(VX.Entity.Entity);
const PropertiesType = puerts.$typeof(VX.Mod.JsProperties);
const LineType = puerts.$typeof(CS.UnityEngine.LineRenderer);
const ParticleType = puerts.$typeof(CS.UnityEngine.ParticleSystem);

interface GrabPose {
    position: CS.UnityEngine.Vector3;
    forward: CS.UnityEngine.Vector3;
    rotation: CS.UnityEngine.Quaternion;
}

interface GrabTarget {
    body: CS.Px5.Unity.PxRigidBody;
    point: CS.UnityEngine.Vector3;
    distance: number;
    character: VX.Entity.EntityCharacter | null;
    entity: VX.Entity.Entity | null;
}

interface GrabHand {
    isLeft: boolean;
    active: boolean;
    startRequested: boolean;
    target: GrabTarget | null;
    held: GrabTarget | null;
    localPoint: CS.UnityEngine.Vector3;
    reference: CS.UnityEngine.Transform | null;
    targetPosition: CS.UnityEngine.Vector3;
    targetRotation: CS.UnityEngine.Quaternion;
    previousPosition: CS.UnityEngine.Vector3 | null;
    previousRotation: CS.UnityEngine.Quaternion | null;
    savedDrag: number;
    savedAngularDrag: number;
    heldTime: number;
    knockedOut: boolean;
    releaseReason: string | null;
    beam: CS.UnityEngine.GameObject | null;
    lines: CS.UnityEngine.LineRenderer[];
    selection: CS.UnityEngine.GameObject | null;
}

/**
 * Darth Vader's force-targeting and controller-delta motion, with a 10m leash.
 * Self-contained so the avatar does not require the Star Wars mod at runtime.
 */
export class TelekineticGrab {
    private readonly range = 10;
    private readonly aimRadius = 0.45;
    private readonly maxVelocity = 95;
    private readonly maxAngularVelocity = 24;
    private readonly beamSource: CS.UnityEngine.Transform | null;
    private readonly selectionSource: CS.UnityEngine.Transform | null;
    private readonly hands: GrabHand[];
    private highlighted: VX.Entity.Entity[] = [];
    private characters: VX.Entity.EntityCharacter[] = [];
    private lastGrab: { body: CS.Px5.Unity.PxRigidBody; localPoint: CS.UnityEngine.Vector3 } | null = null;
    private desktop = false;

    constructor(
        private readonly bindTo: VX.Mod.JsComponentProxy,
        private readonly input: VX.Mod.ModAPI.Input
    ) {
        const props = bindTo.GetComponent(PropertiesType) as VX.Mod.JsProperties | null;
        this.beamSource = props?.Get("airGrabFx") as CS.UnityEngine.Transform | null;
        this.selectionSource = props?.Get("airGrabSelectFx") as CS.UnityEngine.Transform | null;
        if (this.alive(this.beamSource)) this.beamSource.gameObject.SetActive(false);
        if (this.alive(this.selectionSource)) this.selectionSource.gameObject.SetActive(false);
        this.hands = [this.createHand(true), this.createHand(false)];
    }

    public setActive(isLeft: boolean, active: boolean): void {
        const hand = this.hands[isLeft ? 0 : 1];
        hand.active = active;
        hand.startRequested = active;
        if (active) hand.releaseReason = null;
        if (!active) this.release(hand);
    }

    public isHolding(isLeft: boolean): boolean {
        return this.hands[isLeft ? 0 : 1].held != null;
    }

    public getReleaseReason(isLeft: boolean): string | null {
        return this.hands[isLeft ? 0 : 1].releaseReason;
    }

    public update(
        character: VX.Entity.EntityCharacter | null,
        deltaTime: number,
        leftEquipped: boolean,
        rightEquipped: boolean,
        desktop = false
    ): void {
        this.desktop = desktop;
        if (!this.alive(character) || (!leftEquipped && !rightEquipped)) {
            this.stop();
            return;
        }
        this.characters = [];
        const all = ModAPI.GetAllCharacters();
        for (let i = 0; i < all.Length; i++) {
            const candidate = all.get_Item(i);
            if (this.alive(candidate)) this.characters.push(candidate);
        }
        const highlights: VX.Entity.Entity[] = [];
        for (const hand of this.hands) {
            if (!(hand.isLeft ? leftEquipped : rightEquipped) || this.handCarried(character, hand.isLeft) != null) {
                hand.active = false;
                hand.startRequested = false;
                this.release(hand, "HandUnavailable");
                continue;
            }
            const pose = this.getPose(character, hand.isLeft);
            if (pose == null) {
                this.release(hand, "MissingAimPose");
                continue;
            }
            this.ensureEffects(hand);
            if (hand.held != null) {
                const reason = hand.active ? this.targetRejectionReason(character, hand.held, pose.position, hand) : "Released";
                if (reason != null) this.release(hand, reason);
            }
            if (hand.held == null) {
                hand.target = this.findTarget(character, pose, hand);
                if (hand.startRequested) {
                    hand.startRequested = false;
                    const target = hand.target ?? (desktop ? null : this.regrabTarget(character, pose.position, hand));
                    if (target != null) this.begin(hand, target);
                }
            }
            if (hand.held != null) {
                if (desktop) this.updateDesktopDistance(hand);
                hand.heldTime += Math.max(0, deltaTime);
                const targetCharacter = hand.held.character;
                if (!hand.knockedOut && hand.heldTime >= 3 && this.alive(targetCharacter)) {
                    const state = ModAPI.GetCharacterCurrentState(targetCharacter);
                    const stateView = state as unknown as { GetType(): { Name: string } } | null;
                    if (stateView == null || stateView.GetType().Name !== "DeadState") {
                        ModAPI.SetCharacterCurrentState(targetCharacter, "KnockedOut");
                    }
                    hand.knockedOut = true;
                }
            }
            const target = hand.held == null ? hand.target : null;
            if (target != null && this.alive(target.entity) && highlights.indexOf(target.entity) < 0) {
                highlights.push(target.entity);
            }
            this.updateEffects(hand, pose, character);
        }
        this.syncHighlights(highlights);
    }

    public fixedUpdate(character: VX.Entity.EntityCharacter | null, deltaTime: number): void {
        if (!this.alive(character)) {
            this.stop();
            return;
        }
        for (const hand of this.hands) {
            if (hand.held == null) continue;
            const pose = this.getPose(character, hand.isLeft);
            const reason = pose == null ? "MissingAimPose"
                : !hand.active ? "Released"
                : this.handCarried(character, hand.isLeft) != null ? "HandUnavailable"
                : this.targetRejectionReason(character, hand.held, pose.position, hand);
            if (reason != null || pose == null) {
                this.release(hand, reason ?? "MissingAimPose");
                continue;
            }
            this.applyMotion(hand, pose.position, Math.max(deltaTime, 0.0001));
        }
    }

    public stop(): void {
        for (const hand of this.hands) {
            hand.active = false;
            hand.startRequested = false;
            this.release(hand);
        }
        this.syncHighlights([]);
    }

    public destroy(): void {
        this.stop();
        for (const hand of this.hands) {
            if (this.alive(hand.beam)) UnityObject.Destroy(hand.beam);
            if (this.alive(hand.selection)) UnityObject.Destroy(hand.selection);
            hand.beam = null;
            hand.selection = null;
            hand.lines = [];
        }
        this.lastGrab = null;
    }

    private createHand(isLeft: boolean): GrabHand {
        return {
            isLeft, active: false, startRequested: false, target: null, held: null,
            localPoint: Vec3.zero, reference: null, targetPosition: Vec3.zero, targetRotation: Quat.identity,
            previousPosition: null, previousRotation: null, savedDrag: 0, savedAngularDrag: 0,
            heldTime: 0, knockedOut: false, releaseReason: null, beam: null, lines: [], selection: null,
        };
    }

    private getPose(character: VX.Entity.EntityCharacter, isLeft: boolean): GrabPose | null {
        if (this.desktop) {
            const camera = ModAPI.GetMainCamera();
            return this.alive(camera) ? {
                position: camera.transform.position,
                forward: this.direction(camera.transform.forward, Vec3.forward),
                rotation: camera.transform.rotation,
            } : null;
        }
        const controller = ModAPI.GetXRControllerTransform(isLeft);
        const camera = ModAPI.GetMainCamera();
        const hand = ModAPI.GetCharacterBody(character, isLeft ? "LeftHand" : "RightHand");
        const fallback = camera != null ? camera.transform.forward : this.bindTo.transform.forward;
        const forward = this.alive(controller) && controller.gameObject.activeInHierarchy ? controller.forward : fallback;
        return {
            position: this.validBody(hand) ? hand.worldCenterOfMass
                : this.alive(controller) ? controller.position : this.bindTo.transform.position,
            forward: this.direction(forward, Vec3.forward),
            rotation: this.alive(controller) ? controller.rotation : Quat.LookRotation(this.direction(fallback, Vec3.forward), Vec3.up),
        };
    }

    private findTarget(character: VX.Entity.EntityCharacter, pose: GrabPose, hand: GrabHand): GrabTarget | null {
        const layers = VX.Engine.LayerMasksHelper;
        const mask = layers.grabMask.value | 1 | (1 << layers.layerMask_Building.value);
        const spheres = PxPhysics.SphereCastAll(pose.position, this.aimRadius, pose.forward, this.range, mask,
            CS.UnityEngine.QueryTriggerInteraction.Ignore);
        let chosen: GrabTarget | null = null;
        for (let i = 0; i < spheres.Length; i++) {
            const hit = spheres.get_Item(i);
            if (hit.collider == null || !this.finite(hit.point) || !Number.isFinite(hit.distance)) continue;
            const body = this.validBody(hit.rigidbody) ? hit.rigidbody : hit.collider.attachedRigidbody;
            if (!this.validBody(body)) continue;
            const target = this.describeTarget(body, hit.collider.ClosestPoint(hit.point), hit.distance);
            if (this.validTarget(character, target, pose.position, hand) && (chosen == null || target.distance < chosen.distance)) {
                chosen = target;
            }
        }
        if (chosen == null) return null;
        const rays = PxPhysics.RaycastAll(pose.position, pose.forward, this.range, mask,
            CS.UnityEngine.QueryTriggerInteraction.Ignore);
        let precise: GrabTarget | null = null;
        for (let i = 0; i < rays.Length; i++) {
            const hit = rays.get_Item(i);
            if (hit.collider == null || !this.finite(hit.point) || !Number.isFinite(hit.distance)) continue;
            const body = this.validBody(hit.rigidbody) ? hit.rigidbody : hit.collider.attachedRigidbody;
            if (!this.validBody(body)) continue;
            const target = this.describeTarget(body, hit.point, hit.distance);
            if (this.validTarget(character, target, pose.position, hand) && (precise == null || target.distance < precise.distance)) {
                precise = target;
            }
        }
        const result = precise != null && Math.abs(precise.distance - chosen.distance) <= Math.max(this.aimRadius * 1.5, 0.25)
            ? precise : chosen;
        if (this.desktop) {
            const offset = Vec3.op_Subtraction(result.point, pose.position);
            const blockers = PxPhysics.RaycastAll(pose.position, this.direction(offset, pose.forward), offset.magnitude, mask,
                CS.UnityEngine.QueryTriggerInteraction.Ignore);
            for (let i = 0; i < blockers.Length; i++) {
                const hit = blockers.get_Item(i);
                if (hit.collider == null || !Number.isFinite(hit.distance) || hit.distance < 0
                    || hit.distance >= offset.magnitude - 0.05) continue;
                const body = this.validBody(hit.rigidbody) ? hit.rigidbody : hit.collider.attachedRigidbody;
                if (body === result.body || hit.collider.transform.IsChildOf(character.transform)
                    || (this.validBody(body) && (ModAPI.CharacterContainsRigidbody(character, body)
                        || ModAPI.IsCharacterCarryingRigidbody(character, body)))) continue;
                return null;
            }
        }
        return result;
    }

    private describeTarget(body: CS.Px5.Unity.PxRigidBody, point: CS.UnityEngine.Vector3, distance: number): GrabTarget {
        const character = this.characters.find(candidate => ModAPI.CharacterContainsRigidbody(candidate, body)) ?? null;
        const entity = body.GetComponentInParent(EntityType) as VX.Entity.Entity | null;
        return { body, point, distance, character, entity: entity ?? character };
    }

    private validTarget(character: VX.Entity.EntityCharacter, target: GrabTarget, origin: CS.UnityEngine.Vector3, hand: GrabHand): boolean {
        return this.targetRejectionReason(character, target, origin, hand) == null;
    }

    private targetRejectionReason(
        character: VX.Entity.EntityCharacter, target: GrabTarget, origin: CS.UnityEngine.Vector3, hand: GrabHand
    ): string | null {
        const body = target.body;
        if (!this.validBody(body)) return "InvalidTarget";
        if (body.isKinematic) return "KinematicTarget";
        const point = hand.held === target ? body.transform.TransformPoint(hand.localPoint) : target.point;
        if (!this.finite(point)) return "InvalidTarget";
        // Limit desktop acquisition and the desired anchor, not physics follow error.
        // A moving camera or ragdoll can briefly push an already-held point past 10m.
        if ((!this.desktop || hand.held !== target) && Vec3.Distance(origin, point) > this.range + 0.0001) return "OutOfRange";
        if (ModAPI.CharacterContainsRigidbody(character, body) || ModAPI.IsCharacterCarryingRigidbody(character, body)) return "TargetCarried";
        if (this.hands.some(other => other !== hand && other.held?.body === body)) return "TargetAlreadyHeld";
        for (const isLeft of [true, false]) {
            const carried = this.handCarried(character, isLeft);
            if (carried != null && (carried === body
                || (this.alive(target.character) && ModAPI.CharacterContainsRigidbody(target.character, carried)))) return "TargetCarried";
        }
        return null;
    }

    private handCarried(character: VX.Entity.EntityCharacter, isLeft: boolean): CS.Px5.Unity.PxRigidBody | null {
        const body = ModAPI.GetCharacterCarriedRigidbody(character, isLeft);
        return this.validBody(body) ? body : null;
    }

    private regrabTarget(character: VX.Entity.EntityCharacter, origin: CS.UnityEngine.Vector3, hand: GrabHand): GrabTarget | null {
        if (this.lastGrab == null || !this.validBody(this.lastGrab.body)) return null;
        const point = this.lastGrab.body.transform.TransformPoint(this.lastGrab.localPoint);
        const target = this.describeTarget(this.lastGrab.body, point, Vec3.Distance(origin, point));
        return this.validTarget(character, target, origin, hand) ? target : null;
    }

    private begin(hand: GrabHand, target: GrabTarget): void {
        const controller = this.desktop ? null : ModAPI.GetXRControllerTransform(hand.isLeft);
        const reference = this.desktop ? ModAPI.GetMainCamera()?.transform
            : this.alive(controller) ? controller.parent ?? this.bindTo.transform : this.bindTo.transform;
        if (!this.alive(reference)) return;
        hand.held = target;
        hand.localPoint = target.body.transform.InverseTransformPoint(target.point);
        hand.reference = reference;
        hand.targetPosition = reference.InverseTransformPoint(target.point);
        hand.targetRotation = Quat.op_Multiply(Quat.Inverse(reference.rotation), target.body.rotation);
        hand.previousPosition = null;
        hand.previousRotation = null;
        hand.savedDrag = target.body.drag;
        hand.savedAngularDrag = target.body.angularDrag;
        hand.heldTime = 0;
        hand.knockedOut = false;
        target.body.drag = Math.max(target.body.drag, 3.5);
        target.body.angularDrag = Math.max(target.body.angularDrag, 4);
        target.body.WakeUp();
        this.lastGrab = { body: target.body, localPoint: hand.localPoint };
    }

    private applyMotion(hand: GrabHand, origin: CS.UnityEngine.Vector3, deltaTime: number): void {
        const target = hand.held!;
        if (this.desktop) {
            if (!this.alive(hand.reference)) {
                this.release(hand);
                return;
            }
            this.applyAnchorMotion(hand, hand.reference.TransformPoint(hand.targetPosition));
            return;
        }
        const controller = ModAPI.GetXRControllerTransform(hand.isLeft);
        if (!this.alive(controller) || !this.alive(hand.reference)) {
            this.release(hand);
            return;
        }
        const body = target.body;
        const position = controller.localPosition;
        const rotation = controller.localRotation;
        if (hand.previousPosition == null || hand.previousRotation == null) {
            hand.previousPosition = position;
            hand.previousRotation = rotation;
            body.WakeUp();
            return;
        }
        const localDelta = Vec3.op_Subtraction(position, hand.previousPosition);
        const delta = controller.parent != null ? controller.parent.TransformDirection(localDelta) : localDelta;
        const before = hand.reference.TransformPoint(hand.targetPosition);
        const distance = Vec3.Distance(controller.position, before);
        const inputDt = deltaTime * (CS.UnityEngine.Time.timeScale >= 1 ? 1 : 1 / Math.max(CS.UnityEngine.Time.timeScale, 0.05));
        const displacement = Vec3.ClampMagnitude(Vec3.op_Addition(
            this.scaledDelta(delta, inputDt, distance),
            Vec3.op_Multiply(this.stickVelocity(controller.position, before, distance), inputDt)
        ), this.maxVelocity * inputDt);
        // Keep the desired anchor inside the range even when the stick pushes outward.
        const wanted = Vec3.op_Addition(before, displacement);
        const clamped = Vec3.op_Addition(origin, Vec3.ClampMagnitude(Vec3.op_Subtraction(wanted, origin), this.range));
        hand.targetPosition = hand.reference.InverseTransformPoint(clamped);
        const rotationDelta = Quat.op_Multiply(rotation, Quat.Inverse(hand.previousRotation));
        hand.targetRotation = Quat.op_Multiply(rotationDelta, hand.targetRotation).normalized;

        this.applyAnchorMotion(hand, clamped);
        hand.previousPosition = position;
        hand.previousRotation = rotation;
    }

    private updateDesktopDistance(hand: GrabHand): void {
        const scroll = this.input.GetWeaponAxisRInput();
        if (!Number.isFinite(scroll) || CS.UnityEngine.Time.timeScale <= 0) return;
        const distance = Math.max(0.75, Math.min(this.range, hand.targetPosition.magnitude + scroll * 0.6));
        hand.targetPosition = Vec3.op_Multiply(this.direction(hand.targetPosition, Vec3.forward), distance);
    }

    private applyAnchorMotion(hand: GrabHand, wanted: CS.UnityEngine.Vector3): void {
        const body = hand.held!.body;
        const heldPoint = body.transform.TransformPoint(hand.localPoint);
        const velocity = Vec3.ClampMagnitude(Vec3.op_Multiply(Vec3.op_Subtraction(wanted, heldPoint), 18), this.maxVelocity);
        body.velocity = Vec3.Lerp(body.velocity, velocity, 0.88);
        const worldRotation = Quat.op_Multiply(hand.reference!.rotation, hand.targetRotation);
        body.angularVelocity = Vec3.Lerp(body.angularVelocity, this.angularVelocity(body.rotation, worldRotation), 0.88);
        body.AddForce(Vec3.op_UnaryNegation(PxPhysics.gravity), CS.UnityEngine.ForceMode.Acceleration);
        body.WakeUp();
    }

    private scaledDelta(delta: CS.UnityEngine.Vector3, dt: number, distance: number): CS.UnityEngine.Vector3 {
        const speedT = this.clamp01((delta.magnitude / dt - 1.2) / (4 - 1.2));
        const deltaT = this.clamp01((delta.magnitude - 0.025) / (0.18 - 0.025));
        const distanceT = this.clamp01((distance - 4) / (32 - 4));
        return Vec3.op_Multiply(delta, 6 * (1 + speedT * 3) * (1 + deltaT * 1.4) * (1 + distanceT * 12));
    }

    private stickVelocity(origin: CS.UnityEngine.Vector3, point: CS.UnityEngine.Vector3, distance: number): CS.UnityEngine.Vector3 {
        const axis = this.input.GetLookInput().y;
        if (Math.abs(axis) <= 0.12) return Vec3.zero;
        const shaped = (Math.abs(axis) - 0.12) / (1 - 0.12);
        const speed = 8 * (1 + this.clamp01((distance - 3) / (34 - 3)) * 3.5);
        return Vec3.op_Multiply(this.direction(Vec3.op_Subtraction(point, origin), this.bindTo.transform.forward),
            (axis < 0 ? -1 : 1) * shaped * shaped * speed);
    }

    private angularVelocity(current: CS.UnityEngine.Quaternion, wanted: CS.UnityEngine.Quaternion): CS.UnityEngine.Vector3 {
        const rotation = Quat.op_Multiply(wanted, Quat.Inverse(current));
        const angleRef = puerts.$ref(0);
        const axisRef = puerts.$ref(Vec3.up);
        rotation.ToAngleAxis(angleRef, axisRef);
        let angle = puerts.$unref(angleRef);
        const axis = puerts.$unref(axisRef);
        if (!Number.isFinite(angle) || !this.finite(axis) || axis.sqrMagnitude <= 0.0001) return Vec3.zero;
        if (angle > 180) angle -= 360;
        return Vec3.ClampMagnitude(Vec3.op_Multiply(axis.normalized, angle * Math.PI / 180 * 14), this.maxAngularVelocity);
    }

    private updateEffects(hand: GrabHand, pose: GrabPose, character: VX.Entity.EntityCharacter): void {
        const target = hand.held ?? hand.target;
        const point = hand.held != null ? hand.held.body.transform.TransformPoint(hand.localPoint) : target?.point;
        if (this.alive(hand.beam)) {
            const body = this.desktop ? ModAPI.GetCharacterBody(character, hand.isLeft ? "LeftHand" : "RightHand") : null;
            const origin = this.validBody(body) ? body.worldCenterOfMass : pose.position;
            hand.beam.transform.SetPositionAndRotation(origin, pose.rotation);
            for (const line of hand.lines) {
                line.useWorldSpace = true;
                line.positionCount = 2;
                line.SetPosition(0, origin);
                line.SetPosition(1, point ?? origin);
            }
            this.showFx(hand.beam, hand.held != null);
        }
        if (this.alive(hand.selection)) {
            if (point != null) hand.selection.transform.SetPositionAndRotation(point, Quat.LookRotation(pose.forward, Vec3.up));
            this.showFx(hand.selection, target != null);
        }
        if (ModAPI.ShowHUD && hand.held == null) {
            const aim = target?.point ?? Vec3.op_Addition(pose.position, Vec3.op_Multiply(pose.forward, this.range));
            const distance = Vec3.Distance(pose.position, aim);
            const size = target == null ? 0.35 : 0.24 + this.clamp01((distance - 1.5) / 18) * (0.78 - 0.24);
            const color = new CS.UnityEngine.Color(0.18, 1, 0.32, target == null ? 0.12 : 0.14);
            Giz.DrawCrosshair(aim, Quat.LookRotation(pose.forward, Vec3.up), size, color);
            Giz.DrawDashedLine(pose.position, aim, 0.2, 0.5, color);
        }
    }

    private ensureEffects(hand: GrabHand): void {
        if (!this.alive(hand.beam) && this.alive(this.beamSource)) {
            hand.beam = this.cloneFx(this.beamSource);
            const lines = hand.beam.GetComponentsInChildren(LineType, true);
            hand.lines = [];
            for (let i = 0; i < lines.Length; i++) hand.lines.push(lines.get_Item(i) as CS.UnityEngine.LineRenderer);
        }
        if (!this.alive(hand.selection) && this.alive(this.selectionSource)) hand.selection = this.cloneFx(this.selectionSource);
    }

    private cloneFx(source: CS.UnityEngine.Transform): CS.UnityEngine.GameObject {
        const clone = UnityObject.Instantiate(source.gameObject) as CS.UnityEngine.GameObject;
        clone.SetActive(false);
        clone.transform.SetParent(null as never as CS.UnityEngine.Transform);
        clone.transform.localScale = source.lossyScale;
        return clone;
    }

    private showFx(fx: CS.UnityEngine.GameObject, visible: boolean): void {
        if (fx.activeSelf === visible) return;
        fx.SetActive(visible);
        if (!visible) return;
        const particles = fx.GetComponentsInChildren(ParticleType, true);
        for (let i = 0; i < particles.Length; i++) {
            const particle = particles.get_Item(i) as CS.UnityEngine.ParticleSystem;
            particle.Stop(false, CS.UnityEngine.ParticleSystemStopBehavior.StopEmittingAndClear);
            particle.Play(false);
        }
    }

    private release(hand: GrabHand, reason = "Released"): void {
        hand.releaseReason = reason;
        if (hand.held != null && this.validBody(hand.held.body)) {
            hand.held.body.drag = hand.savedDrag;
            hand.held.body.angularDrag = hand.savedAngularDrag;
        }
        hand.held = null;
        hand.target = null;
        hand.reference = null;
        hand.previousPosition = null;
        hand.previousRotation = null;
        hand.heldTime = 0;
        hand.knockedOut = false;
        if (this.alive(hand.beam)) this.showFx(hand.beam, false);
        if (this.alive(hand.selection)) this.showFx(hand.selection, false);
    }

    private syncHighlights(next: VX.Entity.Entity[]): void {
        for (const entity of this.highlighted) {
            if (this.alive(entity) && next.indexOf(entity) < 0) ModAPI.SetEntityHighlight(entity, false);
        }
        for (const entity of next) {
            if (this.alive(entity) && this.highlighted.indexOf(entity) < 0) ModAPI.SetEntityHighlight(entity, true);
        }
        this.highlighted = next;
    }

    private clamp01(value: number): number { return Math.max(0, Math.min(1, value)); }
    private finite(value: CS.UnityEngine.Vector3): boolean {
        return Number.isFinite(value.x) && Number.isFinite(value.y) && Number.isFinite(value.z);
    }
    private direction(value: CS.UnityEngine.Vector3, fallback: CS.UnityEngine.Vector3): CS.UnityEngine.Vector3 {
        return value.sqrMagnitude > 0.0001 ? value.normalized : fallback.normalized;
    }
    private validBody(value: CS.Px5.Unity.PxRigidBody | null): value is CS.Px5.Unity.PxRigidBody {
        return this.alive(value) && value.valid;
    }
    private alive<T extends CS.UnityEngine.Object>(value: T | null): value is T {
        return value != null && !UnityObject.op_Equality(value, null as never as CS.UnityEngine.Object);
    }
}
