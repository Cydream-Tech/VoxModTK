import { ConstructVisuals } from "./construct-visuals";
import { ConstructHammer } from "./construct-hammer";
import { TelekineticGrab } from "./telekinetic-grab";
import { LanternLaser } from "./lantern-laser";
import { GatlingSummonFx } from "./gatling-summon-fx";
import { LanternShield } from "./lantern-shield";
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
const AbilitySetType = puerts.$typeof(VX.Mod.AbilitySetProxy);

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

interface DesktopAttack {
    skill: LanternSkillId;
    cast: VX.Mod.AbilityCast;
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
 * - Flatscreen uses the avatar's AbilitySetProxy shortcuts, independently of VR slots.
 *
 * Optional prefab contract:
 * - JsProperties entries named `iconHammer`, `iconFist`, `iconTelekineticGrab`,
 *   `iconGatling`, `iconLaser`, and `iconShield` can point at small icon GameObjects/Transforms.
 * - If an icon entry is not assigned, the wheel displays text only.
 * - `hammerFx` and `hammerHitFx` reference the authored hammer and impact FX
 *   templates. Their +Z is forward; the hammer handle extends along +Y.
 * - `airGrabFx` references the grab LineRenderer template; `airGrabSelectFx`
 *   references the target selection FX. Both must be retained under a body limb.
 * - `laserFX`, `laserBeginFX`, and `laserHitFX` reference the authored beam,
 *   muzzle, and impact templates. Beam meshes extend 10m along their local -Z.
 * - `laserLoopSound` is an explicit looping SoundEvent, not a named sound key.
 * - `summonGatlingFx` is a one-shot template whose +Z follows each gun.
 * - `magicShield` contains the retained shield visual, solid colliders, and kinematic body.
 */
export class GreenLantern {
    private bindTo: VX.Mod.JsComponentProxy;
    private character: VX.Entity.EntityCharacter | null;
    private input: VX.Mod.ModAPI.Input;
    private wheel: RadialSelectionWheel<LanternSkillId>;
    private items: RadialSelectionItem<LanternSkillId>[];
    private constructVisuals: ConstructVisuals;
    private constructHammer: ConstructHammer;
    private telekineticGrab: TelekineticGrab;
    private lanternLaser: LanternLaser;
    private gatlingSummonFx: GatlingSummonFx;
    private lanternShield: LanternShield;
    private abilities: VX.Mod.AbilitySetBinding | null = null;
    private desktopAttack: DesktopAttack | null = null;
    private desktopShieldCast: VX.Mod.AbilityCast | null = null;
    private flatscreenMode: boolean | null = null;
    private enabled = true;
    private nextDesktopHammerTime = 0;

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
        this.constructHammer = new ConstructHammer(bindTo);
        this.telekineticGrab = new TelekineticGrab(bindTo, this.input);
        this.lanternLaser = new LanternLaser(bindTo);
        this.gatlingSummonFx = new GatlingSummonFx(bindTo);
        this.lanternShield = new LanternShield(bindTo);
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

        this.bindTo.onUpdate = (dt) => this.onUpdate(dt);
        this.bindTo.onFixedUpdate = (dt) => {
            if (!this.prepareControlFrame()) return;
            this.telekineticGrab.fixedUpdate(this.character, dt);
            this.lanternLaser.fixedUpdate();
            this.lanternShield.fixedUpdate();
        };
        this.bindTo.onEnable = () => { this.enabled = true; };
        this.bindTo.onDisable = () => {
            this.enabled = false;
            this.resetControlInput();
        };
        this.bindTo.onDestroy = () => this.onDestroy();
        this.bindAbilities();
        CS.UnityEngine.Debug.Log("GreenLantern initialized");
    }

    private bindAbilities(): void {
        if (!this.bindTo.GetComponent(AbilitySetType)) return;
        this.abilities = ModAPI.BindAbilities(this.bindTo);
        const attacks: { id: string; skill: LanternSkillId }[] = [
            { id: "telekinetic-grab", skill: "telekineticGrab" },
            { id: "lantern-laser", skill: "lanternLaser" },
            { id: "construct-gatling", skill: "constructGatling" },
        ];
        for (const { id, skill } of attacks) {
            const canBegin = (cast: VX.Mod.AbilityCast) => this.canBeginDesktopAttack(cast)
                && (skill !== "telekineticGrab" || !ModAPI.GetCharacterCarriedRigidbody(cast.Caster, false));
            const finish = (cast: VX.Mod.AbilityCast) => {
                if (this.desktopAttack?.cast.Id !== cast.Id) return;
                this.desktopAttack = null;
                this.setSkillActive(skill, "right", "trigger", false);
                ModAPI.Log("GreenLantern ability ended: " + id + " (" + (cast.CancelReason ?? "Released") + ")");
            };
            this.abilities.Bind(id, {
                canBegin,
                onBegin: cast => {
                    if (!this.prepareControlFrame() || !canBegin(cast)) {
                        cast.Cancel("InputUnavailable");
                        return;
                    }
                    this.desktopAttack = { skill, cast };
                    this.setSkillActive(skill, "right", "trigger", true);
                    if ((skill === "lanternLaser" && !this.lanternLaser.isActive)
                        || (skill === "constructGatling" && this.gatlingConstructs.length === 0)) {
                        cast.Cancel("ConstructUnavailable");
                    }
                },
                onEnd: finish,
                onCancel: finish,
            });
        }
        const finishShield = (cast: VX.Mod.AbilityCast) => {
            if (this.desktopShieldCast?.Id !== cast.Id) return;
            this.desktopShieldCast = null;
            this.lanternShield.stop();
            ModAPI.Log("GreenLantern ability ended: lantern-shield (" + (cast.CancelReason ?? "Released") + ")");
        };
        this.abilities.Bind("lantern-shield", {
            canBegin: cast => this.canUseDesktopCast(cast) && !this.desktopShieldCast,
            onBegin: cast => {
                if (!this.prepareControlFrame() || !this.canUseDesktopCast(cast) || this.desktopShieldCast) {
                    cast.Cancel("InputUnavailable");
                    return;
                }
                this.desktopShieldCast = cast;
                this.lanternShield.start(this.character);
                if (!this.lanternShield.isActive) cast.Cancel("ConstructUnavailable");
            },
            onEnd: finishShield,
            onCancel: finishShield,
        });
        this.abilities.Bind("construct-hammer", {
            canBegin: cast => this.canBeginDesktopAttack(cast)
                && CS.UnityEngine.Time.time >= this.nextDesktopHammerTime,
            onCommit: cast => {
                if (!this.prepareControlFrame() || !this.canBeginDesktopAttack(cast)
                    || CS.UnityEngine.Time.time < this.nextDesktopHammerTime) return;
                if (this.constructHammer.start(this.character, false, true)) {
                    this.nextDesktopHammerTime = CS.UnityEngine.Time.time + 0.75;
                }
            },
        });
    }

    private canControl(): boolean {
        const character = this.character;
        return this.enabled && this.bindTo.context.canReadInput && character != null
            && !CS.UnityEngine.Object.op_Equality(character, null as never as CS.UnityEngine.Object)
            && !ModAPI.IsCharacterDead(character) && CS.UnityEngine.Time.timeScale > 0;
    }

    private isFlatscreen(): boolean {
        if (!this.bindTo.context.canReadInput || this.character == null) return false;
        const state = ModAPI.GetCharacterCurrentState(this.character) as unknown as { GetType(): { Name: string } } | null;
        return state?.GetType().Name === "FlatscreenViewControllingState";
    }

    private canUseDesktopCast(cast: VX.Mod.AbilityCast): boolean {
        return this.canControl() && this.isFlatscreen() && cast.Caster != null
            && cast.Caster.GetInstanceID() === this.character!.GetInstanceID()
            && ModAPI.GetMainCamera() != null;
    }

    private canBeginDesktopAttack(cast: VX.Mod.AbilityCast): boolean {
        return this.canUseDesktopCast(cast) && !this.desktopAttack && !this.constructHammer.isDesktopSwinging;
    }

    private prepareControlFrame(): boolean {
        const previous = this.character;
        this.character = this.getCharacter();
        if (previous != null && this.character != null
            && previous.GetInstanceID() !== this.character.GetInstanceID()) this.resetControlInput();
        if (!this.canControl()) {
            this.resetControlInput();
            return false;
        }
        const desktop = this.isFlatscreen();
        if (desktop && ModAPI.GetMainCamera() == null) {
            this.resetControlInput();
            return false;
        }
        if (this.flatscreenMode !== desktop) {
            this.resetControlInput();
            this.flatscreenMode = desktop;
        }
        return true;
    }

    private resetControlInput(): void {
        const attack = this.desktopAttack;
        const shield = this.desktopShieldCast;
        this.desktopAttack = null;
        this.desktopShieldCast = null;
        if (attack?.cast.IsActive) attack.cast.Cancel("InputUnavailable");
        if (shield?.IsActive) shield.Cancel("InputUnavailable");
        this.stopAllSkills();
        this.constructHammer.destroy();
        const released = { abilityHeld: false, gripHeld: false, triggerHeld: false };
        this.closeWheel(released, released);
        this.wasLeftAbilityHeld = this.wasRightAbilityHeld = false;
        for (const hand of [this.handUse.left, this.handUse.right]) {
            hand.blockGripUntilRelease = hand.blockTriggerUntilRelease = true;
        }
    }

    private onUpdate(deltaTime: number): void {
        if (!this.prepareControlFrame()) return;
        this.updateCarriedConstructVisuals(this.character);

        if (this.flatscreenMode) {
            this.updateActiveSkills(deltaTime);
            const attack = this.desktopAttack;
            if (attack?.skill === "telekineticGrab" && !this.telekineticGrab.isHolding(false)) {
                attack.cast.Cancel(this.telekineticGrab.getReleaseReason(false) ?? "TargetUnavailable");
            } else if (attack != null && ((attack.skill === "lanternLaser" && !this.lanternLaser.isActive)
                || (attack.skill === "constructGatling" && this.gatlingConstructs.length === 0))) {
                attack.cast.Cancel("ConstructUnavailable");
            }
            if (this.desktopShieldCast != null && !this.lanternShield.isActive) {
                this.desktopShieldCast.Cancel("ConstructUnavailable");
            }
            return;
        }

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

        this.updateActiveSkills(deltaTime);
        this.wasLeftAbilityHeld = leftInput.abilityHeld;
        this.wasRightAbilityHeld = rightInput.abilityHeld;
    }

    private createWheelItems(): RadialSelectionItem<LanternSkillId>[] {
        const props = this.bindTo.GetComponent(JsPropertiesType) as VX.Mod.JsProperties | null;
        return [
            { id: "constructHammer", label: "Construct Hammer", displayLabel: "Construct Hammer", icon: this.getIcon(props, "iconHammer") },
            { id: "telekineticGrab", label: "Telekinetic Grab", displayLabel: "Telekinetic\nGrab", icon: this.getIcon(props, "iconTelekineticGrab") },
            { id: "constructFist", label: "Construct Fist", displayLabel: "Construct Fist", locked: true, icon: this.getIcon(props, "iconFist") },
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
        if (skill === "constructHammer") {
            if (active) {
                this.constructHammer.start(this.character, hand === "left");
            } else {
                this.constructHammer.stop();
            }
        }
        if (skill === "telekineticGrab") {
            this.telekineticGrab.setActive(hand === "left", active);
        }
        if (skill === "lanternLaser") {
            if (active) {
                this.lanternLaser.start(this.character, hand === "left", this.flatscreenMode === true);
            } else {
                this.lanternLaser.stop();
            }
        }
        if (skill === "lanternShield") {
            if (active) {
                this.lanternShield.start(this.character);
            } else {
                this.lanternShield.stop();
            }
        }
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

    private updateActiveSkills(deltaTime: number): void {
        this.constructHammer.update(this.character, deltaTime);
        this.lanternLaser.update(this.character, deltaTime);
        this.lanternShield.update(this.character);
        this.telekineticGrab.update(this.character, deltaTime,
            this.isGrabEquipped("left"), this.isGrabEquipped("right"), this.flatscreenMode === true);
        if (this.gatlingControlHand != null && this.gatlingConstructs.length > 0) {
            this.updateConstructGatlingFormation();
        }
        this.gatlingSummonFx.update();
    }

    private isGrabEquipped(hand: HandSide): boolean {
        if (this.flatscreenMode) {
            return hand === "right" && (this.desktopAttack == null
                ? !this.constructHammer.isDesktopSwinging
                : this.desktopAttack.skill === "telekineticGrab");
        }
        if (this.wheelHandIsLeft != null) return false;
        const bindings = this.bindings[hand];
        const active = this.getActiveSkill(hand === "left");
        return (bindings.grip === "telekineticGrab" || bindings.trigger === "telekineticGrab")
            && (active == null || active === "telekineticGrab");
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
            this.gatlingSummonFx.play(construct.gameObject);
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
        if (this.flatscreenMode && camera != null) {
            const view = camera.transform;
            const aimForward = this.safeDirection(view.forward, Vec3.forward);
            return {
                center: Vec3.op_Addition(view.position, Vec3.op_Multiply(aimForward, this.gatlingForwardOffset)),
                right: view.right,
                up: view.up,
                aimForward,
                aimPoint: this.findGatlingAimPoint(character, view.position, aimForward),
            };
        }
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
            if (hit == null || !Number.isFinite(hit.distance) || hit.distance < 0
                || hit.distance >= closestDistance || hit.collider == null) {
                continue;
            }
            if (hit.collider.transform.IsChildOf(character.transform)
                || this.containsRigidbody(ownRigidbodies, hit.rigidbody)
                || (hit.rigidbody != null && ModAPI.IsCharacterCarryingRigidbody(character, hit.rigidbody))) {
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
        this.gatlingSummonFx.stop();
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
        this.constructHammer.stop();
        this.telekineticGrab.stop();
        this.lanternLaser.stop();
        this.lanternShield.stop();
        this.stopConstructGatling();
    }

    public getBoundSkill(isLeftHand: boolean, button: SkillButton): LanternSkillId | null {
        return this.bindings[isLeftHand ? "left" : "right"][button];
    }

    public getActiveSkill(isLeftHand: boolean): LanternSkillId | null {
        if (this.flatscreenMode) {
            if (isLeftHand) return this.desktopShieldCast != null ? "lanternShield" : null;
            return this.desktopAttack?.skill ?? (this.constructHammer.isDesktopSwinging ? "constructHammer" : null);
        }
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
        leftInput?: HandInputSnapshot,
        rightInput?: HandInputSnapshot
    ): void {
        if (this.wheelHandIsLeft == null) {
            return;
        }
        leftInput = leftInput ?? this.readHandInput(true);
        rightInput = rightInput ?? this.readHandInput(false);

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
        return this.bindTo.context.character
            ?? this.bindTo.GetComponent(EntityCharacterType) as VX.Entity.EntityCharacter | null;
    }

    private onDestroy(): void {
        this.enabled = false;
        this.resetControlInput();
        this.abilities?.Dispose();
        this.telekineticGrab.destroy();
        this.closeWheel();
        this.wheel.destroy();
        this.constructVisuals.destroy();
        this.input.Dispose();
    }
}
