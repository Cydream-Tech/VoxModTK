import { Gojo } from './gojo';

const ModAPI = VX.Mod.ModAPI;
const Vec3 = CS.UnityEngine.Vector3;
const UnityObject = CS.UnityEngine.Object;
const WeaponType = puerts.$typeof(VX.Entity.EntityFirableWeapon);
const JsPropertiesType = puerts.$typeof(VX.Mod.JsProperties);

enum CastPhase {
    Ready,
    RaiseHand,
    Charge,
    Cooldown,
}

/** Native soldier navigation/aiming, with the avatar's RedDot projectile. */
export class GojoNpc extends Gojo {
    private phase = CastPhase.Cooldown;
    private phaseTime = 0;
    private raiseHandTime = 0.45;
    private chargeTime = 1.2;
    private attackCooldown = 2.4;
    private minimumAttackDistance = 6;
    private attackRange = 22;
    private castTarget: VX.Entity.EntityCharacter | null = null;
    private listenerCharacter: VX.Entity.EntityCharacter | null = null;
    private readonly actionChanged = (_action: VX.AI.AIAction): void => this.interruptCast();

    constructor(bindTo: VX.Mod.JsComponentProxy) {
        super(bindTo, true);
        const props = bindTo.GetComponent(JsPropertiesType) as VX.Mod.JsProperties | null;
        if (props) {
            this.raiseHandTime = this.readNumber(props, "raiseHandTime", this.raiseHandTime);
            this.chargeTime = this.readNumber(props, "chargeTime", this.chargeTime);
            this.attackCooldown = this.readNumber(props, "attackCooldown", this.attackCooldown);
            this.minimumAttackDistance = this.readNumber(props, "minimumAttackDistance", this.minimumAttackDistance);
            this.attackRange = this.readNumber(props, "attackRange", this.attackRange);
            this.npcRedDamage = this.readNumber(props, "redDamage", this.npcRedDamage);
        }
        this.phaseTime = 1;
        bindTo.onDisable = () => this.interruptCast();
    }

    protected onStart(): void {
        super.onStart();
        this.registerActionListener();
    }

    protected onUpdate(deltaTime: number): void {
        this.registerActionListener();
        this.updateCast(Math.max(0, deltaTime));
        super.onUpdate(deltaTime);
    }

    private registerActionListener(): void {
        if (this.listenerCharacter) {
            return;
        }

        const character = this.getCharacter();
        if (character) {
            this.listenerCharacter = character;
            ModAPI.AddCharacterAIActionChangedListener(character, this.actionChanged);
        }
    }

    private updateCast(deltaTime: number): void {
        // Scripted AI runs on the host only; other peers observe via the replicated cast.
        if (!this.bindTo.context.isHost) {
            return;
        }

        if (this.phase === CastPhase.Cooldown) {
            this.phaseTime = Math.max(0, this.phaseTime - deltaTime);
            if (this.phaseTime > 0) {
                return;
            }
            this.phase = CastPhase.Ready;
        }

        const character = this.getCharacter();
        if (!character) {
            this.interruptCast();
            return;
        }

        const selfPosition = this.bodyPosition(character, "Hip");
        const player = this.findNearestPlayerTarget(character, selfPosition);
        if (!player) {
            this.interruptCast();
            return;
        }

        // Native AttackAction owns the upper-body pose; do not overwrite Animator
        // or ragdoll transforms from JS while it is steering the right hand.
        const stateName = this.typeName(ModAPI.GetCharacterCurrentState(character));
        const carriedBody = ModAPI.GetCharacterCarriedRigidbody(character, false);
        const focus = carriedBody
            ? carriedBody.GetComponent(WeaponType) as VX.Entity.EntityFirableWeapon | null
            : null;
        // The joint-backed body and activation are current state, unlike an AI
        // change notification that may have fired before this proxy started.
        if (!this.isAlive(focus) || !ModAPI.IsEntityActivated(focus)
            || (stateName !== "IdleState" && stateName !== "CrouchState")) {
            this.interruptCast();
            return;
        }

        const targetPosition = this.bodyPosition(player, "Torso");
        const offset = Vec3.op_Subtraction(targetPosition, selfPosition);
        const planarDistance = Math.sqrt(offset.x * offset.x + offset.z * offset.z);
        if (planarDistance < this.minimumAttackDistance || planarDistance > this.attackRange
            || !this.hasClearShot(character, player, targetPosition)) {
            this.interruptCast();
            return;
        }

        ModAPI.TurnCharacterTowardsPosition(character, targetPosition, 6);
        if (this.castTarget && this.castTarget !== player) {
            this.interruptCast();
            return;
        }

        if (this.phase === CastPhase.Ready) {
            this.castTarget = player;
            this.phase = CastPhase.RaiseHand;
            this.phaseTime = this.raiseHandTime;
            return;
        }

        this.phaseTime = Math.max(0, this.phaseTime - deltaTime);
        if (this.phaseTime > 0) {
            return;
        }

        if (this.phase === CastPhase.RaiseHand) {
            if (!this.beginNpcRedCharge()) {
                this.interruptCast();
                return;
            }
            this.phase = CastPhase.Charge;
            this.phaseTime = this.chargeTime;
        } else if (this.phase === CastPhase.Charge) {
            // Aim at release, then fly straight. No instant hit or homing.
            if (!this.fireNpcRedProjectile(targetPosition)) {
                this.interruptCast();
                return;
            }
            this.castTarget = null;
            this.phase = CastPhase.Cooldown;
            this.phaseTime = this.attackCooldown;
        }
    }

    private findNearestPlayerTarget(
        self: VX.Entity.EntityCharacter,
        selfPosition: CS.UnityEngine.Vector3
    ): VX.Entity.EntityCharacter | null {
        const all = ModAPI.GetAllCharacters();
        let best: VX.Entity.EntityCharacter | null = null;
        let bestDistanceSqr = Number.MAX_VALUE;
        for (let i = 0; i < all.Length; i++) {
            const candidate = all.get_Item(i) as VX.Entity.EntityCharacter | null;
            if (!candidate || candidate === self
                || !ModAPI.IsPlayerCharacter(candidate) || ModAPI.IsCharacterDead(candidate)) {
                continue;
            }
            const delta = Vec3.op_Subtraction(this.bodyPosition(candidate, "Torso"), selfPosition);
            if (delta.sqrMagnitude < bestDistanceSqr) {
                bestDistanceSqr = delta.sqrMagnitude;
                best = candidate;
            }
        }
        return best;
    }

    private hasClearShot(
        self: VX.Entity.EntityCharacter,
        player: VX.Entity.EntityCharacter,
        targetPosition: CS.UnityEngine.Vector3
    ): boolean {
        const origin = this.bodyPosition(self, "RightHand");
        const delta = Vec3.op_Subtraction(targetPosition, origin);
        if (delta.sqrMagnitude < 0.0001) {
            return false;
        }
        const hits = CS.Px5.Unity.PxPhysics.RaycastAll(
            origin,
            delta.normalized,
            delta.magnitude,
            VX.Engine.LayerMasksHelper.bulletHitLayerMask.value,
            CS.UnityEngine.QueryTriggerInteraction.Ignore
        );
        for (let i = 0; hits && i < hits.Length; i++) {
            const hit = hits.get_Item(i);
            const collider = hit.collider;
            if (!collider || collider.transform.IsChildOf(self.transform)
                || collider.transform.IsChildOf(player.transform)) {
                continue;
            }
            const body = hit.rigidbody;
            if (body && (ModAPI.CharacterContainsRigidbody(self, body)
                || ModAPI.CharacterContainsRigidbody(player, body)
                || ModAPI.IsCharacterCarryingRigidbody(self, body))) {
                continue;
            }
            return false;
        }
        return true;
    }

    private bodyPosition(character: VX.Entity.EntityCharacter, name: string): CS.UnityEngine.Vector3 {
        const body = ModAPI.GetCharacterBody(character, name);
        return body ? body.worldCenterOfMass : character.transform.position;
    }

    private interruptCast(): void {
        if (this.phase === CastPhase.RaiseHand || this.phase === CastPhase.Charge) {
            this.cancelNpcRedCharge();
            this.phase = CastPhase.Cooldown;
            this.phaseTime = Math.max(this.phaseTime, 0.4);
        }
        this.castTarget = null;
    }

    private readNumber(props: VX.Mod.JsProperties, key: string, fallback: number): number {
        const value = props.Get(key);
        return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
    }

    private isAlive<T extends CS.UnityEngine.Object>(value: T | null): value is T {
        return value != null && !UnityObject.op_Equality(value, null as never as CS.UnityEngine.Object);
    }

    private typeName(value: unknown): string {
        const object = value as { GetType?: () => { Name: string } } | null;
        return object && typeof object.GetType === "function" ? object.GetType().Name : "";
    }

    protected onDestroy(): void {
        if (this.isAlive(this.listenerCharacter)) {
            ModAPI.RemoveCharacterAIActionChangedListener(this.listenerCharacter, this.actionChanged);
        }
        this.listenerCharacter = null;
        this.interruptCast();
        super.onDestroy();
    }
}
