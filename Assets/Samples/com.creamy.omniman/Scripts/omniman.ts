const ModAPI = VX.Mod.ModAPI;
const EntityCharacterType = puerts.$typeof(VX.Entity.EntityCharacter);
const VoxelDestructorType = puerts.$typeof(VX.Destruction.VoxelDestructor);
const Vec3 = CS.UnityEngine.Vector3;

type CollisionCallback = (collision: CS.Px5.UnityExtensions.Collision) => void;

interface ModeCycleInput {
    Enable(): void;
    Dispose(): void;
    WasPressedThisFrame(): boolean;
}

// Input System types are available at runtime but absent from the generated mod typings.
const InputAction = (CS.UnityEngine as unknown as {
    InputSystem: { InputAction: new (name: string, type: number, binding: string, interactions: string, processors: string, expectedControlType: string) => ModeCycleInput };
}).InputSystem.InputAction;

enum CombatMode { Punch, Impact, Normal }

interface CollisionRegistrableActor {
    RegisterOnCollisionEnter(cb: CollisionCallback): void;
    UnregisterOnCollisionEnter(cb: CollisionCallback): void;
    enableCollisionEvent: boolean;
}

interface ImpactBody {
    name: string;
    rb: CS.Px5.Unity.PxRigidBody;
    handler: CollisionCallback;
    nextAllowedTime: number;
    originalContactModify: boolean;
    originalPenetration: boolean;
    originalCollisionEvent: boolean;
    lastPosition: CS.UnityEngine.Vector3;
    lastSampleTime: number;
    sampledSpeed: number;
}

interface LaunchedCharacter {
    character: VX.Entity.EntityCharacter;
    body: CS.Px5.Unity.PxRigidBody;
    direction: CS.UnityEngine.Vector3;
    startPosition: CS.UnityEngine.Vector3;
    startTime: number;
    multiplier: number;
}

const STRIKE_BODY_NAMES = [
    "Hip", "Torso", "Head",
    "LeftArmUp", "RightArmUp",
    "LeftArmLow", "RightArmLow",
    "LeftHand", "RightHand",
    "LeftLegUp", "RightLegUp",
] as const;

const LAUNCH_LIMBS = new Set<string>([
    "LeftHand", "RightHand",
]);

export class OmniMan {
    private readonly bindTo: VX.Mod.JsComponentProxy;
    private character: VX.Entity.EntityCharacter | null = null;
    private readonly avatarAbilitiesAllowed: boolean;
    private destructionModeEnabled = false;
    private combatMode = CombatMode.Punch;
    private modeCycleInput: ModeCycleInput | null = null;
    private abilityInput: VX.Mod.ModAPI.Input | null = null;
    private abilityRWasPressed = false;
    private modeText: CS.TMPro.TMP_Text | null = null;
    private modeTextHideTime = 0;

    private readonly velocityThreshold: number = 1.0;
    private readonly demolishWallThreshold: number = 1.0;
    private readonly explosionOffsetMin: number = -0.15;
    private readonly explosionOffsetMax: number = 0.6;
    private readonly demolishRadius: number = 0.6;
    private readonly demolishForce: number = 30;
    private readonly spreadAngle: number = 45;
    private readonly maxFragments: number = 32;

    private readonly punchMinSpeed = 0.75;
    private readonly punchReferenceSpeed = 4;
    private readonly punchMinMultiplier = 0.6;
    private readonly punchMaxMultiplier = 6;
    private readonly punchVelocity = 16;
    private readonly punchTorqueVelocity = 5;
    private readonly punchCooldown = 0.08;
    private readonly launchedContactRadius = 1.15;
    private readonly launchedMinTravel = 1.2;
    private readonly launchedImpactGraceTime = 0.12;
    private readonly launchedMaxTrackTime = 2.25;
    private readonly buildingExplosionRadius = 5.5;
    private readonly buildingExplosionForce = 115;
    private readonly buildingExplosionMaxFragments = 96;
    private readonly buildingExplosionVelocity = 28;
    private readonly launchedTargets = new Map<number, LaunchedCharacter>();
    private readonly speedScaleMax = 2.0;
    private readonly punchDirectionWeight = 0.7;

    private readonly cooldownSeconds: number = 0.05;

    // Flight-mode voxel plow. Mask mirrors LayerMasksHelper.bulletHitLayerMask:
    // Ragdoll, Ragdoll_VRCam_Hide, Item, Item_Projectile_Ignore, Building.
    private readonly flightCullRadiusMax: number = 1.0;
    private readonly flightCullForwardOffset: number = 0.5;
    private readonly flightCullSpeedThreshold: number = 4.0;
    private readonly flightCullSpeedForFull: number = 8.0;
    private readonly flightVerticalSpeedBoost: number = 1.8;
    // Leading "strike" sphere: small ball further forward that fires DemolishVoxelSphere
    // (fragments + force) on overlap, before the cull cylinder silently carves the trail.
    private readonly flightStrikeRadius: number = 1.0;
    private readonly flightStrikeRadiusMin: number = 0.2;
    private readonly flightStrikeForwardOffset: number = 1.5;
    private readonly flightStrikeForwardOffsetMin: number = 0.25;
    private readonly flightStrikeForce: number = 25;
    private readonly flightStrikeMaxFragments: number = 6;
    private readonly flightStrikeSpreadAngle: number = 60;
    private readonly flightImpactSoundIntervalMin: number = 0.35;
    private readonly flightImpactSoundIntervalMax: number = 0.7;
    private readonly flightImpactSoundVolumeMin: number = 28;
    private readonly flightImpactSoundVolumeMax: number = 56;
    private readonly flightMetalSweetenerChance: number = 0.28;
    private readonly flightMetalSweetenerIntervalMin: number = 0.6;
    private readonly flightMetalSweetenerIntervalMax: number = 1.4;
    private readonly woodMaterialId: number = 1;
    private flightCullLayerMask: number = 0;
    private readonly seenDestructorIds = new Set<number>();
    private nextFlightCullDebugLogTime: number = 0;
    private nextFlightImpactSoundTime: number = 0;
    private nextFlightMetalSweetenerTime: number = 0;
    private soundMgr: any = null;
    private hasLastChestPosition: boolean = false;
    private lastChestPosition: CS.UnityEngine.Vector3 = Vec3.zero;

    private readonly limbBodies: ImpactBody[] = [];

    constructor(bindTo: VX.Mod.JsComponentProxy) {
        this.bindTo = bindTo;
        this.character = bindTo.GetComponent(EntityCharacterType) as VX.Entity.EntityCharacter | null;
        // Existing prefab flag distinguishes player avatars from NPC variants.
        const props = bindTo.GetComponent(puerts.$typeof(VX.Mod.JsProperties)) as VX.Mod.JsProperties | null;
        this.avatarAbilitiesAllowed = props !== null && props.Get("DestructionModeAllowed") === true;
        if (!this.avatarAbilitiesAllowed) this.combatMode = CombatMode.Normal;

        this.bindTo.onStart = () => this.onStart();
        this.bindTo.onEnable = () => this.setupImpactBodies();
        this.bindTo.onDestroy = () => this.onDestroy();
        this.bindTo.onDisable = () => this.onDisable();
        this.bindTo.onUpdate = (dt) => this.onUpdate(dt);

        CS.UnityEngine.Debug.Log(
            `[OmniMan DEBUG 2026-05-06] constructor loaded: flightCullSpeedThreshold=${this.flightCullSpeedThreshold}, explosionOffsetMin=${this.explosionOffsetMin}, explosionOffsetMax=${this.explosionOffsetMax}`
        );

        const LayerMask = CS.UnityEngine.LayerMask;
        const layerNames = ["Ragdoll", "Ragdoll_VRCam_Hide", "Item", "Item_Projectile_Ignore", "Building"];
        let mask = 0;
        for (const n of layerNames) {
            const idx = LayerMask.NameToLayer(n);
            if (idx >= 0) mask |= (1 << idx);
        }
        this.flightCullLayerMask = mask;
    }

    private onUpdate(deltaTime: number): void {
        this.updateCombatModeInput();
        this.setDestructionMode(this.combatMode === CombatMode.Impact);
        if (this.combatMode !== CombatMode.Normal && this.limbBodies.length < 2) this.setupImpactBodies();
        if (this.combatMode === CombatMode.Punch) {
            this.updatePunchHandSpeeds();
            this.updateLaunchedTargets();
        }
        this.updateModeNotification();
        if (!this.destructionModeEnabled || !this.character) return;

        const ch = this.character as unknown as { IsFlying: boolean };
        if (ch.IsFlying !== true) {
            if (this.hasLastChestPosition) {
                this.logFlightCullDebug(CS.UnityEngine.Time.time, "RESET not flying");
            }
            this.hasLastChestPosition = false;
            return;
        }

        const chestRb = ModAPI.GetCharacterBody(this.character, "Torso") as CS.Px5.Unity.PxRigidBody | null;
        if (!chestRb || deltaTime <= 0) {
            this.hasLastChestPosition = false;
            this.logFlightCullDebug(
                CS.UnityEngine.Time.time,
                `RESET invalid sample hasChest=${chestRb !== null} dt=${deltaTime.toFixed(3)}`
            );
            return;
        }

        const chestPosition = chestRb.transform.position;
        if (!this.hasLastChestPosition) {
            this.lastChestPosition = chestPosition;
            this.hasLastChestPosition = true;
            this.logFlightCullDebug(
                CS.UnityEngine.Time.time,
                `FIRST_SAMPLE source=chestPositionDelta(Torso) pos=(${chestPosition.x.toFixed(2)}, ${chestPosition.y.toFixed(2)}, ${chestPosition.z.toFixed(2)})`
            );
            return;
        }

        const chestDelta = Vec3.op_Subtraction(chestPosition, this.lastChestPosition);
        this.lastChestPosition = chestPosition;

        const flightDir = chestDelta.sqrMagnitude > 1e-6 ? chestDelta.normalized : this.character.transform.forward;
        const rawSpeed = chestDelta.magnitude / deltaTime;
        const verticalAmount = Math.abs(flightDir.y);
        const speed = rawSpeed * (1 + (this.flightVerticalSpeedBoost - 1) * verticalAmount);
        const velocityText = `delta=(${chestDelta.x.toFixed(3)}, ${chestDelta.y.toFixed(3)}, ${chestDelta.z.toFixed(3)}) dt=${deltaTime.toFixed(3)}`;
        const now = CS.UnityEngine.Time.time;
        if (speed < this.flightCullSpeedThreshold) {
            this.logFlightCullDebug(now, `BLOCKED source=chestPositionDelta(Torso) rawSpeed=${rawSpeed.toFixed(2)} boostedSpeed=${speed.toFixed(2)} vertical=${verticalAmount.toFixed(2)} ${velocityText} threshold=${this.flightCullSpeedThreshold}`);
            return;
        }

        const speedScale = Math.min(1, (speed - this.flightCullSpeedThreshold) / (this.flightCullSpeedForFull - this.flightCullSpeedThreshold));
        const easedSpeedScale = speedScale * speedScale * (3 - 2 * speedScale);
        const radius = this.flightCullRadiusMax * easedSpeedScale;
        if (radius <= 0.01) return;
        this.logFlightCullDebug(now, `ACTIVE source=chestPositionDelta(Torso) rawSpeed=${rawSpeed.toFixed(2)} boostedSpeed=${speed.toFixed(2)} vertical=${verticalAmount.toFixed(2)} ${velocityText} dir=(${flightDir.x.toFixed(2)}, ${flightDir.y.toFixed(2)}, ${flightDir.z.toFixed(2)}) radius=${radius.toFixed(2)} threshold=${this.flightCullSpeedThreshold}`);

        const characterTransform = this.character.transform;

        // Strike sphere: fragments + force on overlap.
        const strikeForwardOffset = this.flightStrikeForwardOffsetMin + (this.flightStrikeForwardOffset - this.flightStrikeForwardOffsetMin) * easedSpeedScale;
        const strikeRadius = this.flightStrikeRadiusMin + (this.flightStrikeRadius - this.flightStrikeRadiusMin) * easedSpeedScale;
        const origin = chestPosition;
        const strikeCenter = Vec3.op_Addition(origin, Vec3.op_Multiply(flightDir, strikeForwardOffset));
        const strikeColliders = CS.Px5.Unity.PxPhysics.OverlapSphere(strikeCenter, strikeRadius, this.flightCullLayerMask);
        if (strikeColliders && strikeColliders.Length > 0) {
            const struckIds = new Set<number>();
            for (let i = 0; i < strikeColliders.Length; i++) {
                const c = strikeColliders.get_Item(i) as CS.Px5.Unity.PxCollider;
                if (!c) continue;
                const vd = c.GetComponentInParent(VoxelDestructorType) as VX.Destruction.VoxelDestructor | null;
                if (!vd || !ModAPI.IsVoxelDestructible(vd)) continue;
                if (vd.transform.IsChildOf(characterTransform)) continue;
                const hitCharacter = c.GetComponentInParent(EntityCharacterType) as VX.Entity.EntityCharacter | null;
                const isOtherCharacter = hitCharacter !== null && hitCharacter !== this.character;
                const id = vd.GetInstanceID();
                if (struckIds.has(id)) continue;
                struckIds.add(id);
                ModAPI.DemolishVoxelSphere(
                    vd,
                    strikeCenter,
                    strikeRadius,
                    this.flightStrikeForce,
                    flightDir,
                    this.flightStrikeSpreadAngle * (Math.PI / 180),
                    this.flightStrikeMaxFragments
                );
                this.playFlightImpactSound(vd, strikeCenter, easedSpeedScale, isOtherCharacter);
            }
        }

        // Cull cylinder: silent trail clear with per-frame shape jitter.
        const center = Vec3.op_Addition(origin, Vec3.op_Multiply(flightDir, this.flightCullForwardOffset));
        const colliders = CS.Px5.Unity.PxPhysics.OverlapSphere(center, radius, this.flightCullLayerMask);
        if (!colliders || colliders.Length === 0) return;

        this.seenDestructorIds.clear();

        const wobbleVec = CS.UnityEngine.Random.insideUnitSphere;
        const wobbleAlongFwd = Vec3.Dot(wobbleVec, flightDir);
        const lateralWobble = Vec3.op_Subtraction(wobbleVec, Vec3.op_Multiply(flightDir, wobbleAlongFwd));
        const wobbleStrength = radius * 0.4;
        const end1 = origin;
        const end2Base = Vec3.op_Addition(center, Vec3.op_Multiply(flightDir, radius));
        const end2 = Vec3.op_Addition(end2Base, Vec3.op_Multiply(lateralWobble, wobbleStrength));
        const radiusJittered = radius * (0.85 + CS.UnityEngine.Random.value * 0.3);

        for (let i = 0; i < colliders.Length; i++) {
            const col = colliders.get_Item(i) as CS.Px5.Unity.PxCollider;
            if (!col) continue;

            const vd = col.GetComponentInParent(VoxelDestructorType) as VX.Destruction.VoxelDestructor | null;
            if (!vd || !ModAPI.IsVoxelDestructible(vd)) continue;
            if (vd.transform.IsChildOf(characterTransform)) continue;

            const id = vd.GetInstanceID();
            if (this.seenDestructorIds.has(id)) continue;
            this.seenDestructorIds.add(id);

            ModAPI.ClearVoxelCylinder(vd, end1, end2, radiusJittered);
        }
    }

    private onStart(): void {
        CS.UnityEngine.Debug.Log(
            `[OmniMan DEBUG 2026-05-06] onStart: hasCharacter=${this.character !== null}, flightCullSpeedThreshold=${this.flightCullSpeedThreshold}, explosionOffsetMin=${this.explosionOffsetMin}`
        );
        this.soundMgr = this.resolveSoundManager();
        this.setupImpactBodies();
    }

    private isControlledAvatar(): boolean {
        return this.character !== null && this.character === ModAPI.ControlledCharacter;
    }

    private updateCombatModeInput(): void {
        if (!this.avatarAbilitiesAllowed || !this.isControlledAvatar()) {
            if (this.modeCycleInput) {
                this.modeCycleInput.Dispose();
                this.modeCycleInput = null;
            }
            if (this.abilityInput) {
                this.abilityInput.Dispose();
                this.abilityInput = null;
            }
            this.abilityRWasPressed = false;
            return;
        }
        if (!this.modeCycleInput) {
            this.modeCycleInput = new InputAction("OmniManCombatMode", 1, "<Keyboard>/a", "", "", "Button");
            this.modeCycleInput.Enable();
            this.abilityInput = new ModAPI.Input();
            // The game's right ability maps to the VR right-hand A button.
            this.abilityRWasPressed = this.abilityInput.GetAbilityRInput() >= 0.5;
            return;
        }
        const abilityRPressed = this.abilityInput!.GetAbilityRInput() >= 0.5;
        const cyclePressed = this.modeCycleInput.WasPressedThisFrame() || (abilityRPressed && !this.abilityRWasPressed);
        this.abilityRWasPressed = abilityRPressed;
        if (cyclePressed) {
            this.combatMode = (this.combatMode + 1) % 3;
            this.launchedTargets.clear();
            this.teardownImpactBodies();
            this.setDestructionMode(this.combatMode === CombatMode.Impact);
            this.setupImpactBodies();
            this.showModeNotification();
        }
    }

    private setDestructionMode(enabled: boolean): void {
        enabled = enabled && this.avatarAbilitiesAllowed && this.isControlledAvatar();
        if (enabled === this.destructionModeEnabled) return;
        this.destructionModeEnabled = enabled;
        this.hasLastChestPosition = false;
        this.seenDestructorIds.clear();
        this.nextFlightImpactSoundTime = 0;
        this.nextFlightMetalSweetenerTime = 0;
        this.teardownImpactBodies();
        if (this.bindTo.isActiveAndEnabled) this.setupImpactBodies();
    }

    private setupImpactBodies(): void {
        if (!this.character || this.combatMode === CombatMode.Normal) return;
        for (const name of STRIKE_BODY_NAMES) {
            if (!this.destructionModeEnabled && (this.combatMode !== CombatMode.Punch || !LAUNCH_LIMBS.has(name))) continue;
            if (this.limbBodies.some(entry => entry.name === name)) continue;
            const rb = ModAPI.GetCharacterBody(this.character, name);
            if (!rb || !rb.valid) continue;

            const penetrable = rb as unknown as { hasContactModify: boolean; easyKinematicPenetration: boolean };
            const actor = rb as unknown as CollisionRegistrableActor;
            const entry: ImpactBody = {
                name, rb, handler: null as unknown as CollisionCallback, nextAllowedTime: 0,
                originalContactModify: penetrable.hasContactModify,
                originalPenetration: penetrable.easyKinematicPenetration,
                originalCollisionEvent: actor.enableCollisionEvent,
                lastPosition: rb.worldCenterOfMass,
                lastSampleTime: CS.UnityEngine.Time.time,
                sampledSpeed: 0,
            };
            penetrable.hasContactModify = true;
            if (this.destructionModeEnabled) penetrable.easyKinematicPenetration = true;
            actor.enableCollisionEvent = true;
            entry.handler = (collision) => this.onLimbCollision(entry, collision);
            actor.RegisterOnCollisionEnter(entry.handler);
            this.limbBodies.push(entry);
        }
    }

    private teardownImpactBodies(): void {
        for (const entry of this.limbBodies) {
            if (!entry.rb || !entry.rb.valid) continue;
            const actor = entry.rb as unknown as CollisionRegistrableActor;
            actor.UnregisterOnCollisionEnter(entry.handler);
            actor.enableCollisionEvent = entry.originalCollisionEvent;
            const penetrable = entry.rb as unknown as { hasContactModify: boolean; easyKinematicPenetration: boolean };
            penetrable.hasContactModify = entry.originalContactModify;
            penetrable.easyKinematicPenetration = entry.originalPenetration;
        }
        this.limbBodies.length = 0;
    }

    private onDisable(): void {
        if (this.modeCycleInput) {
            this.modeCycleInput.Dispose();
            this.modeCycleInput = null;
        }
        if (this.abilityInput) {
            this.abilityInput.Dispose();
            this.abilityInput = null;
        }
        this.abilityRWasPressed = false;
        this.setDestructionMode(false);
        if (this.modeText) this.modeText.gameObject.SetActive(false);
        this.teardownImpactBodies();
        this.launchedTargets.clear();
    }

    private onDestroy(): void {
        this.onDisable();
        if (this.modeText) {
            CS.UnityEngine.Object.Destroy(this.modeText.gameObject);
            this.modeText = null;
        }
    }

    private showModeNotification(): void {
        let camera = ModAPI.GetMainCamera();
        if (!camera || !camera.isActiveAndEnabled) camera = CS.UnityEngine.Camera.main;
        if (!camera || !camera.isActiveAndEnabled) return;
        if (!this.modeText) {
            const textType = CS.System.Type.GetType("TMPro.TextMeshPro, Unity.TextMeshPro");
            const go = new CS.UnityEngine.GameObject("OmniManDestructionModeStatus");
            // Camera-attached world text is visible in both VR eyes and flatscreen.
            go.layer = CS.UnityEngine.LayerMask.NameToLayer("Ignore Raycast");
            this.modeText = go.AddComponent(textType) as CS.TMPro.TMP_Text;
            (this.modeText.rectTransform as unknown as { sizeDelta: CS.UnityEngine.Vector2 }).sizeDelta = new CS.UnityEngine.Vector2(18, 2);
            this.modeText.fontSize = 14;
            this.modeText.alignment = CS.TMPro.TextAlignmentOptions.Center;
            this.modeText.overflowMode = CS.TMPro.TextOverflowModes.Overflow;
            (this.modeText as unknown as { raycastTarget: boolean }).raycastTarget = false;
            this.modeText.outlineWidth = 0.2;
            const material = this.modeText.fontMaterial;
            if (material.HasProperty("_ZTestMode")) material.SetFloat("_ZTestMode", 8);
            material.renderQueue = 4000;
        }
        // Reattach on each toggle in case the view switched between Flat and VR.
        const transform = this.modeText.transform;
        transform.SetParent(camera.transform, false);
        transform.localPosition = new Vec3(0, -0.12, 1.1);
        transform.localRotation = CS.UnityEngine.Quaternion.identity;
        transform.localScale = new Vec3(0.04, 0.04, 0.04);
        this.modeText.text = ["Punch Launch Mode [A]", "Impact Destruction Mode [A]", "Normal Mode [A]"][this.combatMode];
        this.modeText.color = this.combatMode !== CombatMode.Normal
            ? new CS.UnityEngine.Color(0.45, 1, 0.55, 1)
            : new CS.UnityEngine.Color(1, 0.8, 0.45, 1);
        this.modeText.gameObject.SetActive(true);
        this.modeText.ForceMeshUpdate();
        this.modeTextHideTime = CS.UnityEngine.Time.unscaledTime + 3.5;
    }

    private updateModeNotification(): void {
        if (this.modeText && CS.UnityEngine.Time.unscaledTime >= this.modeTextHideTime) {
            this.modeText.gameObject.SetActive(false);
        }
    }

    private onLimbCollision(entry: ImpactBody, collision: CS.Px5.UnityExtensions.Collision): void {
        if (!this.character || !collision || !collision.collider || !entry.rb.valid) return;
        if (!ModAPI.CharacterContainsRigidbody(this.character, entry.rb)) return;
        const now = CS.UnityEngine.Time.time;
        if (now < entry.nextAllowedTime) return;
        const collider = this.getTargetCollider(entry.rb, collision);
        if (!collider || this.isCharacterCollider(this.character, collider)) return;
        const limbRb = entry.rb;
        const relativeSpeed = collision.relativeVelocity.magnitude;
        if (this.combatMode === CombatMode.Punch && LAUNCH_LIMBS.has(entry.name)) {
            const speed = Math.max(relativeSpeed, limbRb.velocity.magnitude, entry.sampledSpeed);
            const victim = this.getHitCharacter(collider);
            if (victim && victim !== this.character && speed >= this.punchMinSpeed) {
                const direction = this.safeDirection(limbRb.transform.up, limbRb.velocity);
                const multiplier = Math.max(this.punchMinMultiplier, Math.min(this.punchMaxMultiplier, speed / this.punchReferenceSpeed));
                this.launchVictim(victim, direction, multiplier);
                this.trackLaunchedCharacter(victim, direction, multiplier);
                if (this.soundMgr) this.playCharacterImpactSound(this.getContactPoint(collision, limbRb), 45);
                entry.nextAllowedTime = now + this.punchCooldown;
                return;
            }
        }
        if (!this.destructionModeEnabled || !this.isControlledAvatar()) return;
        const speed = relativeSpeed;
        if (speed < Math.min(this.demolishWallThreshold, this.velocityThreshold)) return;

        const direction = this.getStrikeDirection(limbRb, collision);
        const center = Vec3.op_Addition(
            limbRb.transform.position,
            Vec3.op_Multiply(direction, this.getExplosionOffset(speed))
        );

        const victim = collider.GetComponentInParent(EntityCharacterType) as VX.Entity.EntityCharacter | null;
        const isOtherCharacter = victim && victim !== this.character;

        const directHit = collider.GetComponentInParent(VoxelDestructorType) as VX.Destruction.VoxelDestructor | null;
        const demolishThreshold = isOtherCharacter ? this.velocityThreshold : this.demolishWallThreshold;

        let effectiveDemolishRadius: number;
        if (isOtherCharacter) {
            const t = Math.min(1, speed / (this.velocityThreshold * this.speedScaleMax));
            const easing = t * t * (3 - 2 * t);
            effectiveDemolishRadius = this.demolishRadius * easing;
        } else {
            effectiveDemolishRadius = this.demolishRadius * 2;
        }
        if (directHit && ModAPI.IsVoxelDestructible(directHit) && speed >= demolishThreshold) {
            ModAPI.DemolishVoxelSphere(
                directHit,
                center,
                effectiveDemolishRadius,
                this.demolishForce,
                direction,
                this.spreadAngle,
                this.maxFragments
            );
        }

        entry.nextAllowedTime = now + this.cooldownSeconds;
    }

    private launchVictim(victim: VX.Entity.EntityCharacter, direction: CS.UnityEngine.Vector3, multiplier: number): void {
        const mode = CS.UnityEngine.ForceMode.VelocityChange;
        const velocity = this.punchVelocity * multiplier;
        ModAPI.SetCharacterCurrentState(victim, "KnockedOut");
        ModAPI.AddCharacterMotion(victim, Vec3.op_Multiply(direction, velocity), mode);
        const bodies = ModAPI.GetEntityRigidbodies(victim);
        for (let i = 0; bodies && i < bodies.Length; i++) {
            const rb = bodies.get_Item(i);
            if (!rb || !rb.valid) continue;
            rb.isKinematic = false;
            rb.maxLinearVelocity = Math.max(rb.maxLinearVelocity, velocity * 1.4);
            rb.WakeUp();
            const scale = 0.85 + Math.random() * 0.3;
            rb.AddForce(Vec3.op_Multiply(direction, velocity * scale), mode);
            rb.AddTorque(Vec3.op_Multiply(CS.UnityEngine.Random.insideUnitSphere, this.punchTorqueVelocity * multiplier * scale), mode);
        }
    }

    private updatePunchHandSpeeds(): void {
        const now = CS.UnityEngine.Time.time;
        for (const hand of this.limbBodies) {
            if (!LAUNCH_LIMBS.has(hand.name) || !hand.rb || !hand.rb.valid) continue;
            const position = hand.rb.worldCenterOfMass;
            const dt = now - hand.lastSampleTime;
            if (dt <= 0.00001) continue;
            hand.sampledSpeed = Vec3.Distance(position, hand.lastPosition) / dt;
            hand.lastPosition = position;
            hand.lastSampleTime = now;
        }
    }

    private trackLaunchedCharacter(victim: VX.Entity.EntityCharacter, direction: CS.UnityEngine.Vector3, multiplier: number): void {
        const body = ModAPI.GetCharacterBody(victim, "Torso") || ModAPI.GetCharacterBody(victim, "Hip");
        if (!body || !body.valid) return;
        this.launchedTargets.set(victim.GetInstanceID(), {
            character: victim, body, direction, multiplier,
            startPosition: body.worldCenterOfMass,
            startTime: CS.UnityEngine.Time.time,
        });
    }

    private updateLaunchedTargets(): void {
        const now = CS.UnityEngine.Time.time;
        this.launchedTargets.forEach((target, id) => {
            if (!target.body || !target.body.valid || now - target.startTime >= this.launchedMaxTrackTime) {
                this.launchedTargets.delete(id);
                return;
            }
            const center = target.body.worldCenterOfMass;
            if (now - target.startTime < this.launchedImpactGraceTime || Vec3.Distance(center, target.startPosition) < this.launchedMinTravel) return;
            const colliders = CS.Px5.Unity.PxPhysics.OverlapSphere(center, this.launchedContactRadius, this.flightCullLayerMask, CS.UnityEngine.QueryTriggerInteraction.Ignore);
            for (let i = 0; colliders && i < colliders.Length; i++) {
                const collider = colliders.get_Item(i);
                if (!collider || this.isCharacterCollider(this.character!, collider) || this.isCharacterCollider(target.character, collider)) continue;
                if (this.getHitCharacter(collider)) continue;
                const rb = collider.attachedRigidbody;
                const voxel = collider.GetComponentInParent(VoxelDestructorType) as VX.Destruction.VoxelDestructor | null;
                if (!voxel && (!rb || !rb.valid)) continue;
                const point = collider.ClosestPoint(center);
                const offset = Vec3.op_Subtraction(point, center);
                const flat = new Vec3(offset.x, 0, offset.z);
                if (flat.magnitude < 0.25) continue;
                const forward = new Vec3(target.direction.x, 0, target.direction.z);
                if (forward.sqrMagnitude > 0.0001 && Vec3.Dot(flat.normalized, forward.normalized) < 0.15) continue;
                this.launchedTargets.delete(id);
                this.explodeLaunchedCharacter(target, point);
                break;
            }
        });
    }

    private explodeLaunchedCharacter(target: LaunchedCharacter, center: CS.UnityEngine.Vector3): void {
        const strength = target.multiplier;
        const radius = this.buildingExplosionRadius * Math.sqrt(strength);
        const velocity = this.buildingExplosionVelocity * strength;
        const origin = this.character!.transform.position;
        const direction = this.safeDirection(Vec3.op_Subtraction(origin, center), Vec3.op_UnaryNegation(target.direction));
        ModAPI.PlayVFX("Concrete_Debris", center, 1.2 + strength * 0.45);
        ModAPI.PlaySoundAt("Explosion_Nuke", center);
        const colliders = CS.Px5.Unity.PxPhysics.OverlapSphere(center, radius, this.flightCullLayerMask, CS.UnityEngine.QueryTriggerInteraction.Ignore);
        const seenVoxels = new Set<number>();
        const seenBodies = new Set<number>();
        const seenCharacters = new Set<number>();
        for (let i = 0; colliders && i < colliders.Length; i++) {
            const collider = colliders.get_Item(i);
            if (!collider || this.isCharacterCollider(this.character!, collider) || this.isCharacterCollider(target.character, collider)) continue;
            const victim = this.getHitCharacter(collider);
            if (victim) {
                const id = victim.GetInstanceID();
                if (seenCharacters.has(id)) continue;
                seenCharacters.add(id);
                const bodies = ModAPI.GetEntityRigidbodies(victim);
                for (let j = 0; bodies && j < bodies.Length; j++) this.applyExplosionVelocity(bodies.get_Item(j), center, velocity, seenBodies);
                continue;
            }
            const voxel = collider.GetComponentInParent(VoxelDestructorType) as VX.Destruction.VoxelDestructor | null;
            if (voxel && ModAPI.IsVoxelDestructible(voxel) && !seenVoxels.has(voxel.GetInstanceID())) {
                seenVoxels.add(voxel.GetInstanceID());
                ModAPI.DemolishVoxelSphere(voxel, center, radius, this.buildingExplosionForce * strength, direction, Math.PI, Math.floor(this.buildingExplosionMaxFragments * strength));
            }
            this.applyExplosionVelocity(collider.attachedRigidbody, center, velocity, seenBodies);
        }
    }

    private applyExplosionVelocity(rb: CS.Px5.Unity.PxRigidBody | null, center: CS.UnityEngine.Vector3, velocity: number, seen: Set<number>): void {
        if (!rb || !rb.valid || rb.isKinematic || seen.has(rb.GetInstanceID())) return;
        seen.add(rb.GetInstanceID());
        rb.maxLinearVelocity = Math.max(rb.maxLinearVelocity, velocity * 1.5);
        rb.WakeUp();
        const direction = this.safeDirection(Vec3.op_Subtraction(rb.worldCenterOfMass, center), Vec3.up);
        rb.AddForce(Vec3.op_Multiply(direction, velocity), CS.UnityEngine.ForceMode.VelocityChange);
        rb.AddTorque(Vec3.op_Multiply(CS.UnityEngine.Random.insideUnitSphere, this.punchTorqueVelocity), CS.UnityEngine.ForceMode.VelocityChange);
    }

    private getTargetCollider(rb: CS.Px5.Unity.PxRigidBody, collision: CS.Px5.UnityExtensions.Collision): CS.Px5.Unity.PxCollider | null {
        const collider = collision.collider;
        if (collider && collider.attachedRigidbody !== rb && !collider.transform.IsChildOf(rb.transform)) return collider;
        if (collision.contactCount > 0) {
            const contact = collision.GetContact(0);
            for (const candidate of [contact.otherCollider, contact.thisCollider]) {
                if (candidate && candidate.attachedRigidbody !== rb && !candidate.transform.IsChildOf(rb.transform)) return candidate;
            }
        }
        return null;
    }

    private getContactPoint(collision: CS.Px5.UnityExtensions.Collision, rb: CS.Px5.Unity.PxRigidBody): CS.UnityEngine.Vector3 {
        return collision.contactCount > 0 ? collision.GetContact(0).point : rb.worldCenterOfMass;
    }

    private getHitCharacter(collider: CS.Px5.Unity.PxCollider): VX.Entity.EntityCharacter | null {
        const direct = collider.GetComponentInParent(EntityCharacterType) as VX.Entity.EntityCharacter | null;
        if (direct) return direct;
        const rb = collider.attachedRigidbody;
        if (!rb || !rb.valid) return null;
        const characters = ModAPI.GetAllCharacters();
        for (let i = 0; characters && i < characters.Length; i++) {
            const character = characters.get_Item(i);
            if (character && ModAPI.CharacterContainsRigidbody(character, rb)) return character;
        }
        return null;
    }

    private isCharacterCollider(character: VX.Entity.EntityCharacter, collider: CS.Px5.Unity.PxCollider): boolean {
        if (collider.transform.IsChildOf(character.transform)) return true;
        const rb = collider.attachedRigidbody;
        return rb !== null && rb.valid && ModAPI.CharacterContainsRigidbody(character, rb);
    }

    private safeDirection(direction: CS.UnityEngine.Vector3, fallback: CS.UnityEngine.Vector3): CS.UnityEngine.Vector3 {
        if (Number.isFinite(direction.x) && Number.isFinite(direction.y) && Number.isFinite(direction.z) && direction.sqrMagnitude > 0.0001) return direction.normalized;
        if (Number.isFinite(fallback.x) && Number.isFinite(fallback.y) && Number.isFinite(fallback.z) && fallback.sqrMagnitude > 0.0001) return fallback.normalized;
        return Vec3.forward;
    }

    private getExplosionOffset(speed: number): number {
        const t = Math.min(1, Math.max(0, speed / (this.velocityThreshold * this.speedScaleMax)));
        const eased = t * t * (3 - 2 * t);
        return this.explosionOffsetMin + (this.explosionOffsetMax - this.explosionOffsetMin) * eased;
    }

    private playFlightImpactSound(vd: VX.Destruction.VoxelDestructor, hitPoint: CS.UnityEngine.Vector3, intensity01: number, characterHit: boolean): void {
        const now = CS.UnityEngine.Time.time;
        if (now < this.nextFlightImpactSoundTime) return;
        this.nextFlightImpactSoundTime = now + this.randomRange(this.flightImpactSoundIntervalMin, this.flightImpactSoundIntervalMax);

        const volume = this.flightImpactSoundVolumeMin + (this.flightImpactSoundVolumeMax - this.flightImpactSoundVolumeMin) * Math.min(1, Math.max(0, intensity01));
        if (characterHit) {
            this.playCharacterImpactSound(hitPoint, volume);
            return;
        }

        const materialId = this.sampleVoxelMaterialId(vd, hitPoint);
        this.playMaterialBreakSound(materialId, hitPoint, volume);
    }

    private playCharacterImpactSound(hitPoint: CS.UnityEngine.Vector3, volume: number): void {
        if (!this.soundMgr) return;

        const soundEffectType = (CS.VoxelPlayground.Engine as any).SoundEffectType;
        const impactType = soundEffectType ? soundEffectType.Impact : 2;
        this.soundMgr.PlaySound(VX.Engine.PointDataV2.ID_SKIN, impactType, hitPoint, volume);
    }

    private playMaterialBreakSound(materialId: number, hitPoint: CS.UnityEngine.Vector3, volume: number): void {
        if (!this.soundMgr) return;

        const soundEffectType = (CS.VoxelPlayground.Engine as any).SoundEffectType;
        const breakType = soundEffectType ? soundEffectType.Break : 10;
        const impactLargeType = soundEffectType ? soundEffectType.ImpactLarge : 9;
        const impactType = soundEffectType ? soundEffectType.Impact : 2;

        // Vary the material destruction sound shape so long fly-throughs do not repeat
        // the exact same break/impact pair every time.
        const roll = Math.random();
        if (roll < 0.45) {
            this.soundMgr.PlaySound(materialId, breakType, hitPoint, volume, null, impactLargeType);
        } else if (roll < 0.75) {
            this.soundMgr.PlaySound(materialId, impactLargeType, hitPoint, volume * 0.75, null, impactType);
        } else {
            this.soundMgr.PlaySound(materialId, breakType, hitPoint, volume * 0.85, null, impactLargeType);
            this.soundMgr.PlaySound(materialId, impactLargeType, hitPoint, volume * 0.35, null, impactType);
        }

        this.tryPlayFlightMetalSweetener(hitPoint, volume);
    }

    private sampleVoxelMaterialId(vd: VX.Destruction.VoxelDestructor, worldPos: CS.UnityEngine.Vector3): number {
        const volume = vd.GetComponent(puerts.$typeof(VX.Engine.VoxelVolume)) as VX.Engine.VoxelVolume | null;
        if (volume) {
            const voxel = ModAPI.GetVoxelAtWorld(volume, worldPos);
            if (voxel.IsSolid() && voxel.ID !== 0) {
                return voxel.ID;
            }
        }
        return VX.Engine.PointDataV2.ID_STONE;
    }

    private randomRange(min: number, max: number): number {
        return min + (max - min) * Math.random();
    }

    private tryPlayFlightMetalSweetener(hitPoint: CS.UnityEngine.Vector3, baseVolume: number): void {
        const now = CS.UnityEngine.Time.time;
        if (now < this.nextFlightMetalSweetenerTime) return;
        if (Math.random() > this.flightMetalSweetenerChance) return;

        this.nextFlightMetalSweetenerTime = now + this.randomRange(
            this.flightMetalSweetenerIntervalMin,
            this.flightMetalSweetenerIntervalMax
        );

        if (!this.soundMgr) return;
        const soundEffectType = (CS.VoxelPlayground.Engine as any).SoundEffectType;
        const impactLargeType = soundEffectType ? soundEffectType.ImpactLarge : 9;
        const impactType = soundEffectType ? soundEffectType.Impact : 2;
        const sweetenerMaterialId = Math.random() < 0.55 ? VX.Engine.PointDataV2.ID_METAL : this.woodMaterialId;
        const volume = baseVolume * this.randomRange(0.35, 0.7);

        this.soundMgr.PlaySound(sweetenerMaterialId, impactLargeType, hitPoint, volume, null, impactType, "OmniManImpactSweetener");
    }

    private resolveSoundManager(): any {
        const smCtor = (CS.VoxelPlayground.Sound as any).SoundManager;
        const inst = smCtor ? smCtor.Instance : null;
        if (!inst) {
            CS.UnityEngine.Debug.LogWarning("[OmniMan] SoundManager.Instance not available; flight impact sounds disabled");
        }
        return inst;
    }

    private logFlightCullDebug(now: number, message: string): void {
        if (now < this.nextFlightCullDebugLogTime) return;
        this.nextFlightCullDebugLogTime = now + 1.0;
        CS.UnityEngine.Debug.Log(`[OmniMan DEBUG 2026-05-06] flightCull ${message}`);
    }

    private getStrikeDirection(limbRb: CS.Px5.Unity.PxRigidBody, collision: CS.Px5.UnityExtensions.Collision): CS.UnityEngine.Vector3 {
        const cam = ModAPI.GetMainCamera();
        const camDir = cam && cam.transform ? cam.transform.forward : limbRb.transform.forward;

        // Px5's relativeVelocity points other -> self; negate to get the punch direction.
        const relVel = collision.relativeVelocity;
        if (relVel.sqrMagnitude < 1e-4) return camDir;
        const punchDir = Vec3.op_Multiply(relVel.normalized, -1);

        const w = this.punchDirectionWeight;
        const blended = Vec3.op_Addition(
            Vec3.op_Multiply(punchDir, w),
            Vec3.op_Multiply(camDir, 1 - w)
        );
        if (blended.sqrMagnitude < 1e-6) return camDir;
        return blended.normalized;
    }


}
