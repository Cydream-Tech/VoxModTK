import { captureWebAnchor, MAX_OBJECT_LINKS, resolveWebAnchor, SpidermanNetwork, traceWeb, WEB_LIFETIME, WebRecord } from "./spiderman-network";

const Vec3 = CS.UnityEngine.Vector3;
const Quat = CS.UnityEngine.Quaternion;
const Color = CS.UnityEngine.Color;
const Mathf = CS.UnityEngine.Mathf;
const ForceMode = CS.UnityEngine.ForceMode;
const QueryTriggerInteraction = CS.UnityEngine.QueryTriggerInteraction;
const LayerMasksHelper = VX.Engine.LayerMasksHelper;
const PxPhysics = CS.Px5.Unity.PxPhysics;
const Giz = VX.Utility.Giz;
const JsPropertiesType = puerts.$typeof(VX.Mod.JsProperties);
const ModAPI = VX.Mod.ModAPI;

const EntityCharacterType = puerts.$typeof(VX.Entity.EntityCharacter);
const LineRendererType = puerts.$typeof(CS.UnityEngine.LineRenderer);

type HandKey = "left" | "right";

interface HandState {
    key: HandKey;
    isLeft: boolean;
    firePressedLastFrame: boolean;
    abilityPressedLastFrame: boolean;
    isGrappling: boolean;
    grappleHitPoint: CS.UnityEngine.Vector3;
    rayHitInfo: CS.Px5.UnityExtensions.RaycastHit | null;
    prevControllerLocalPos: CS.UnityEngine.Vector3 | null;
    ropeLength: number;
    joint: CS.Px5.Unity.PxD6Joint | null;
    web: WebRecord | null;
    cast: VX.Mod.AbilityCast | null;
    jointBody: CS.Px5.Unity.PxRigidBody | null;
    lineRenderer: CS.UnityEngine.LineRenderer;
    pendingReelInertiaClear: boolean;
    hadStrongReelPullLastFrame: boolean;
    wasAbilityBoostActive: boolean;
    reelSoundActive: boolean;
    hoveredLink: ObjectLink | null;
    // The rope-shooting animation status (< 0 indicates it is not playing).
    fireAnimElapsed: number;
    fireAnimStartPos: CS.UnityEngine.Vector3;
    fireAnimEndPos: CS.UnityEngine.Vector3;
    fireAnimPerp: CS.UnityEngine.Vector3;
    fireAnimFollowAnchor: LinkAnchor | null;
    linkCompleteAnimElapsed: number;
    linkCompleteAnimStartPos: CS.UnityEngine.Vector3;
    linkCompleteAnimAnchorA: LinkAnchor | null;
    linkCompleteAnimAnchorB: LinkAnchor | null;
}

interface LinkAnchor {
    rigidbody: CS.Px5.Unity.PxRigidBody | null;
    localAnchor: CS.UnityEngine.Vector3;
}

interface ObjectLink {
    slot: number;
    web: WebRecord;
    rigidbodyA: CS.Px5.Unity.PxRigidBody | null;
    localAnchorA: CS.UnityEngine.Vector3;
    rigidbodyB: CS.Px5.Unity.PxRigidBody | null;
    localAnchorB: CS.UnityEngine.Vector3;
    lineRenderer: CS.UnityEngine.LineRenderer;
    visualDelay: number;
    age: number;
}

interface RemoteWeb {
    renderer: CS.UnityEngine.LineRenderer;
    shotElapsed: number;
}

export class Spiderman {
    private bindTo: VX.Mod.JsComponentProxy;
    private character: VX.Entity.EntityCharacter | null;
    private input: VX.Mod.ModAPI.Input;
    private network: SpidermanNetwork | null = null;
    private readonly abilities: VX.Mod.AbilitySetBinding;
    private actionCast: VX.Mod.AbilityCast | null = null;
    private readonly remoteWebs = new Map<number, RemoteWeb>();
    private hadControl = false;
    private savedDrags: { body: CS.Px5.Unity.PxRigidBody; drag: number }[] | null = null;

    private readonly shotDistance = 200.0;
    private readonly shotRadius = 0.5;
    private readonly stopPullDistance = 0.8;
    private readonly reelSpeedMultiplier = 8.0;
    private readonly abilityPullSpeed = 18.0;
    private readonly linkHitRadius = 0.25;
    private readonly linkCompleteAnimDuration = 0.22;
    private readonly linkDissolveDuration = WEB_LIFETIME;
    private readonly linkDissolveEndAlpha = 0.5;
    private readonly reelPullInertiaClearThreshold = 0.04;
    private readonly allowClearInertia = true;
    private readonly dashAntiGravity = true;
    private readonly swingForceMultiplier = 45.0;
    private readonly ropeWidth = 0.035;

    private readonly hands: HandState[];
    private readonly objectLinks: ObjectLink[] = [];
    private pendingLinkAnchor: LinkAnchor | null = null;
    private pendingLinkHandKey: HandKey | null = null;
    private readonly linkPreviewLineRenderer: CS.UnityEngine.LineRenderer;
    private readonly objectLinkColor = new Color(1.0, 1.0, 1.0, 1.0);

    private moveJetSound: CS.Sonity.SoundEvent | null = null;
    private reelRopeSound: CS.Sonity.SoundEvent | null = null;
    private hookShotSound: CS.Sonity.SoundEvent | null = null;

    constructor(bindTo: VX.Mod.JsComponentProxy) {
        this.bindTo = bindTo;
        this.character = bindTo.GetComponent(EntityCharacterType) as VX.Entity.EntityCharacter | null;
        this.input = new VX.Mod.ModAPI.Input();
        this.readProperties();
        this.linkPreviewLineRenderer = this.createLineRenderer("spiderman-link-preview", false, new Color(0.85, 1.0, 0.85, 0.65));
        this.hands = [
            this.createHandState("left", true),
            this.createHandState("right", false),
        ];

        this.bindTo.onUpdate = (dt) => this.onUpdate(dt);
        this.bindTo.onFixedUpdate = (dt) => this.onFixedUpdate(dt);
        this.bindTo.onStart = () => {
            this.network = new SpidermanNetwork(bindTo, (web, material) => this.presentRemoteShot(web, material));
        };
        this.bindTo.onDisable = () => this.cancel();
        this.bindTo.onDestroy = () => this.onDestroy();
        this.abilities = ModAPI.BindAbilities(bindTo);
        for (const hand of this.hands) {
            const finish = (cast: VX.Mod.AbilityCast, canceled: boolean) => {
                if (hand.cast?.Id !== cast.Id) return;
                traceWeb(bindTo, "ability-finish", { ability: `grapple-${hand.key}`, cast: cast.Id, canceled });
                hand.cast = null;
                if (canceled || this.getFireInput(hand.isLeft) <= 0.5) this.releaseHand(hand);
            };
            this.abilities.Bind(`grapple-${hand.key}`, {
                canBegin: () => bindTo.context.canReadInput && this.network?.ready === true && !hand.isGrappling,
                onBegin: cast => {
                    const character = this.getCharacter();
                    if (!character) { cast.Cancel("NoCharacter"); return; }
                    traceWeb(bindTo, "ability-begin", { ability: `grapple-${hand.key}`, cast: cast.Id });
                    hand.cast = cast;
                    const ray = cast.AimRay;
                    hand.rayHitInfo = this.findGrappleTarget(character, ray.origin, ray.direction, hand);
                    this.tryStartGrapple(character, hand);
                    if (!hand.isGrappling) cast.Cancel("NoAnchor");
                    else hand.firePressedLastFrame = true;
                },
                onEnd: cast => finish(cast, false),
                onCancel: cast => finish(cast, true)
            });
        }
        const finishAction = (cast: VX.Mod.AbilityCast) => {
            if (this.actionCast?.Id === cast.Id) {
                traceWeb(bindTo, "ability-finish", { ability: "web-action", cast: cast.Id });
                this.actionCast = null;
            }
        };
        this.abilities.Bind("web-action", {
            canBegin: () => bindTo.context.canReadInput && this.network?.ready === true,
            onBegin: cast => {
                traceWeb(bindTo, "ability-begin", { ability: "web-action", cast: cast.Id });
                this.actionCast = cast;
            },
            onEnd: finishAction,
            onCancel: finishAction
        });
    }

    private createHandState(key: HandKey, isLeft: boolean): HandState {
        return {
            key,
            isLeft,
            firePressedLastFrame: false,
            abilityPressedLastFrame: false,
            isGrappling: false,
            grappleHitPoint: Vec3.zero,
            rayHitInfo: null,
            prevControllerLocalPos: null,
            ropeLength: 0,
            joint: null,
            web: null,
            cast: null,
            jointBody: null,
            lineRenderer: this.createLineRenderer(`spiderman-rope-${key}`, isLeft),
            pendingReelInertiaClear: false,
            hadStrongReelPullLastFrame: false,
            wasAbilityBoostActive: false,
            reelSoundActive: false,
            hoveredLink: null,
            fireAnimElapsed: -1,
            fireAnimStartPos: Vec3.zero,
            fireAnimEndPos: Vec3.zero,
            fireAnimPerp: Vec3.up,
            fireAnimFollowAnchor: null,
            linkCompleteAnimElapsed: -1,
            linkCompleteAnimStartPos: Vec3.zero,
            linkCompleteAnimAnchorA: null,
            linkCompleteAnimAnchorB: null,
        };
    }

    private readProperties(): void {
        const props = this.bindTo.GetComponent(JsPropertiesType) as VX.Mod.JsProperties | null;
        if (props == null) {
            return;
        }

        const pairs = props.Pairs;
        for (let i = 0; i < pairs.Length; i++) {
            const pair = pairs.get_Item(i);
            if (pair.key === "moveJetSound" && pair.value != null) {
                this.moveJetSound = pair.value as CS.Sonity.SoundEvent;
                continue;
            }

            if (pair.key === "reelRopeSound" && pair.value != null) {
                this.reelRopeSound = pair.value as CS.Sonity.SoundEvent;
                continue;
            }

            if (pair.key === "hookShotSound" && pair.value != null) {
                this.hookShotSound = pair.value as CS.Sonity.SoundEvent;
            }
        }
    }

    private createLineRenderer(name: string, isLeft: boolean, colorOverride: CS.UnityEngine.Color | null = null): CS.UnityEngine.LineRenderer {
        const go = new CS.UnityEngine.GameObject(name);
        go.transform.SetParent(this.bindTo.transform);
        go.transform.localPosition = Vec3.zero;
        go.transform.localRotation = Quat.identity;
        go.transform.localScale = Vec3.one;

        const renderer = go.AddComponent(LineRendererType) as CS.UnityEngine.LineRenderer;
        renderer.useWorldSpace = true;
        renderer.positionCount = 2;
        renderer.enabled = false;
        renderer.startWidth = this.ropeWidth;
        renderer.endWidth = this.ropeWidth * 0.8;
        renderer.shadowCastingMode = CS.UnityEngine.Rendering.ShadowCastingMode.Off;
        renderer.receiveShadows = false;

        const shader = CS.UnityEngine.Shader.Find("Sprites/Default");
        if (shader) {
            renderer.material = new CS.UnityEngine.Material(shader);
        }

        const color = colorOverride ?? new Color(1.0, 0.95, 0.88, 0.95);
        renderer.startColor = color;
        renderer.endColor = color;
        return renderer;
    }

    private onDestroy(): void {
        this.cancel();
        this.network?.dispose();
        this.network = null;
        this.abilities.Dispose();
        for (const hand of this.hands) {
            if (hand.lineRenderer) {
                this.destroyLineRenderer(hand.lineRenderer);
            }
        }

        this.clearPendingLinkAnchor();
        this.destroyAllObjectLinks();
        if (this.linkPreviewLineRenderer) {
            this.destroyLineRenderer(this.linkPreviewLineRenderer);
        }

        this.stopContinuousSound(this.moveJetSound);
        this.stopContinuousSound(this.reelRopeSound);
        this.input.Dispose();
    }

    private onUpdate(_deltaTime: number): void {
        this.network?.update();
        const character = this.getCharacter();
        const canControl = !!character && this.bindTo.context.canReadInput && !ModAPI.IsCharacterDead(character);
        if (!canControl) {
            if (this.hadControl) this.cancel();
            this.hadControl = false;
            this.updateRemoteWebs(_deltaTime);
            return;
        }
        this.hadControl = true;
        this.clearRemoteWebs();

        // Sample before processing releases: a held pull must not become a new selection press.
        const hadGrapple = this.hands.some(hand => hand.isGrappling);
        let linkAbilityHandled = false;
        for (const hand of this.hands) {
            const shotPose = this.getShotPose(hand.isLeft);
            const shotPosition = this.getHandRbPosition(hand.isLeft) ?? shotPose.position;
            hand.hoveredLink = null;

            if (hand.isGrappling) {
                if (!hand.joint) {
                    this.releaseHand(hand);
                    continue;
                }
                if (hand.joint.enabled && hand.joint.valid)
                    this.updateActiveGrapple(character, hand, shotPosition);
                if (!this.tickFireAnimation(hand, _deltaTime, shotPosition)) {
                    this.updateRopeRenderer(hand, shotPosition);
                }
            } else {
                hand.hadStrongReelPullLastFrame = false;
                hand.pendingReelInertiaClear = false;
                hand.wasAbilityBoostActive = false;
                hand.prevControllerLocalPos = null;
                hand.reelSoundActive = false;
                hand.rayHitInfo = this.findGrappleTarget(character, shotPose.position, shotPose.forward, hand);

                if (this.tickLinkCompleteAnimation(hand, _deltaTime)) {
                    // The link-complete animation owns this line renderer for this frame.
                } else if (!this.tickFireAnimation(hand, _deltaTime, shotPosition)) {
                    if (this.pendingLinkHandKey === hand.key && this.pendingLinkAnchor) {
                        this.updatePendingLinkRenderer(hand, shotPosition);
                    } else {
                        this.hideRopeRenderer(hand);
                    }
                }
                this.drawAimPreview(shotPose.position, shotPose.forward, hand);
            }

            const firePressed = this.getFireInput(hand.isLeft);
            if (firePressed > 0.5 && !hand.firePressedLastFrame) {
                this.tryStartGrapple(character, hand);
            } else if (firePressed <= 0.5 && hand.firePressedLastFrame) {
                this.releaseHand(hand);
            }
            hand.firePressedLastFrame = firePressed > 0.5;

            const abilityPressed = this.getAbilityInput(hand.isLeft);
            if ((abilityPressed > 0.5) !== hand.abilityPressedLastFrame)
                traceWeb(this.bindTo, "ability-edge", { hand: hand.key, pressed: abilityPressed > 0.5,
                    shared: this.isSharedAbilityInput(hand.isLeft), hadGrapple, grappling: hand.isGrappling,
                    rawLeft: this.input.GetAbilityLInput(), rawRight: this.input.GetAbilityRInput(), action: this.actionCast?.Id });
            if (!linkAbilityHandled && !hand.isGrappling
                && !(hadGrapple && this.isSharedAbilityInput(hand.isLeft))
                && abilityPressed > 0.5 && !hand.abilityPressedLastFrame) {
                this.tryHandleLinkAbility(character, hand);
                linkAbilityHandled = true;
            }
            hand.abilityPressedLastFrame = abilityPressed > 0.5;
        }

        this.updateObjectLinks();
        this.updateLinkPreview();
        this.updateContinuousSounds(character);
    }

    private onFixedUpdate(_deltaTime: number): void {
        const character = this.getCharacter();
        if (!character || !this.bindTo.context.canReadInput || ModAPI.IsCharacterDead(character)) {
            if (this.hadControl) this.cancel();
            this.hadControl = false;
            return;
        }

        let anyAbilityActive = false;
        for (const hand of this.hands) {
            if (!hand.isGrappling || !hand.joint || !hand.joint.enabled || !hand.joint.valid) {
                hand.wasAbilityBoostActive = false;
                continue;
            }

            let clearInertia = false;
            if (hand.pendingReelInertiaClear) {
                clearInertia = true;
                hand.pendingReelInertiaClear = false;
            }

            const abilityPressed = this.getAbilityInput(hand.isLeft);
            if (abilityPressed && !hand.wasAbilityBoostActive) {
                clearInertia = true;
            }
            hand.wasAbilityBoostActive = abilityPressed > 0.5;

            if (clearInertia && this.allowClearInertia) {
                this.clearCharacterInertia(character);
            }

            if (abilityPressed > 0.5) {
                anyAbilityActive = this.applyAbilityPull(character, hand) || anyAbilityActive;
            }

            // [Experimental] Dampen high-speed contact: only clear velocity when very
            // close to the anchor AND moving fast, to avoid floating in mid-air.
            if (hand.ropeLength <= 1.6 && hand.jointBody && hand.jointBody.velocity.magnitude > 6) {
                this.clearCharacterInertia(character);
            }
        }

        // Apply anti-gravity once per tick regardless of how many hands have ability active.
        if (anyAbilityActive && this.dashAntiGravity) {
            const rigidbodies = ModAPI.GetEntityRigidbodies(character);
            for (let i = 0; i < rigidbodies.Length; i++) {
                const rb = rigidbodies.get_Item(i) as CS.Px5.Unity.PxRigidBody | null;
                if (rb) {
                    rb.AddForce(Vec3.op_UnaryNegation(PxPhysics.gravity), ForceMode.Acceleration);
                }
            }
        }

        // Air thrust is disabled; grapple and reel physics remain active.
        this.applySwingAssist(character);
    }

    private getCharacter(): VX.Entity.EntityCharacter | null {
        if (!this.character) {
            this.character = this.bindTo.context.character;
        }
        return this.character;
    }

    private cancel(): void {
        const action = this.actionCast;
        this.actionCast = null;
        action?.Cancel("InputCanceled");
        for (const hand of this.hands) {
            this.releaseHand(hand);
            hand.firePressedLastFrame = false;
            hand.abilityPressedLastFrame = false;
        }
        this.restoreGrappleDrags();
        this.clearPendingLinkAnchor();
        this.destroyAllObjectLinks();
        this.network?.disable();
        this.clearRemoteWebs();
        this.stopContinuousSound(this.moveJetSound);
        this.stopContinuousSound(this.reelRopeSound);
        this.hadControl = false;
    }

    private updateRemoteWebs(dt: number): void {
        const network = this.network;
        const records = network?.records ?? [];
        for (const [id, remote] of this.remoteWebs) {
            if (!records.some(web => web.id === id)) {
                this.destroyLineRenderer(remote.renderer);
                this.remoteWebs.delete(id);
            }
        }
        for (const web of records) {
            let remote = this.remoteWebs.get(web.id);
            if (!remote) {
                remote = { renderer: this.createLineRenderer(`spiderman-remote-${web.id}`, false), shotElapsed: -1 };
                this.remoteWebs.set(web.id, remote);
            }
            const first = resolveWebAnchor(web.first);
            const second = web.kind < 2 ? this.getHandRbPosition(web.kind === 0) : resolveWebAnchor(web.second);
            const renderer = remote.renderer;
            renderer.enabled = !!first && !!second && (web.expiresAt === 0 || network!.hostTime < web.expiresAt);
            if (!renderer.enabled || !first || !second) continue;

            const start = web.kind < 2 ? second : first;
            const end = web.kind < 2 ? first : second;
            if (remote.shotElapsed >= 0) {
                remote.shotElapsed += dt;
                const t = Mathf.Clamp01(remote.shotElapsed / (web.kind < 2 ? 0.13 : this.linkCompleteAnimDuration));
                renderer.SetPosition(1, Vec3.Lerp(start, end, t));
                if (t >= 1) remote.shotElapsed = -1;
            } else renderer.SetPosition(1, end);
            renderer.SetPosition(0, start);
            if (web.kind >= 2) {
                const age = network!.hostTime - web.startedAt;
                const alpha = Mathf.Lerp(1, this.linkDissolveEndAlpha, Mathf.Clamp01(age / this.linkDissolveDuration));
                const color = new Color(alpha, alpha, alpha, alpha);
                renderer.startColor = color;
                renderer.endColor = color;
            }
        }
    }

    private presentRemoteShot(web: WebRecord, material: number): void {
        if (this.bindTo.context.isLocalPlayer) return;
        this.updateRemoteWebs(0);
        const remote = this.remoteWebs.get(web.id);
        if (remote) remote.shotElapsed = 0;
        const point = resolveWebAnchor(web.kind < 2 ? web.first : web.second);
        if (!point) return;
        if (this.hookShotSound) ModAPI.PlaySoundAtPosition(this.hookShotSound, this.bindTo.transform, point);
        ModAPI.PlayBulletHitSound(material, point);
    }

    private clearRemoteWebs(): void {
        for (const remote of this.remoteWebs.values()) this.destroyLineRenderer(remote.renderer);
        this.remoteWebs.clear();
    }

    private destroyLineRenderer(renderer: CS.UnityEngine.LineRenderer): void {
        if (renderer.material) CS.UnityEngine.Object.Destroy(renderer.material);
        CS.UnityEngine.Object.Destroy(renderer.gameObject);
    }

    private getFireInput(isLeft: boolean): number {
        if (this.hands[isLeft ? 0 : 1].cast?.IsActive) return 1;
        return isLeft ? this.input.GetFireLInput() : this.input.GetFireRInput();
    }

    private isSharedAbilityInput(isLeft: boolean): boolean {
        const controller = this.getControllerTransform(isLeft);
        return this.actionCast?.IsActive === true
            || (!controller || !controller.gameObject.activeInHierarchy) && this.input.GetAbilityRInput() > 0.5;
    }

    private getAbilityInput(isLeft: boolean): number {
        // Preserve the physical button's edge on both hands throughout a shared pull.
        if (this.isSharedAbilityInput(isLeft)) return 1;
        return isLeft ? this.input.GetAbilityLInput() : this.input.GetAbilityRInput();
    }

    private getShotPose(isLeft: boolean): { position: CS.UnityEngine.Vector3; forward: CS.UnityEngine.Vector3; rotation: CS.UnityEngine.Quaternion } {
        const cast = this.hands[isLeft ? 0 : 1].cast ?? this.actionCast;
        if (cast?.IsActive) {
            const ray = cast.AimRay;
            return { position: ray.origin, forward: ray.direction, rotation: Quat.LookRotation(ray.direction, Vec3.up) };
        }
        const controller = this.getControllerTransform(isLeft);
        const cam = ModAPI.GetMainCamera();
        if (controller && controller.gameObject.activeInHierarchy) {
            return {
                position: this.getHandRbPosition(isLeft) ?? controller.position,
                forward: controller.forward,
                rotation: controller.rotation,
            };
        }

        const ray = cam ? cam.ViewportPointToRay(new Vec3(0.5, 0.5, 0)) : null;
        const fallbackForward = ray ? ray.direction : this.bindTo.transform.forward;
        return {
            position: ray ? ray.origin : this.bindTo.transform.position,
            forward: fallbackForward,
            rotation: Quat.LookRotation(fallbackForward, Vec3.up),
        };
    }

    private getHandRbPosition(isLeft: boolean): CS.UnityEngine.Vector3 | null {
        const character = this.getCharacter();
        if (!character) {
            return null;
        }
        const bodyName = isLeft ? "LeftHand" : "RightHand";
        const rb = ModAPI.GetCharacterBody(character, bodyName);
        return rb ? rb.worldCenterOfMass : null;
    }

    private getControllerTransform(isLeft: boolean): CS.UnityEngine.Transform | null {
        return ModAPI.GetXRControllerTransform(isLeft);
    }

    private findGrappleTarget(
        character: VX.Entity.EntityCharacter,
        origin: CS.UnityEngine.Vector3,
        direction: CS.UnityEngine.Vector3,
        hand: HandState
    ): CS.Px5.UnityExtensions.RaycastHit | null {
        const layerMask = LayerMasksHelper.grabMask.value | 1 | (1 << LayerMasksHelper.layerMask_Building.value);
        const hits = PxPhysics.SphereCastAll(origin, this.shotRadius, direction, this.shotDistance, layerMask, QueryTriggerInteraction.Ignore);

        if (!hits || hits.Length <= 0) {
            hand.rayHitInfo = null;
            return null;
        }

        let chosen: CS.Px5.UnityExtensions.RaycastHit | null = null;
        let chosenPoint: CS.UnityEngine.Vector3 | null = null;
        let bestDist = Number.POSITIVE_INFINITY;
        const ownRigidbodies = ModAPI.GetEntityRigidbodies(character);

        for (let i = 0; i < hits.Length; i++) {
            const hit = hits.get_Item(i) as CS.Px5.UnityExtensions.RaycastHit;
            if (!hit || !hit.collider) {
                continue;
            }

            if (!this.isFiniteVector(hit.point)) {
                continue;
            }

            if (!this.isFiniteScalar(hit.distance)) {
                continue;
            }

            if (hit.point.x === 0 && hit.point.y === 0 && hit.point.z === 0) {
                continue;
            }

            if (this.containsRigidbody(ownRigidbodies, hit.rigidbody)) {
                continue;
            }
            if (hit.rigidbody && ModAPI.IsCharacterCarryingRigidbody(character, hit.rigidbody)) {
                continue;
            }


            const closestPoint = hit.collider.ClosestPoint(hit.point);
            if (!this.isValidAimPoint(origin, closestPoint)) {
                continue;
            }

            if (hit.distance < bestDist) {
                bestDist = hit.distance;
                chosen = hit;
                chosenPoint = closestPoint;
            }
        }

        if (!chosen || !chosenPoint) {
            hand.rayHitInfo = null;
            return null;
        }
        const preciseHit = this.findPreciseRaycastTarget(character, origin, direction, layerMask, ownRigidbodies);
        if (preciseHit && this.shouldPreferPreciseRaycast(preciseHit.hit.distance, chosen.distance)) {
            hand.grappleHitPoint = preciseHit.point;
            return preciseHit.hit;
        }

        hand.grappleHitPoint = chosenPoint;
        return chosen;
    }

    private findPreciseRaycastTarget(
        character: VX.Entity.EntityCharacter,
        origin: CS.UnityEngine.Vector3,
        direction: CS.UnityEngine.Vector3,
        layerMask: number,
        ownRigidbodies: CS.System.Array$1<CS.Px5.Unity.PxRigidBody>
    ): { hit: CS.Px5.UnityExtensions.RaycastHit; point: CS.UnityEngine.Vector3 } | null {
        const hits = PxPhysics.RaycastAll(origin, direction, this.shotDistance, layerMask, QueryTriggerInteraction.Ignore);
        if (!hits || hits.Length <= 0) {
            return null;
        }

        let chosen: CS.Px5.UnityExtensions.RaycastHit | null = null;
        let chosenPoint: CS.UnityEngine.Vector3 | null = null;
        let bestDist = Number.POSITIVE_INFINITY;

        for (let i = 0; i < hits.Length; i++) {
            const hit = hits.get_Item(i) as CS.Px5.UnityExtensions.RaycastHit;
            if (!hit || !hit.collider) {
                continue;
            }

            if (!this.isFiniteVector(hit.point) || !this.isFiniteScalar(hit.distance)) {
                continue;
            }

            if (hit.point.x === 0 && hit.point.y === 0 && hit.point.z === 0) {
                continue;
            }

            if (this.containsRigidbody(ownRigidbodies, hit.rigidbody)) {
                continue;
            }
            if (hit.rigidbody && ModAPI.IsCharacterCarryingRigidbody(character, hit.rigidbody)) {
                continue;
            }


            if (!this.isValidAimPoint(origin, hit.point)) {
                continue;
            }

            if (hit.distance < bestDist) {
                bestDist = hit.distance;
                chosen = hit;
                chosenPoint = hit.point;
            }
        }

        return chosen && chosenPoint ? { hit: chosen, point: chosenPoint } : null;
    }

    private shouldPreferPreciseRaycast(rayDistance: number, sphereDistance: number): boolean {
        const maxDistanceDelta = Math.max(this.shotRadius * 1.5, 0.25);
        return Math.abs(rayDistance - sphereDistance) <= maxDistanceDelta;
    }

    private containsRigidbody(rigidbodies: CS.System.Array$1<CS.Px5.Unity.PxRigidBody>, target: CS.Px5.Unity.PxRigidBody | null): boolean {
        if (!this.isValidRigidBody(target) || !rigidbodies) {
            return false;
        }

        for (let i = 0; i < rigidbodies.Length; i++) {
            const rb = rigidbodies.get_Item(i) as CS.Px5.Unity.PxRigidBody | null;
            if (this.isValidRigidBody(rb) && rb === target) {
                return true;
            }
        }

        return false;
    }

    private drawAimPreview(origin: CS.UnityEngine.Vector3, direction: CS.UnityEngine.Vector3, hand: HandState): void {
        const safeDirection = this.safeDirection(direction, this.bindTo.transform.forward);
        const rotation = Quat.LookRotation(safeDirection, Vec3.up);
        const hit = hand.rayHitInfo;
        const color = hit ? Color.white : new Color(0.7, 0.7, 0.7, 1.0);
        const targetPos = hit && this.isValidAimPoint(origin, hand.grappleHitPoint)
            ? hand.grappleHitPoint
            : Vec3.op_Addition(origin, Vec3.op_Multiply(safeDirection, this.shotDistance));
        if (!this.isValidAimPoint(origin, targetPos)) {
            return;
        }

        Giz.DrawCrosshair(targetPos, rotation, 1.0, color);
        const handPosition = this.getHandRbPosition(hand.isLeft) ?? origin;
        Giz.DrawDashedLine(handPosition, targetPos, 0.3, 0.3, color);
        if (hit && Giz.show && this.isValidAimPoint(origin, hit.point)) {
            Giz.DrawLine(hit.point, hand.grappleHitPoint, Color.yellow);
        }
    }

    private tryStartGrapple(character: VX.Entity.EntityCharacter, hand: HandState): void {
        if (hand.isGrappling || !hand.rayHitInfo || !this.network) {
            return;
        }

        const hit = hand.rayHitInfo;
        const first = captureWebAnchor(hit.rigidbody, hand.grappleHitPoint);
        if (!first) return;
        const source = ModAPI.GetCharacterBody(character, "LocoBall");
        const second = source ? captureWebAnchor(source, source.transform.position) : null;
        if (!second) return;
        const web = this.network.create(hand.isLeft ? 0 : 1, first, second);
        if (!web) return;
        traceWeb(this.bindTo, "grapple-start", { hand: hand.key, id: web.id });
        hand.web = web;
        if (!this.attachJoint(character, hand)) {
            this.releaseHand(hand);
            return;
        }
        const shotPose = this.getShotPose(hand.isLeft);
        this.setGrappleDrags(character);
        hand.isGrappling = true;
        ModAPI.SetCharacterHanging(character, true);
        hand.pendingReelInertiaClear = false;
        hand.hadStrongReelPullLastFrame = false;
        hand.wasAbilityBoostActive = false;
        hand.prevControllerLocalPos = null;
        this.startFireAnimation(hand, this.getHandRbPosition(hand.isLeft) ?? shotPose.position, hand.grappleHitPoint);
        this.playHookShot(hit, hand.grappleHitPoint);
        this.network.open(web, this.getBulletHitMaterialId(hit, hand.grappleHitPoint), () => {
            if (hand.web?.id === web.id) this.releaseHand(hand, false);
        });
    }

    private tryHandleLinkAbility(character: VX.Entity.EntityCharacter, hand: HandState): void {
        if (!hand.rayHitInfo) {
            this.clearPendingLinkAnchor();
            return;
        }

        const anchor = this.getLinkAnchorFromHit(hand.rayHitInfo, hand.grappleHitPoint);
        if (!anchor || this.containsRigidbody(ModAPI.GetEntityRigidbodies(character), anchor.rigidbody)) {
            this.clearPendingLinkAnchor();
            return;
        }

        if (!this.pendingLinkAnchor) {
            traceWeb(this.bindTo, "select-first", { hand: hand.key, body: anchor.rigidbody?.name ?? "world" });
            this.pendingLinkAnchor = anchor;
            this.pendingLinkHandKey = hand.key;
            const shotPose = this.getShotPose(hand.isLeft);
            this.startFireAnimation(hand, this.getHandRbPosition(hand.isLeft) ?? shotPose.position, this.getAnchorWorldPosition(anchor), anchor);
            this.playHookShot(hand.rayHitInfo, this.getAnchorWorldPosition(anchor));
            return;
        }

        if (this.sameLinkEndpoint(this.pendingLinkAnchor, anchor)) {
            this.clearPendingLinkAnchor();
            this.playHookShot(hand.rayHitInfo, this.getAnchorWorldPosition(anchor));
            return;
        }

        const shotPose = this.getShotPose(hand.isLeft);
        if (!this.createObjectLink(this.pendingLinkAnchor, anchor, hand, this.linkCompleteAnimDuration)) return;
        this.startLinkCompleteAnimation(hand, this.pendingLinkAnchor, this.getHandRbPosition(hand.isLeft) ?? shotPose.position, anchor);
        this.playHookShot(hand.rayHitInfo, this.getAnchorWorldPosition(anchor));
        this.clearPendingLinkAnchor();
    }

    private getLinkAnchorFromHit(hit: CS.Px5.UnityExtensions.RaycastHit, worldPoint: CS.UnityEngine.Vector3): LinkAnchor | null {
        const captured = captureWebAnchor(hit.rigidbody, worldPoint);
        if (!captured) return null;
        const rb = captured.reference ? hit.rigidbody : null;
        return {
            rigidbody: rb,
            localAnchor: rb ? rb.transform.InverseTransformPoint(worldPoint) : worldPoint,
        };
    }

    private sameLinkEndpoint(a: LinkAnchor, b: LinkAnchor): boolean {
        return a.rigidbody === b.rigidbody
            && (!!a.rigidbody || Vec3.Distance(a.localAnchor, b.localAnchor) < 0.01);
    }

    private isValidLinkAnchor(anchor: LinkAnchor): boolean {
        return !anchor.rigidbody || this.isValidRigidBody(anchor.rigidbody);
    }

    private createObjectLink(anchorA: LinkAnchor, anchorB: LinkAnchor, hand: HandState, visualDelay: number = 0): boolean {
        if (!this.network || this.sameLinkEndpoint(anchorA, anchorB)) return false;
        // A D6 must live on a body, while its connected endpoint may be the world.
        if (!anchorB.rigidbody) [anchorA, anchorB] = [anchorB, anchorA];
        let slot = 0;
        while (slot < MAX_OBJECT_LINKS && this.objectLinks.some(link => link.slot === slot)) slot++;
        if (slot === MAX_OBJECT_LINKS) {
            console.warn("[Spiderman] Object link limit reached.");
            return false;
        }
        const first = captureWebAnchor(anchorA.rigidbody, this.getAnchorWorldPosition(anchorA));
        const second = captureWebAnchor(anchorB.rigidbody, this.getAnchorWorldPosition(anchorB));
        if (!first || !second) return false;
        const web = this.network.create(hand.isLeft ? 2 : 3, first, second);
        if (!web) return false;
        const lineRenderer = this.createLineRenderer(`spiderman-object-link-${web.id}`, false, this.objectLinkColor);
        lineRenderer.startWidth = this.ropeWidth * 1.15;
        lineRenderer.endWidth = this.ropeWidth;

        const link: ObjectLink = {
            slot,
            web,
            rigidbodyA: anchorA.rigidbody,
            localAnchorA: anchorA.localAnchor,
            rigidbodyB: anchorB.rigidbody,
            localAnchorB: anchorB.localAnchor,
            lineRenderer,
            visualDelay,
            age: 0,
        };

        this.objectLinks.push(link);
        this.updateObjectLinkRenderer(link);
        this.network.open(web, this.getBulletHitMaterialId(hand.rayHitInfo, this.getAnchorWorldPosition(anchorB)), () => {
            const index = this.objectLinks.indexOf(link);
            if (index >= 0) this.destroyObjectLinkAt(index, false);
        });
        return this.objectLinks.includes(link);
    }

    private updateObjectLinks(): void {
        for (let i = this.objectLinks.length - 1; i >= 0; i--) {
            const link = this.objectLinks[i];
            if ((link.rigidbodyA && !this.isValidRigidBody(link.rigidbodyA)) || (link.rigidbodyB && !this.isValidRigidBody(link.rigidbodyB))) {
                this.destroyObjectLinkAt(i);
                continue;
            }

            link.age = this.network ? this.network.hostTime - link.web.startedAt : link.age;
            if (link.age >= this.linkDissolveDuration) {
                this.destroyObjectLinkAt(i);
                continue;
            }


            if (link.visualDelay > 0) {
                link.visualDelay -= CS.UnityEngine.Time.deltaTime;
                if (link.lineRenderer) {
                    link.lineRenderer.enabled = false;
                }
                continue;
            }
            this.updateObjectLinkRenderer(link);
        }
    }

    private updateObjectLinkRenderer(link: ObjectLink): void {
        const renderer = link.lineRenderer;
        if (!renderer) {
            return;
        }

        const color = this.getObjectLinkDissolveColor(link);
        renderer.startColor = color;
        renderer.endColor = color;
        renderer.enabled = true;
        renderer.positionCount = 2;
        renderer.SetPosition(0, this.getAnchorWorldPosition({ rigidbody: link.rigidbodyA, localAnchor: link.localAnchorA }));
        renderer.SetPosition(1, this.getAnchorWorldPosition({ rigidbody: link.rigidbodyB, localAnchor: link.localAnchorB }));
    }

    private updatePendingLinkRenderer(hand: HandState, shotPosition: CS.UnityEngine.Vector3): void {
        if (!this.pendingLinkAnchor || !this.isValidLinkAnchor(this.pendingLinkAnchor)) {
            this.clearPendingLinkAnchor();
            this.hideRopeRenderer(hand);
            return;
        }

        const renderer = hand.lineRenderer;
        renderer.enabled = true;
        renderer.positionCount = 2;
        renderer.SetPosition(0, shotPosition);
        renderer.SetPosition(1, this.getAnchorWorldPosition(this.pendingLinkAnchor));
    }

    private startLinkCompleteAnimation(
        hand: HandState,
        anchorA: LinkAnchor,
        startPos: CS.UnityEngine.Vector3,
        anchorB: LinkAnchor
    ): void {
        hand.fireAnimElapsed = -1;
        hand.fireAnimFollowAnchor = null;
        hand.linkCompleteAnimElapsed = 0;
        hand.linkCompleteAnimStartPos = startPos;
        hand.linkCompleteAnimAnchorA = anchorA;
        hand.linkCompleteAnimAnchorB = anchorB;
        hand.lineRenderer.enabled = true;
        hand.lineRenderer.positionCount = 2;
    }

    private tickLinkCompleteAnimation(hand: HandState, dt: number): boolean {
        if (hand.linkCompleteAnimElapsed < 0) {
            return false;
        }

        const anchorA = hand.linkCompleteAnimAnchorA;
        const anchorB = hand.linkCompleteAnimAnchorB;
        if (!anchorA || !anchorB || !this.isValidLinkAnchor(anchorA) || !this.isValidLinkAnchor(anchorB)) {
            this.finishLinkCompleteAnimation(hand);
            return false;
        }

        hand.linkCompleteAnimElapsed += dt;
        const t = Mathf.Clamp01(hand.linkCompleteAnimElapsed / this.linkCompleteAnimDuration);
        const ease = 1 - (1 - t) * (1 - t);
        const pointA = this.getAnchorWorldPosition(anchorA);
        const pointB = this.getAnchorWorldPosition(anchorB);
        const flyingEnd = Vec3.Lerp(hand.linkCompleteAnimStartPos, pointB, ease);

        const renderer = hand.lineRenderer;
        renderer.enabled = true;
        renderer.positionCount = 2;
        renderer.SetPosition(0, pointA);
        renderer.SetPosition(1, flyingEnd);

        if (t >= 1) {
            this.finishLinkCompleteAnimation(hand);
        }

        return true;
    }

    private finishLinkCompleteAnimation(hand: HandState): void {
        hand.linkCompleteAnimElapsed = -1;
        hand.linkCompleteAnimAnchorA = null;
        hand.linkCompleteAnimAnchorB = null;
        this.hideRopeRenderer(hand);
    }

    private getObjectLinkDissolveColor(link: ObjectLink): CS.UnityEngine.Color {
        const t = Mathf.Clamp01(link.age / this.linkDissolveDuration);
        const alpha = Mathf.Lerp(this.objectLinkColor.a, this.linkDissolveEndAlpha, t);
        return new Color(this.objectLinkColor.r * alpha, this.objectLinkColor.g * alpha, this.objectLinkColor.b * alpha, alpha);
    }

    private isObjectLinkHovered(link: ObjectLink): boolean {
        for (const hand of this.hands) {
            if (hand.hoveredLink === link) {
                return true;
            }
        }
        return false;
    }

    private findHoveredObjectLink(origin: CS.UnityEngine.Vector3, direction: CS.UnityEngine.Vector3, maxRayDistance: number): ObjectLink | null {
        if (this.objectLinks.length <= 0 || direction.sqrMagnitude <= 0.0001) {
            return null;
        }

        const dir = direction.normalized;
        const maxDistanceSqr = this.linkHitRadius * this.linkHitRadius;
        let bestLink: ObjectLink | null = null;
        let bestRayDistance = Number.POSITIVE_INFINITY;

        for (const link of this.objectLinks) {
            if ((link.rigidbodyA && !this.isValidRigidBody(link.rigidbodyA)) || (link.rigidbodyB && !this.isValidRigidBody(link.rigidbodyB))) {
                continue;
            }

            const pointA = this.getAnchorWorldPosition({ rigidbody: link.rigidbodyA, localAnchor: link.localAnchorA });
            const pointB = this.getAnchorWorldPosition({ rigidbody: link.rigidbodyB, localAnchor: link.localAnchorB });
            const hit = this.getRaySegmentDistance(origin, dir, pointA, pointB);
            if (hit.rayDistance <= maxRayDistance && hit.distanceSqr <= maxDistanceSqr && hit.rayDistance < bestRayDistance) {
                bestRayDistance = hit.rayDistance;
                bestLink = link;
            }
        }

        return bestLink;
    }

    private getRaySegmentDistance(
        origin: CS.UnityEngine.Vector3,
        direction: CS.UnityEngine.Vector3,
        pointA: CS.UnityEngine.Vector3,
        pointB: CS.UnityEngine.Vector3
    ): { distanceSqr: number; rayDistance: number } {
        const linkDelta = Vec3.op_Subtraction(pointB, pointA);
        const linkLengthSqr = linkDelta.sqrMagnitude;
        if (linkLengthSqr <= 0.000001) {
            return this.getRayPointDistance(origin, direction, pointA);
        }

        const rayEnd = Vec3.op_Addition(origin, Vec3.op_Multiply(direction, this.shotDistance));
        const fromOrigin = Vec3.op_Subtraction(pointA, origin);
        const linkParallel = Vec3.op_Multiply(direction, Vec3.Dot(linkDelta, direction));
        const linkPerp = Vec3.op_Subtraction(linkDelta, linkParallel);
        const pointParallel = Vec3.op_Multiply(direction, Vec3.Dot(fromOrigin, direction));
        const pointPerp = Vec3.op_Subtraction(fromOrigin, pointParallel);

        const candidates = [0, 1];
        const perpLenSqr = linkPerp.sqrMagnitude;
        if (perpLenSqr > 0.000001) {
            candidates.push(Mathf.Clamp01(-Vec3.Dot(pointPerp, linkPerp) / perpLenSqr));
        }
        candidates.push(Mathf.Clamp01(-Vec3.Dot(Vec3.op_Subtraction(pointA, origin), linkDelta) / linkLengthSqr));
        candidates.push(Mathf.Clamp01(-Vec3.Dot(Vec3.op_Subtraction(pointA, rayEnd), linkDelta) / linkLengthSqr));

        let bestDistanceSqr = Number.POSITIVE_INFINITY;
        let bestRayDistance = Number.POSITIVE_INFINITY;
        for (const t of candidates) {
            const point = Vec3.op_Addition(pointA, Vec3.op_Multiply(linkDelta, t));
            const hit = this.getRayPointDistance(origin, direction, point);
            if (hit.distanceSqr < bestDistanceSqr) {
                bestDistanceSqr = hit.distanceSqr;
                bestRayDistance = hit.rayDistance;
            }
        }

        return { distanceSqr: bestDistanceSqr, rayDistance: bestRayDistance };
    }

    private getRayPointDistance(
        origin: CS.UnityEngine.Vector3,
        direction: CS.UnityEngine.Vector3,
        point: CS.UnityEngine.Vector3
    ): { distanceSqr: number; rayDistance: number } {
        const toPoint = Vec3.op_Subtraction(point, origin);
        const rayDistance = Mathf.Clamp(Vec3.Dot(toPoint, direction), 0, this.shotDistance);
        const closestPoint = Vec3.op_Addition(origin, Vec3.op_Multiply(direction, rayDistance));
        return {
            distanceSqr: Vec3.op_Subtraction(point, closestPoint).sqrMagnitude,
            rayDistance,
        };
    }

    private updateLinkPreview(): void {
        if (!this.pendingLinkAnchor || !this.isValidLinkAnchor(this.pendingLinkAnchor)) {
            this.clearPendingLinkAnchor();
            return;
        }

        const start = this.getAnchorWorldPosition(this.pendingLinkAnchor);
        let end: CS.UnityEngine.Vector3 | null = null;
        for (const hand of this.hands) {
            if (hand.key !== this.pendingLinkHandKey || hand.isGrappling || !hand.rayHitInfo) {
                continue;
            }

            const hoverAnchor = this.getLinkAnchorFromHit(hand.rayHitInfo, hand.grappleHitPoint);
            if (hoverAnchor && !this.sameLinkEndpoint(hoverAnchor, this.pendingLinkAnchor)) {
                end = this.getAnchorWorldPosition(hoverAnchor);
                break;
            }
        }

        Giz.DrawCrosshair(start, Quat.identity, 0.7, new Color(0.45, 1.0, 0.85, 1.0));
        if (!end) {
            this.hideLinkPreview();
            return;
        }

        this.linkPreviewLineRenderer.enabled = true;
        this.linkPreviewLineRenderer.positionCount = 2;
        this.linkPreviewLineRenderer.SetPosition(0, start);
        this.linkPreviewLineRenderer.SetPosition(1, end);
    }

    private hideLinkPreview(): void {
        if (this.linkPreviewLineRenderer.enabled) {
            this.linkPreviewLineRenderer.enabled = false;
        }
    }

    private clearPendingLinkAnchor(): void {
        this.pendingLinkAnchor = null;
        this.pendingLinkHandKey = null;
        this.hideLinkPreview();
    }

    private getAnchorWorldPosition(anchor: LinkAnchor): CS.UnityEngine.Vector3 {
        return anchor.rigidbody ? anchor.rigidbody.transform.TransformPoint(anchor.localAnchor) : anchor.localAnchor;
    }

    private destroyObjectLinkAt(index: number, notify: boolean = true): void {
        const link = this.objectLinks[index];
        if (!link) {
            return;
        }

        for (const hand of this.hands) {
            if (hand.hoveredLink === link) {
                hand.hoveredLink = null;
            }
        }

        this.objectLinks.splice(index, 1);
        if (notify) this.network?.close(link.web.id);
        if (link.lineRenderer) {
            this.destroyLineRenderer(link.lineRenderer);
        }
    }

    private destroyObjectLink(link: ObjectLink): void {
        const index = this.objectLinks.indexOf(link);
        if (index >= 0) {
            this.destroyObjectLinkAt(index);
        }
    }

    private destroyAllObjectLinks(): void {
        for (let i = this.objectLinks.length - 1; i >= 0; i--) {
            this.destroyObjectLinkAt(i);
        }
    }

    private isValidRigidBody(rb: CS.Px5.Unity.PxRigidBody | null): rb is CS.Px5.Unity.PxRigidBody {
        return !!rb && rb.valid;
    }

    private isFiniteScalar(value: number): boolean {
        return value === value && value !== Number.POSITIVE_INFINITY && value !== Number.NEGATIVE_INFINITY;
    }

    private isFiniteVector(value: CS.UnityEngine.Vector3 | null): value is CS.UnityEngine.Vector3 {
        return !!value && this.isFiniteScalar(value.x) && this.isFiniteScalar(value.y) && this.isFiniteScalar(value.z);
    }

    private isValidAimPoint(origin: CS.UnityEngine.Vector3, point: CS.UnityEngine.Vector3 | null): point is CS.UnityEngine.Vector3 {
        if (!this.isFiniteVector(origin) || !this.isFiniteVector(point)) {
            return false;
        }

        const maxPreviewDistance = this.shotDistance + this.shotRadius * 4.0;
        return Vec3.Distance(origin, point) <= maxPreviewDistance;
    }

    private safeDirection(direction: CS.UnityEngine.Vector3, fallback: CS.UnityEngine.Vector3): CS.UnityEngine.Vector3 {
        if (this.isFiniteVector(direction) && direction.sqrMagnitude > 0.0001) {
            return direction.normalized;
        }
        if (this.isFiniteVector(fallback) && fallback.sqrMagnitude > 0.0001) {
            return fallback.normalized;
        }
        return Vec3.forward;
    }

    private updateActiveGrapple(
        character: VX.Entity.EntityCharacter,
        hand: HandState,
        shotPosition: CS.UnityEngine.Vector3
    ): void {
        const torsoPos = this.getBodyJointPos(character, hand);
        const anchorPos = this.getAnchorWorldPos(hand);
        const toAnchor = Vec3.op_Subtraction(anchorPos, torsoPos);
        const dist = toAnchor.magnitude;

        hand.ropeLength = Mathf.Min(hand.ropeLength, dist);

        const handDelta = this.getControllerPullDelta(hand);
        // Take the larger of two pull signals:
        //   - movement along character-backward (-Hip.forward): reliable when swinging around a pole
        //   - movement away from anchor (rope direction): reliable when anchor is not directly forward (e.g. above)
        const hipBody = ModAPI.GetCharacterBody(character, "Hip");
        const ropeDir = dist > 0.0001 ? toAnchor.normalized : Vec3.zero;
        const pullFromBack = hipBody ? -Vec3.Dot(handDelta, hipBody.transform.forward) : 0;
        const pullFromRope = -Vec3.Dot(handDelta, ropeDir);
        const pullInput = Math.max(pullFromBack, pullFromRope);

        const strongReelPull = pullInput > this.reelPullInertiaClearThreshold;
        if (strongReelPull && !hand.hadStrongReelPullLastFrame) {
            hand.pendingReelInertiaClear = true;
        }
        hand.hadStrongReelPullLastFrame = strongReelPull;
        hand.reelSoundActive = pullInput * this.reelSpeedMultiplier > 0.05;

        this.updateJointMode(hand, anchorPos, dist, pullInput, shotPosition);
    }

    private getControllerPullDelta(hand: HandState): CS.UnityEngine.Vector3 {
        const controller = this.getControllerTransform(hand.isLeft);
        if (!controller || !controller.gameObject.activeInHierarchy) {
            hand.prevControllerLocalPos = null;
            return Vec3.zero;
        }

        const currentLocalPos = controller.localPosition;
        if (!hand.prevControllerLocalPos) {
            hand.prevControllerLocalPos = currentLocalPos;
            return Vec3.zero;
        }

        const localDelta = Vec3.op_Subtraction(currentLocalPos, hand.prevControllerLocalPos);
        hand.prevControllerLocalPos = currentLocalPos;
        return controller.parent ? controller.parent.TransformDirection(localDelta) : localDelta;
    }

    private updateJointMode(
        hand: HandState,
        anchorPos: CS.UnityEngine.Vector3,
        dist: number,
        pullInput: number,
        shotPos: CS.UnityEngine.Vector3
    ): void {
        if (!hand.joint) {
            return;
        }

        hand.ropeLength = Mathf.Min(hand.ropeLength, dist);
        hand.ropeLength -= pullInput * this.reelSpeedMultiplier;
        hand.ropeLength = Mathf.Max(hand.ropeLength, this.stopPullDistance);

        const lim = hand.joint.linearLimit;
        lim.limit = Mathf.Max(hand.ropeLength, 0.01);
        hand.joint.linearLimit = lim;
        if (hand.web) this.network?.setRopeLength(hand.web, lim.limit);

        Giz.DrawRay(shotPos, Vec3.op_Multiply(Vec3.op_Subtraction(anchorPos, shotPos).normalized, pullInput * this.reelSpeedMultiplier), Color.yellow);
        if (Giz.show) {
            var pA = hand.joint.transform.TransformPoint(hand.joint.anchor);
            var pB = hand.joint.connectedBody?.transform.TransformPoint(hand.joint.connectedAnchor) ?? Vec3.zero;
            Giz.DrawLine(pA, pB, Color.red);
            Giz.DrawLabel(Vec3.Lerp(pA, pB, 0.5), "RopeLen: " + hand.ropeLength.toFixed(2), Color.red);
        }
    }

    private applyAbilityPull(character: VX.Entity.EntityCharacter, hand: HandState): boolean {
        const anchorPos = this.getAnchorWorldPos(hand);
        const torsoPos = this.getBodyJointPos(character, hand);
        const toAnchor = Vec3.op_Subtraction(anchorPos, torsoPos);
        const dist = toAnchor.magnitude;
        if (dist <= this.stopPullDistance) {
            return false;
        }

        const pullDir = toAnchor.normalized;
        const rigidbodies = ModAPI.GetEntityRigidbodies(character);
        for (let i = 0; i < rigidbodies.Length; i++) {
            const rb = rigidbodies.get_Item(i) as CS.Px5.Unity.PxRigidBody | null;
            if (!rb) {
                continue;
            }

            rb.AddForce(Vec3.op_Multiply(pullDir, this.abilityPullSpeed), ForceMode.Acceleration);
        }

        hand.ropeLength = Mathf.Max(hand.ropeLength - this.abilityPullSpeed * CS.UnityEngine.Time.fixedDeltaTime, this.stopPullDistance);
        if (hand.joint) {
            const lim = hand.joint.linearLimit;
            lim.limit = Mathf.Max(hand.ropeLength, 0.01);
            hand.joint.linearLimit = lim;
            if (hand.web) this.network?.setRopeLength(hand.web, lim.limit);
        }
        return true;
    }

    private applySwingAssist(character: VX.Entity.EntityCharacter): void {
        const cam = CS.UnityEngine.Camera.main;
        const moveInput = this.input.GetMoveInput();
        const rawMove = new Vec3(moveInput.x, 0, moveInput.y);
        let move = rawMove;
        if (cam) {
            move = Quat.op_Multiply(cam.transform.rotation, move);
        }
        if (move.y < 0) {
            move.y = 0;
        }

        const grounded = ModAPI.IsCharacterGrounded(character);
        if (grounded) {
            return;
        }

        if (move.sqrMagnitude <= 0.0001) {
            return;
        }

        const vel = Vec3.op_Multiply(move, CS.UnityEngine.Time.fixedDeltaTime * this.swingForceMultiplier);
        const hipRb = ModAPI.GetCharacterBody(character, "Hip");

        if (hipRb) {
            hipRb.AddForce(vel, ForceMode.VelocityChange);
        }
        ModAPI.AddCharacterMotion(character, vel, ForceMode.VelocityChange);
    }

    // Returns the world-space position of the joint's anchor on the character body.
    // When the joint exists, use its actual transform point so that rope-length
    // comparisons are consistent with the physics constraint; fall back to the
    // Torso bone or main rigidbody when the joint is not yet created.
    private getBodyJointPos(character: VX.Entity.EntityCharacter, hand: HandState): CS.UnityEngine.Vector3 {
        if (hand.joint) {
            return hand.joint.transform.TransformPoint(hand.joint.anchor);
        }
        const torso = ModAPI.GetCharacterBody(character, "Torso");
        if (torso) {
            return torso.transform.position;
        }
        const mainRb = ModAPI.GetEntityMainRigidbody(character);
        return mainRb ? mainRb.transform.position : this.bindTo.transform.position;
    }

    private attachJoint(
        character: VX.Entity.EntityCharacter,
        hand: HandState
    ): boolean {
        const joint = hand.web ? this.network?.getJoint(hand.web) : null;
        if (!joint) return false;
        hand.ropeLength = hand.web!.length;
        hand.joint = joint;
        hand.jointBody = ModAPI.GetCharacterBody(character, "LocoBall");
        return true;
    }
    private getAnchorWorldPos(hand: HandState): CS.UnityEngine.Vector3 {
        if (hand.joint) {
            const connectedBody = hand.joint.connectedBody;
            const connectedAnchor = hand.joint.connectedAnchor;
            if (connectedBody?.valid) {
                return connectedBody.transform.TransformPoint(connectedAnchor);
            }
            return connectedAnchor;
        }
        return hand.grappleHitPoint;
    }

    private updateRopeRenderer(hand: HandState, shotPosition: CS.UnityEngine.Vector3): void {
        const renderer = hand.lineRenderer;
        renderer.enabled = true;
        renderer.positionCount = 2;
        renderer.SetPosition(0, shotPosition);
        renderer.SetPosition(1, this.getAnchorWorldPos(hand));
    }

    private hideRopeRenderer(hand: HandState): void {
        if (hand.lineRenderer.enabled) {
            hand.lineRenderer.enabled = false;
        }
    }

    private setGrappleDrags(character: VX.Entity.EntityCharacter): void {
        if (this.savedDrags) return;
        const rigidbodies = ModAPI.GetEntityRigidbodies(character);
        this.savedDrags = [];

        for (let i = 0; i < rigidbodies.Length; i++) {
            const rb = rigidbodies.get_Item(i) as CS.Px5.Unity.PxRigidBody | null;
            if (!rb) {
                continue;
            }

            this.savedDrags.push({ body: rb, drag: rb.drag });
            rb.drag = 0.2;
        }
    }

    private restoreGrappleDrags(): void {
        if (!this.savedDrags) {
            return;
        }

        for (const saved of this.savedDrags) {
            if (saved.body && saved.body.valid) saved.body.drag = saved.drag;
        }

        this.savedDrags = null;
    }

    private clearCharacterInertia(character: VX.Entity.EntityCharacter): void {
        const rigidbodies = ModAPI.GetEntityRigidbodies(character);
        for (let i = 0; i < rigidbodies.Length; i++) {
            const rb = rigidbodies.get_Item(i) as CS.Px5.Unity.PxRigidBody | null;
            if (!rb) {
                continue;
            }

            rb.velocity = Vec3.zero;
            rb.angularVelocity = Vec3.zero;
        }

        ModAPI.SetCharacterVelocity(character, Vec3.zero);
    }

    private updateContinuousSounds(_character: VX.Entity.EntityCharacter): void {
        let reelActive = false;

        for (const hand of this.hands) {
            reelActive = reelActive || hand.reelSoundActive;
        }

        this.setContinuousSoundState(this.moveJetSound, false);
        this.setContinuousSoundState(this.reelRopeSound, reelActive);
    }

    private setContinuousSoundState(soundEvent: CS.Sonity.SoundEvent | null, active: boolean): void {
        if (soundEvent == null) {
            return;
        }

        if (active) {
            if (!ModAPI.IsSoundPlaying(soundEvent, this.bindTo.transform)) {
                ModAPI.PlaySoundOnTransform(soundEvent, this.bindTo.transform);
            }
        } else {
            ModAPI.StopSoundOnTransform(soundEvent, this.bindTo.transform);
        }
    }

    private stopContinuousSound(soundEvent: CS.Sonity.SoundEvent | null): void {
        if (soundEvent == null) {
            return;
        }

        ModAPI.StopSoundOnTransform(soundEvent, this.bindTo.transform);
    }

    private playHookShot(hit: CS.Px5.UnityExtensions.RaycastHit, position: CS.UnityEngine.Vector3): void {
        if (this.hookShotSound) {
            ModAPI.PlaySoundAtPosition(this.hookShotSound, this.bindTo.transform, position);
        }
        ModAPI.PlayBulletHitSound(this.getBulletHitMaterialId(hit, position), position);
    }

    private getBulletHitMaterialId(hit: CS.Px5.UnityExtensions.RaycastHit | null, _position: CS.UnityEngine.Vector3): number {
        if (!hit) {
            return 0;
        }

        const voxel = ModAPI.GetVoxelAtHit(hit);
        return voxel && voxel.IsSolid() ? voxel.ID : 0;
    }

    private startFireAnimation(
        hand: HandState,
        startPos: CS.UnityEngine.Vector3,
        endPos: CS.UnityEngine.Vector3,
        followAnchor: LinkAnchor | null = null
    ): void {
        const dir = Vec3.op_Subtraction(endPos, startPos).normalized;

        // Vertical offset axis: Take the component of up perpendicular to the rope direction.
        const upDot = Vec3.Dot(Vec3.up, dir);
        let perp = Vec3.op_Subtraction(Vec3.up, Vec3.op_Multiply(dir, upDot));
        if (perp.sqrMagnitude < 0.001) {
            const fwdDot = Vec3.Dot(Vec3.forward, dir);
            perp = Vec3.op_Subtraction(Vec3.forward, Vec3.op_Multiply(dir, fwdDot));
        }

        hand.fireAnimElapsed  = 0;
        hand.fireAnimStartPos = startPos;
        hand.fireAnimEndPos   = endPos;
        hand.fireAnimPerp     = perp.normalized;
        hand.fireAnimFollowAnchor = followAnchor;

        hand.lineRenderer.enabled       = true;
        hand.lineRenderer.positionCount = 14;
    }

    // The animation is driven every frame and returns true if the animation is still playing (the caller skips regular rope rendering).
    private tickFireAnimation(hand: HandState, dt: number, shotPosition: CS.UnityEngine.Vector3): boolean {
        const FIRE_SEGMENTS   = 24;
        const FIRE_DURATION   = 0.13;
        const FIRE_CURVATURE  = 0.01;
        const FIRE_CYCLES     = 1.5;
        const SETTLE_DURATION = 0.30;
        const SETTLE_AMP      = 0.025;
        const SETTLE_FREQ     = 24.0;

        if (hand.fireAnimElapsed < 0) {
            return false;
        }

        hand.fireAnimElapsed += dt;

        const startPos = shotPosition;
        // Read the anchor point world coordinates dynamically every frame, following the target object.
        const liveEnd  = this.getFireAnimationEndPos(hand);
        const perp     = hand.fireAnimPerp;
        const totalLen = Vec3.Distance(hand.fireAnimStartPos, hand.fireAnimEndPos);
        const lr       = hand.lineRenderer;

        lr.enabled       = true;
        lr.positionCount = FIRE_SEGMENTS;

        if (hand.fireAnimElapsed <= FIRE_DURATION) {
            // ── Phase 1：The rope shoots forward in waves. ──────────────────────────
            const t         = Mathf.Clamp01(hand.fireAnimElapsed / FIRE_DURATION);
            const tipPos    = Vec3.Lerp(startPos, liveEnd, t);
            const amplitude = t * (1 - t) * 4.0 * totalLen * FIRE_CURVATURE;

            for (let i = 0; i < FIRE_SEGMENTS; i++) {
                const frac     = i / (FIRE_SEGMENTS - 1);
                const straight = Vec3.Lerp(startPos, tipPos, frac);
                const wave     = Mathf.Sin(frac * Mathf.PI * FIRE_CYCLES * 2.0) * amplitude * (1.0 - frac);
                lr.SetPosition(i, Vec3.op_Addition(straight, Vec3.op_Multiply(perp, wave)));
            }
        } else if (hand.fireAnimElapsed <= FIRE_DURATION + SETTLE_DURATION) {
            // ── Phase 2：Slight elastic oscillation decay after impact ──────────────────────
            const settleT   = hand.fireAnimElapsed - FIRE_DURATION;
            const t         = Mathf.Clamp01(settleT / SETTLE_DURATION);
            const amplitude = (1 - t) * (1 - t) * totalLen * SETTLE_AMP;

            for (let i = 0; i < FIRE_SEGMENTS; i++) {
                const frac     = i / (FIRE_SEGMENTS - 1);
                // Standing waves: spatially largest in the middle, oscillating in time.
                const straight = Vec3.Lerp(startPos, liveEnd, frac);
                const wave     = Mathf.Sin(frac * Mathf.PI) * Mathf.Sin(settleT * SETTLE_FREQ) * amplitude;
                lr.SetPosition(i, Vec3.op_Addition(straight, Vec3.op_Multiply(perp, wave)));
            }
        } else {
            // The animation ends, and the rope returns to normal at 2 points.
            hand.fireAnimElapsed    = -1;
            hand.fireAnimFollowAnchor = null;
            lr.positionCount        = 2;
            return false;
        }

        return true;
    }

    private getFireAnimationEndPos(hand: HandState): CS.UnityEngine.Vector3 {
        const followAnchor = hand.fireAnimFollowAnchor;
        if (followAnchor && this.isValidLinkAnchor(followAnchor)) {
            return this.getAnchorWorldPosition(followAnchor);
        }

        return hand.isGrappling ? this.getAnchorWorldPos(hand) : hand.fireAnimEndPos;
    }

    private releaseHand(hand: HandState, notify: boolean = true): void {
        const cast = hand.cast;
        hand.cast = null;
        cast?.Cancel("GrappleEnded");
        const character = this.getCharacter();
        const web = hand.web;
        if (web || hand.isGrappling) traceWeb(this.bindTo, "grapple-release", { hand: hand.key, id: web?.id, notify });
        hand.web = null;
        if (notify && web) this.network?.close(web.id);

        hand.fireAnimElapsed = -1;
        hand.fireAnimFollowAnchor = null;
        hand.linkCompleteAnimElapsed = -1;
        hand.linkCompleteAnimAnchorA = null;
        hand.linkCompleteAnimAnchorB = null;
        hand.lineRenderer.positionCount = 2;
        this.hideRopeRenderer(hand);
        hand.isGrappling = false;
        hand.joint = null;
        hand.jointBody = null;
        hand.rayHitInfo = null;
        hand.prevControllerLocalPos = null;
        hand.ropeLength = 0;
        hand.pendingReelInertiaClear = false;
        hand.hadStrongReelPullLastFrame = false;
        hand.wasAbilityBoostActive = false;
        hand.reelSoundActive = false;

        let stillGrappling = false;
        for (const other of this.hands) {
            if (other !== hand && other.isGrappling) {
                stillGrappling = true;
                break;
            }
        }
        if (character && (web || this.savedDrags)) ModAPI.SetCharacterHanging(character, stillGrappling);
        if (!stillGrappling) {
            this.restoreGrappleDrags();
            this.stopContinuousSound(this.moveJetSound);
            this.stopContinuousSound(this.reelRopeSound);
        }
    }
}
