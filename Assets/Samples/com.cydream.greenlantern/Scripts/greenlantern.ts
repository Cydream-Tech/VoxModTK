import { ConstructVisuals } from "./construct-visuals";
import { RadialSelectionItem, RadialSelectionWheel } from "./radial-selection-wheel";

const Vec3 = CS.UnityEngine.Vector3;
const Quat = CS.UnityEngine.Quaternion;
const PxPhysics = CS.Px5.Unity.PxPhysics;
const QueryTriggerInteraction = CS.UnityEngine.QueryTriggerInteraction;
const ModAPI = VX.Mod.ModAPI;
const EntityType = puerts.$typeof(VX.Entity.Entity);
const EntityCharacterType = puerts.$typeof(VX.Entity.EntityCharacter);
const EntityFirableWeaponType = puerts.$typeof(VX.Entity.EntityFirableWeapon);
const JsPropertiesType = puerts.$typeof(VX.Mod.JsProperties);

type LanternSkillId =
    | "constructHammer"
    | "constructFist"
    | "telekineticGrab"
    | "constructGatling"
    | "lanternLaser"
    | "lanternShield";
type SkillButton = "grip" | "trigger";
type HandSide = "left" | "right";

interface HandInputSnapshot {
    abilityHeld: boolean;
    gripHeld: boolean;
    triggerHeld: boolean;
}

interface HandBindings {
    grip: LanternSkillId | null;
    trigger: LanternSkillId | null;
}

interface HandUseState {
    activeButton: SkillButton | null;
    blockGripUntilRelease: boolean;
    blockTriggerUntilRelease: boolean;
}

interface GatlingConstruct {
    gameObject: CS.UnityEngine.GameObject;
    entity: VX.Entity.Entity;
    weapon: VX.Entity.EntityFirableWeapon;
    visualRefreshFramesRemaining: number;
}

interface GatlingFormation {
    center: CS.UnityEngine.Vector3;
    right: CS.UnityEngine.Vector3;
    up: CS.UnityEngine.Vector3;
    aimForward: CS.UnityEngine.Vector3;
    aimPoint: CS.UnityEngine.Vector3;
}

/**
 * Green Lantern avatar controller.
 *
 * Controls:
 * - Hold either Ability button to show the skill wheel in front of the camera.
 * - Move that same VR controller around the wheel to change selection.
 * - Press Grip or Trigger on either controller to bind the highlighted skill to that exact slot.
 * - Outside the wheel, a hand can run only one bound skill at a time. A second held
 *   button starts as soon as the first button is released.
 *
 * Optional prefab contract:
 * - JsProperties entries named `iconHammer`, `iconFist`, `iconTelekineticGrab`,
 *   `iconGatling`, `iconLaser`, and `iconShield` can point at small icon GameObjects/Transforms.
 * - If an icon entry is not assigned, the wheel displays text only.
 */
export class GreenLantern {
    private bindTo: VX.Mod.JsComponentProxy;
    private character: VX.Entity.EntityCharacter | null;
    private input: VX.Mod.ModAPI.Input;
    private wheel: RadialSelectionWheel<LanternSkillId>;
    private items: RadialSelectionItem<LanternSkillId>[];
    private constructVisuals: ConstructVisuals;

    private readonly inputThreshold = 0.5;
    private readonly wheelSelectorSensitivity = 3.75;
    private readonly gatlingItemKey = "Items/Guns/Gatling";
    private readonly gatlingCount = 6;
    private readonly gatlingAmmo = 999999;
    private readonly gatlingForwardOffset = 0.28;
    private readonly gatlingHorizontalRadius = 1.32;
    private readonly gatlingVerticalRadius = 1.08;
    private readonly gatlingHandAimWeight = 0.28;
    private readonly gatlingAimDistance = 80.0;
    private readonly gatlingScale = 1.35;
    private readonly gatlingVisualRefreshFrames = 30;

    private wheelHandIsLeft: boolean | null = null;
    private wheelOpenControllerPosition: CS.UnityEngine.Vector3 | null = null;
    private constructVisualizedInstanceIds = new Set<number>();
    private wasLeftAbilityHeld = false;
    private wasRightAbilityHeld = false;
    private wheelWasLeftGripHeld = false;
    private wheelWasLeftTriggerHeld = false;
    private wheelWasRightGripHeld = false;
    private wheelWasRightTriggerHeld = false;
    private selectedSkill: LanternSkillId = "telekineticGrab";
    private readonly bindings: { left: HandBindings; right: HandBindings } = {
        left: { grip: null, trigger: null },
        right: { grip: null, trigger: null },
    };
    private readonly handUse: { left: HandUseState; right: HandUseState } = {
        left: { activeButton: null, blockGripUntilRelease: false, blockTriggerUntilRelease: false },
        right: { activeButton: null, blockGripUntilRelease: false, blockTriggerUntilRelease: false },
    };
    private gatlingControlHand: HandSide | null = null;
    private gatlingConstructs: GatlingConstruct[] = [];

    constructor(bindTo: VX.Mod.JsComponentProxy) {
        CS.UnityEngine.Debug.Log("GreenLantern constructor");
        this.bindTo = bindTo;
        this.character = bindTo.GetComponent(EntityCharacterType) as VX.Entity.EntityCharacter | null;
        this.input = new VX.Mod.ModAPI.Input();
        this.items = this.createWheelItems();
        this.constructVisuals = new ConstructVisuals();
        this.wheel = new RadialSelectionWheel("GreenLanternConstructWheel", {
            radius: 0.58,
            innerRadius: 0.16,
            distanceFromCamera: 1.85,
            segmentGapDegrees: 3.0,
            selectorDeadZone: 0.018,
            iconRadius: 0.29,
            normalColor: new CS.UnityEngine.Color(0.025, 0.22, 0.075, 0.94),
            selectedColor: new CS.UnityEngine.Color(0.45, 1.0, 0.55, 0.97),
        });

        this.bindTo.onUpdate = (_dt) => this.onUpdate();
        this.bindTo.onDestroy = () => this.onDestroy();
        CS.UnityEngine.Debug.Log("GreenLantern initialized");
    }

    private onUpdate(): void {
        this.character = this.getCharacter();
        this.updateCarriedConstructVisuals(this.character);
        this.updateActiveSkills();

        const leftInput = this.readHandInput(true);
        const rightInput = this.readHandInput(false);

        if (this.wheelHandIsLeft == null) {
            if (leftInput.abilityHeld && !this.wasLeftAbilityHeld) {
                this.openWheel(true, leftInput, rightInput);
            } else if (rightInput.abilityHeld && !this.wasRightAbilityHeld) {
                this.openWheel(false, leftInput, rightInput);
            } else if (leftInput.abilityHeld) {
                this.openWheel(true, leftInput, rightInput);
            } else if (rightInput.abilityHeld) {
                this.openWheel(false, leftInput, rightInput);
            }
        }

        if (this.wheelHandIsLeft != null) {
            const wheelAbilityHeld = this.wheelHandIsLeft ? leftInput.abilityHeld : rightInput.abilityHeld;
            if (wheelAbilityHeld) {
                this.updateWheel();
                this.updateWheelBindings(leftInput, rightInput);
            } else {
                this.closeWheel(leftInput, rightInput);
            }
        } else {
            this.updateHandSkillUse("left", leftInput);
            this.updateHandSkillUse("right", rightInput);
        }

        this.wasLeftAbilityHeld = leftInput.abilityHeld;
        this.wasRightAbilityHeld = rightInput.abilityHeld;
    }

    private createWheelItems(): RadialSelectionItem<LanternSkillId>[] {
        const props = this.bindTo.GetComponent(JsPropertiesType) as VX.Mod.JsProperties | null;
        return [
            { id: "constructHammer", label: "Construct Hammer", displayLabel: "Construct Hammer", locked: true, icon: this.getIcon(props, "iconHammer") },
            { id: "constructFist", label: "Construct Fist", displayLabel: "Construct Fist", locked: true, icon: this.getIcon(props, "iconFist") },
            { id: "telekineticGrab", label: "Telekinetic Grab", displayLabel: "Telekinetic\nGrab", icon: this.getIcon(props, "iconTelekineticGrab") },
            { id: "constructGatling", label: "Construct Gatling", displayLabel: "Construct\nGatling", icon: this.getIcon(props, "iconGatling") },
            { id: "lanternLaser", label: "Green Lantern Laser", displayLabel: "Green Lantern\nLaser", icon: this.getIcon(props, "iconLaser") },
            { id: "lanternShield", label: "Green Lantern Shield", displayLabel: "Green Lantern\nShield", icon: this.getIcon(props, "iconShield") },
        ];
    }

    private getIcon(
        props: VX.Mod.JsProperties | null,
        propertyName: string
    ): CS.UnityEngine.GameObject | CS.UnityEngine.Transform | null {
        if (props == null) {
            return null;
        }

        return props.Get(propertyName) as CS.UnityEngine.GameObject | CS.UnityEngine.Transform | null;
    }

    private readHandInput(isLeftHand: boolean): HandInputSnapshot {
        return {
            abilityHeld: (isLeftHand ? this.input.GetAbilityLInput() : this.input.GetAbilityRInput()) > this.inputThreshold,
            gripHeld: (isLeftHand ? this.input.GetGripLInput() : this.input.GetGripRInput()) > this.inputThreshold,
            triggerHeld: (isLeftHand ? this.input.GetFireLInput() : this.input.GetFireRInput()) > this.inputThreshold,
        };
    }

    private openWheel(
        isLeftHand: boolean,
        leftInput: HandInputSnapshot,
        rightInput: HandInputSnapshot
    ): void {
        this.stopAllSkills();
        this.wheelHandIsLeft = isLeftHand;
        const controller = ModAPI.GetXRControllerTransform(isLeftHand);
        this.wheelOpenControllerPosition = controller ? controller.position : null;
        this.wheelWasLeftGripHeld = leftInput.gripHeld;
        this.wheelWasLeftTriggerHeld = leftInput.triggerHeld;
        this.wheelWasRightGripHeld = rightInput.gripHeld;
        this.wheelWasRightTriggerHeld = rightInput.triggerHeld;
        this.refreshWheelBindingLabels();
        this.wheel.show(this.items, this.selectedSkill);
        this.updateWheel();
        ModAPI.VibrateXRController(isLeftHand, 0.12, 0.04, 0.0);
    }

    private updateWheel(): void {
        const cam = ModAPI.GetMainCamera();
        if (!cam || this.wheelHandIsLeft == null) {
            return;
        }

        const controller = ModAPI.GetXRControllerTransform(this.wheelHandIsLeft);
        const selectorPosition = controller
            ? this.getRelativeSelectorPosition(cam, controller.position)
            : this.getFallbackSelectorPosition(cam);
        this.wheel.update(cam, selectorPosition);
    }

    private updateWheelBindings(leftInput: HandInputSnapshot, rightInput: HandInputSnapshot): void {
        if (leftInput.gripHeld && !this.wheelWasLeftGripHeld) {
            this.bindWheelSelection("left", "grip");
        }
        if (leftInput.triggerHeld && !this.wheelWasLeftTriggerHeld) {
            this.bindWheelSelection("left", "trigger");
        }
        if (rightInput.gripHeld && !this.wheelWasRightGripHeld) {
            this.bindWheelSelection("right", "grip");
        }
        if (rightInput.triggerHeld && !this.wheelWasRightTriggerHeld) {
            this.bindWheelSelection("right", "trigger");
        }

        this.wheelWasLeftGripHeld = leftInput.gripHeld;
        this.wheelWasLeftTriggerHeld = leftInput.triggerHeld;
        this.wheelWasRightGripHeld = rightInput.gripHeld;
        this.wheelWasRightTriggerHeld = rightInput.triggerHeld;
    }

    private bindWheelSelection(hand: HandSide, button: SkillButton): void {
        const selected = this.wheel.getSelectedItem();
        if (selected == null) {
            return;
        }

        this.selectedSkill = selected.id;
        const isLeftHand = hand === "left";
        if (selected.locked) {
            ModAPI.VibrateXRController(isLeftHand, 0.18, 0.12, 0.0);
            ModAPI.Log("GreenLantern skill is locked: " + selected.label);
            return;
        }

        this.removeSkillFromOtherSlots(selected.id, hand, button);
        this.bindings[hand][button] = selected.id;
        this.refreshWheelBindingLabels();
        ModAPI.VibrateXRController(isLeftHand, 0.45, 0.08, 0.0);
        ModAPI.Log(
            "GreenLantern bound " + selected.label + " to " + hand + " " + button
        );
    }

    private removeSkillFromOtherSlots(skill: LanternSkillId, targetHand: HandSide, targetButton: SkillButton): void {
        const hands: HandSide[] = ["left", "right"];
        const buttons: SkillButton[] = ["grip", "trigger"];
        for (const hand of hands) {
            for (const button of buttons) {
                if ((hand !== targetHand || button !== targetButton) && this.bindings[hand][button] === skill) {
                    this.bindings[hand][button] = null;
                }
            }
        }
    }

    private refreshWheelBindingLabels(): void {
        for (const item of this.items) {
            item.bindingLabel = item.locked ? undefined : this.findSkillBindingLabel(item.id) ?? undefined;
        }
        this.wheel.refreshItemLabels();
    }

    private findSkillBindingLabel(skill: LanternSkillId): string | null {
        const hands: HandSide[] = ["left", "right"];
        const buttons: SkillButton[] = ["grip", "trigger"];
        for (const hand of hands) {
            for (const button of buttons) {
                if (this.bindings[hand][button] === skill) {
                    return (hand === "left" ? "L " : "R ") + button.toUpperCase();
                }
            }
        }
        return null;
    }

    private updateHandSkillUse(hand: HandSide, input: HandInputSnapshot): void {
        const use = this.handUse[hand];
        const bindings = this.bindings[hand];

        if (!input.gripHeld) {
            use.blockGripUntilRelease = false;
        }
        if (!input.triggerHeld) {
            use.blockTriggerUntilRelease = false;
        }

        const gripHeld = input.gripHeld && !use.blockGripUntilRelease;
        const triggerHeld = input.triggerHeld && !use.blockTriggerUntilRelease;

        if (use.activeButton != null) {
            const activeStillHeld = use.activeButton === "grip" ? gripHeld : triggerHeld;
            if (!activeStillHeld) {
                const activeSkill = bindings[use.activeButton];
                if (activeSkill != null) {
                    this.setSkillActive(activeSkill, hand, use.activeButton, false);
                }
                use.activeButton = null;
            }
        }

        if (use.activeButton == null) {
            const nextButton = gripHeld && bindings.grip != null
                ? "grip"
                : triggerHeld && bindings.trigger != null
                  ? "trigger"
                  : null;
            if (nextButton != null) {
                use.activeButton = nextButton;
                this.setSkillActive(bindings[nextButton] as LanternSkillId, hand, nextButton, true);
            }
        }
    }

    private setSkillActive(skill: LanternSkillId, hand: HandSide, button: SkillButton, active: boolean): void {
        if (skill === "constructGatling") {
            if (active) {
                this.startConstructGatling(hand);
            } else {
                this.stopConstructGatling();
            }
        }

        ModAPI.Log(
            "GreenLantern skill " + (active ? "started: " : "stopped: ") + skill +
            " (" + hand + " " + button + ")"
        );
    }

    private updateActiveSkills(): void {
        if (this.gatlingControlHand != null && this.gatlingConstructs.length > 0) {
            this.updateConstructGatlingFormation();
        }
    }

    private startConstructGatling(hand: HandSide): void {
        this.stopConstructGatling();
        const character = this.character;
        if (character == null) {
            ModAPI.Log("GreenLantern: cannot summon Gatlings without a controlled character.");
            return;
        }

        this.gatlingControlHand = hand;
        const formation = this.getGatlingFormation(character, hand);
        for (let i = 0; i < this.gatlingCount; i++) {
            const pose = this.getGatlingPose(formation, i);
            const construct = this.spawnGatlingConstruct(pose.position, pose.rotation);
            if (construct == null) {
                continue;
            }

            this.gatlingConstructs.push(construct);
            ModAPI.SetWeaponTriggerPressed(construct.weapon, true);
        }

        if (this.gatlingConstructs.length === 0) {
            this.gatlingControlHand = null;
            ModAPI.Log("GreenLantern: failed to summon any Gatlings.");
        }
    }

    private updateConstructGatlingFormation(): void {
        const character = this.character;
        const hand = this.gatlingControlHand;
        if (character == null || hand == null) {
            return;
        }

        const formation = this.getGatlingFormation(character, hand);
        for (let i = 0; i < this.gatlingConstructs.length; i++) {
            const pose = this.getGatlingPose(formation, i);
            this.syncGatlingConstruct(this.gatlingConstructs[i], pose.position, pose.rotation);
        }
    }

    private getGatlingFormation(character: VX.Entity.EntityCharacter, hand: HandSide): GatlingFormation {
        const camera = ModAPI.GetMainCamera();
        const head = ModAPI.GetCharacterBody(character, "Head") as CS.Px5.Unity.PxRigidBody | null;
        const handBodyName = hand === "left" ? "LeftHand" : "RightHand";
        const handBody = ModAPI.GetCharacterBody(character, handBodyName) as CS.Px5.Unity.PxRigidBody | null;
        const headTransform = head != null ? head.transform : camera != null ? camera.transform : this.bindTo.transform;
        const headPosition = head != null ? head.worldCenterOfMass : headTransform.position;
        const headForward = this.safeDirection(headTransform.forward, this.bindTo.transform.forward);
        const headUp = this.safeDirection(headTransform.up, Vec3.up);
        const headRight = this.safeDirection(headTransform.right, this.bindTo.transform.right);
        const handDirection = handBody != null
            ? this.safeDirection(handBody.transform.up, headForward)
            : headForward;
        const aimForward = this.safeDirection(
            Vec3.Lerp(headForward, handDirection, this.gatlingHandAimWeight),
            headForward
        );
        const aimPoint = this.findGatlingAimPoint(character, headPosition, aimForward);
        const center = Vec3.op_Addition(
            Vec3.op_Addition(
                headPosition,
                Vec3.op_Multiply(headForward, this.gatlingForwardOffset)
            ),
            Vec3.op_Multiply(headUp, 0.05)
        );

        return { center, right: headRight, up: headUp, aimForward, aimPoint };
    }

    private getGatlingPose(
        formation: GatlingFormation,
        index: number
    ): { position: CS.UnityEngine.Vector3; rotation: CS.UnityEngine.Quaternion } {
        const angle = index * Math.PI * 2 / this.gatlingCount;
        const horizontalOffset = Vec3.op_Multiply(
            formation.right,
            Math.cos(angle) * this.gatlingHorizontalRadius
        );
        const verticalOffset = Vec3.op_Multiply(
            formation.up,
            Math.sin(angle) * this.gatlingVerticalRadius
        );
        const position = Vec3.op_Addition(
            formation.center,
            Vec3.op_Addition(horizontalOffset, verticalOffset)
        );
        const gunForward = this.safeDirection(
            Vec3.op_Subtraction(formation.aimPoint, position),
            formation.aimForward
        );
        return {
            position,
            rotation: Quat.LookRotation(gunForward, formation.up),
        };
    }

    private findGatlingAimPoint(
        character: VX.Entity.EntityCharacter,
        origin: CS.UnityEngine.Vector3,
        direction: CS.UnityEngine.Vector3
    ): CS.UnityEngine.Vector3 {
        const fallback = Vec3.op_Addition(
            origin,
            Vec3.op_Multiply(direction, this.gatlingAimDistance)
        );
        const hits = PxPhysics.RaycastAll(
            origin,
            direction,
            this.gatlingAimDistance,
            -1,
            QueryTriggerInteraction.Ignore
        );
        if (hits == null || hits.Length <= 0) {
            return fallback;
        }

        const ownRigidbodies = ModAPI.GetEntityRigidbodies(character);
        let closestPoint: CS.UnityEngine.Vector3 | null = null;
        let closestDistance = Number.POSITIVE_INFINITY;
        for (let i = 0; i < hits.Length; i++) {
            const hit = hits.get_Item(i) as CS.Px5.UnityExtensions.RaycastHit | null;
            if (hit == null || hit.distance <= 0.05 || hit.distance >= closestDistance) {
                continue;
            }
            if (this.containsRigidbody(ownRigidbodies, hit.rigidbody)) {
                continue;
            }

            closestDistance = hit.distance;
            closestPoint = hit.point;
        }

        return closestPoint ?? fallback;
    }

    private spawnGatlingConstruct(
        position: CS.UnityEngine.Vector3,
        rotation: CS.UnityEngine.Quaternion
    ): GatlingConstruct | null {
        const gameObject = ModAPI.SpawnItem(this.gatlingItemKey, position, rotation);
        if (gameObject == null) {
            return null;
        }

        const entity = gameObject.GetComponent(EntityType) as VX.Entity.Entity | null;
        const weapon = gameObject.GetComponent(EntityFirableWeaponType) as VX.Entity.EntityFirableWeapon | null;
        if (entity == null || weapon == null) {
            ModAPI.Log("GreenLantern: Gatling prefab is missing Entity or EntityFirableWeapon.");
            CS.UnityEngine.Object.Destroy(gameObject);
            return null;
        }

        ModAPI.SetEntityPinned(entity, true);
        ModAPI.SetEntityGravityEnabled(entity, false);
        ModAPI.SetEntityActivated(entity, true);
        ModAPI.SetEntityVisible(entity, true);
        this.disableGatlingPhysics(entity);
        this.setGatlingAmmo(weapon);
        gameObject.transform.localScale = Vec3.op_Multiply(
            gameObject.transform.localScale,
            this.gatlingScale
        );
        const construct = {
            gameObject,
            entity,
            weapon,
            visualRefreshFramesRemaining: this.gatlingVisualRefreshFrames,
        };
        this.syncGatlingConstruct(construct, position, rotation);
        return construct;
    }

    private syncGatlingConstruct(
        construct: GatlingConstruct,
        position: CS.UnityEngine.Vector3,
        rotation: CS.UnityEngine.Quaternion
    ): void {
        construct.gameObject.transform.SetPositionAndRotation(position, rotation);
        const rigidbody = ModAPI.GetEntityMainRigidbody(construct.entity);
        if (rigidbody != null && rigidbody.valid) {
            rigidbody.position = position;
            rigidbody.rotation = rotation;
            rigidbody.velocity = Vec3.zero;
            rigidbody.angularVelocity = Vec3.zero;
            rigidbody.useGravity = false;
            rigidbody.detectCollisions = false;
        }

        if (construct.visualRefreshFramesRemaining > 0) {
            this.applyConstructVisual(construct.gameObject);
            construct.visualRefreshFramesRemaining--;
        }
    }

    private disableGatlingPhysics(entity: VX.Entity.Entity): void {
        const rigidbodies = ModAPI.GetEntityRigidbodies(entity);
        for (let i = 0; i < rigidbodies.Length; i++) {
            const rigidbody = rigidbodies.get_Item(i) as CS.Px5.Unity.PxRigidBody | null;
            if (rigidbody == null) {
                continue;
            }

            rigidbody.velocity = Vec3.zero;
            rigidbody.angularVelocity = Vec3.zero;
            rigidbody.useGravity = false;
            rigidbody.detectCollisions = false;
        }
    }

    private setGatlingAmmo(weapon: VX.Entity.EntityFirableWeapon): void {
        const weaponView = weapon as any;
        weaponView.magAmmo = this.gatlingAmmo;
        weaponView.ammoLeft = this.gatlingAmmo;
    }

    private stopConstructGatling(): void {
        for (const construct of this.gatlingConstructs) {
            ModAPI.SetWeaponTriggerPressed(construct.weapon, false);
            ModAPI.SetEntityActivated(construct.entity, false);
            CS.UnityEngine.Object.Destroy(construct.gameObject);
        }

        this.gatlingConstructs = [];
        this.gatlingControlHand = null;
    }

    private safeDirection(
        direction: CS.UnityEngine.Vector3,
        fallback: CS.UnityEngine.Vector3
    ): CS.UnityEngine.Vector3 {
        return direction.sqrMagnitude > 0.000001 ? direction.normalized : fallback.normalized;
    }

    private containsRigidbody(
        rigidbodies: CS.System.Array$1<CS.Px5.Unity.PxRigidBody>,
        target: CS.Px5.Unity.PxRigidBody | null
    ): boolean {
        if (target == null || !target.valid) {
            return false;
        }

        for (let i = 0; i < rigidbodies.Length; i++) {
            const rigidbody = rigidbodies.get_Item(i) as CS.Px5.Unity.PxRigidBody | null;
            if (rigidbody != null && rigidbody.valid && rigidbody === target) {
                return true;
            }
        }

        return false;
    }

    private stopAllSkills(): void {
        const hands: HandSide[] = ["left", "right"];
        for (const hand of hands) {
            const use = this.handUse[hand];
            if (use.activeButton == null) {
                continue;
            }

            const skill = this.bindings[hand][use.activeButton];
            if (skill != null) {
                this.setSkillActive(skill, hand, use.activeButton, false);
            }
            use.activeButton = null;
        }
    }

    public getBoundSkill(isLeftHand: boolean, button: SkillButton): LanternSkillId | null {
        return this.bindings[isLeftHand ? "left" : "right"][button];
    }

    public getActiveSkill(isLeftHand: boolean): LanternSkillId | null {
        const hand: HandSide = isLeftHand ? "left" : "right";
        const activeButton = this.handUse[hand].activeButton;
        return activeButton == null ? null : this.bindings[hand][activeButton];
    }

    public spawnConstructItem(
        itemKey: string,
        position: CS.UnityEngine.Vector3,
        rotation: CS.UnityEngine.Quaternion = Quat.identity
    ): CS.UnityEngine.GameObject | null {
        const item = ModAPI.SpawnItem(itemKey, position, rotation);
        this.applyConstructVisual(item);
        return item;
    }

    public applyConstructVisual(target: CS.UnityEngine.GameObject | CS.UnityEngine.Transform | null): void {
        this.constructVisuals.apply(target);
    }

    private updateCarriedConstructVisuals(character: VX.Entity.EntityCharacter | null): void {
        if (character == null) {
            return;
        }

        this.applyCarriedConstructVisual(character, true);
        this.applyCarriedConstructVisual(character, false);
    }

    private applyCarriedConstructVisual(character: VX.Entity.EntityCharacter, isLeftHand: boolean): void {
        const carried = ModAPI.GetCharacterCarriedRigidbody(character, isLeftHand) as CS.Px5.Unity.PxRigidBody | null;
        if (carried == null || !carried.valid || ModAPI.CharacterContainsRigidbody(character, carried)) {
            return;
        }

        const entity = carried.GetComponentInParent(EntityType, true) as VX.Entity.Entity | null;
        const target = entity != null ? entity.gameObject : carried.gameObject;
        const instanceId = target.GetInstanceID();
        if (this.constructVisualizedInstanceIds.has(instanceId)) {
            return;
        }

        this.constructVisualizedInstanceIds.add(instanceId);
        this.applyConstructVisual(target);
    }

    private closeWheel(
        leftInput: HandInputSnapshot = this.readHandInput(true),
        rightInput: HandInputSnapshot = this.readHandInput(false)
    ): void {
        if (this.wheelHandIsLeft == null) {
            return;
        }

        this.wheel.hide();
        this.wheelHandIsLeft = null;
        this.wheelOpenControllerPosition = null;
        this.handUse.left.blockGripUntilRelease = leftInput.gripHeld;
        this.handUse.left.blockTriggerUntilRelease = leftInput.triggerHeld;
        this.handUse.right.blockGripUntilRelease = rightInput.gripHeld;
        this.handUse.right.blockTriggerUntilRelease = rightInput.triggerHeld;
        this.wheelWasLeftGripHeld = false;
        this.wheelWasLeftTriggerHeld = false;
        this.wheelWasRightGripHeld = false;
        this.wheelWasRightTriggerHeld = false;
    }

    private getFallbackSelectorPosition(cam: CS.UnityEngine.Camera): CS.UnityEngine.Vector3 {
        return this.wheel.getCenter(cam);
    }

    private getRelativeSelectorPosition(
        cam: CS.UnityEngine.Camera,
        currentControllerPosition: CS.UnityEngine.Vector3
    ): CS.UnityEngine.Vector3 {
        const center = this.wheel.getCenter(cam);
        if (this.wheelOpenControllerPosition == null) {
            this.wheelOpenControllerPosition = currentControllerPosition;
            return center;
        }

        const delta = Vec3.op_Subtraction(currentControllerPosition, this.wheelOpenControllerPosition);
        const x = Vec3.Dot(delta, cam.transform.right) * this.wheelSelectorSensitivity;
        const y = Vec3.Dot(delta, cam.transform.up) * this.wheelSelectorSensitivity;
        return Vec3.op_Addition(
            center,
            Vec3.op_Addition(
                Vec3.op_Multiply(cam.transform.right, x),
                Vec3.op_Multiply(cam.transform.up, y)
            )
        );
    }

    private getCharacter(): VX.Entity.EntityCharacter | null {
        if (this.character != null) {
            return this.character;
        }

        this.character = this.bindTo.GetComponent(EntityCharacterType) as VX.Entity.EntityCharacter | null;
        return this.character;
    }

    private onDestroy(): void {
        this.stopAllSkills();
        this.closeWheel();
        this.wheel.destroy();
        this.constructVisuals.destroy();
        this.input.Dispose();
    }
}
