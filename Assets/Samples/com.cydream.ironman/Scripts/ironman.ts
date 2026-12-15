import { IronmanNetwork } from "./ironman-network";

const API = VX.Mod.ModAPI;
const V = CS.UnityEngine.Vector3;
const Q = CS.UnityEngine.Quaternion;
const UnityObject = CS.UnityEngine.Object;
const ForceMode = CS.UnityEngine.ForceMode;
const PropertiesType = puerts.$typeof(VX.Mod.JsProperties);
const LineType = puerts.$typeof(CS.UnityEngine.LineRenderer);
const AbilitySetType = puerts.$typeof(VX.Mod.AbilitySetProxy);

interface Hand {
    left: boolean;
    rocketHeld: boolean;
    triggerHeld: boolean;
    charge: number;
    glow: CS.UnityEngine.GameObject | null;
    emitter: CS.UnityEngine.Transform | null;
}

/** No hidden weapons: local input launches native projectiles, observers only draw charge/jets. */
export class Ironman {
    private readonly input = new VX.Mod.ModAPI.Input();
    private readonly hands: Hand[] = [true, false].map(left => ({
        left, rocketHeld: false, triggerHeld: false, charge: 0, glow: null, emitter: null,
    }));
    private network: IronmanNetwork | null = null;
    private enabled = true;
    private hadControl = false;
    private desktopMode: boolean | null = null;
    private abilities: VX.Mod.AbilitySetBinding | null = null;
    private flightCast: VX.Mod.AbilityCast | null = null;
    private repulsorCast: VX.Mod.AbilityCast | null = null;
    private nextRocketTime = 0;
    private chargeSound: CS.Sonity.SoundEvent | null = null;
    private jetSound: CS.Sonity.SoundEvent | null = null;
    private readonly footFX: (CS.UnityEngine.Transform | null)[] = [null, null];
    private glowMaterial: CS.UnityEngine.Material | null = null;
    private readonly chargeSeconds = 0.3;
    private readonly rocketSpeed = 40;
    private readonly repulsorSpeed = 120;

    constructor(private readonly proxy: VX.Mod.JsComponentProxy) {
        const props = proxy.GetComponent(PropertiesType) as VX.Mod.JsProperties | null;
        if (props) {
            this.jetSound = props.Get("moveJetSound") as CS.Sonity.SoundEvent;
            this.footFX[0] = props.Get("thrusterFX_L") as CS.UnityEngine.Transform;
            this.footFX[1] = props.Get("thrusterFX_R") as CS.UnityEngine.Transform;
        }
        proxy.onStart = () => this.ensureNetwork();
        proxy.onUpdate = dt => this.update(dt);
        proxy.onFixedUpdate = dt => this.fixedUpdate(dt);
        proxy.onEnable = () => { this.enabled = true; };
        proxy.onDisable = () => this.disable();
        proxy.onDestroy = () => this.destroy();
        this.bindAbilities();
    }

    private bindAbilities(): void {
        if (!this.proxy.GetComponent(AbilitySetType)) return;
        this.abilities = API.BindAbilities(this.proxy);
        const canBegin = (cast: VX.Mod.AbilityCast) => this.canControl() && this.isDesktop()
            && cast.Caster != null
            && cast.Caster.GetInstanceID() === this.proxy.context.character?.GetInstanceID();
        const stopFlight = (cast: VX.Mod.AbilityCast) => {
            if (this.flightCast?.Id !== cast.Id) return;
            this.flightCast = null;
            this.presentDesktopMode();
        };
        this.abilities.Bind("flight", {
            canBegin,
            onBegin: cast => {
                if (!canBegin(cast)) { cast.Cancel("InputUnavailable"); return; }
                this.prepareDesktopInput();
                this.flightCast = cast;
                this.presentDesktopMode();
            },
            onEnd: stopFlight,
            onCancel: stopFlight,
        });
        const stopRepulsor = (cast: VX.Mod.AbilityCast) => {
            if (this.repulsorCast?.Id !== cast.Id) return;
            this.repulsorCast = null;
            const hand = this.hands[cast.Hand === VX.Mod.AbilityHand.Left ? 0 : 1];
            hand.triggerHeld = false;
            hand.charge = 0;
            this.presentDesktopMode();
        };
        this.abilities.Bind("repulsor", {
            canBegin: cast => canBegin(cast) && !this.repulsorCast,
            onBegin: cast => {
                if (!canBegin(cast) || this.repulsorCast) { cast.Cancel("InputUnavailable"); return; }
                this.prepareDesktopInput();
                this.repulsorCast = cast;
                this.hands[cast.Hand === VX.Mod.AbilityHand.Left ? 0 : 1].triggerHeld = true;
                this.presentDesktopMode();
            },
            onCommit: cast => {
                if (this.repulsorCast?.Id !== cast.Id || !canBegin(cast)) return;
                const left = cast.Hand === VX.Mod.AbilityHand.Left;
                if (Math.max(cast.HeldSeconds, this.hands[left ? 0 : 1].charge) >= this.chargeSeconds)
                    this.fire(cast.Caster, left, false);
            },
            onEnd: stopRepulsor,
            onCancel: stopRepulsor,
        });
        this.abilities.Bind("rocket", {
            canBegin: cast => canBegin(cast) && CS.UnityEngine.Time.time >= this.nextRocketTime,
            onCommit: cast => {
                if (!canBegin(cast) || CS.UnityEngine.Time.time < this.nextRocketTime) return;
                this.prepareDesktopInput();
                this.nextRocketTime = CS.UnityEngine.Time.time + 0.25;
                this.fire(cast.Caster, cast.Hand === VX.Mod.AbilityHand.Left, true);
            },
        });
    }

    private isDesktop(): boolean {
        const character = this.proxy.context.character;
        const state = character ? API.GetCharacterCurrentState(character) as unknown as
            { GetType(): { Name: string } } | null : null;
        return state?.GetType().Name === "FlatscreenViewControllingState";
    }

    private prepareDesktopInput(): void {
        if (!this.hadControl || this.desktopMode !== true) this.cancelInput();
        this.desktopMode = this.hadControl = true;
    }

    private desktopMask(): number {
        let mask = this.flightCast?.IsActive ? 1 : 0;
        for (const hand of this.hands) if (hand.triggerHeld) mask |= hand.left ? 2 : 4;
        return mask;
    }

    private presentDesktopMode(): void {
        const mask = this.canControl() && this.isDesktop() ? this.desktopMask() : 0;
        this.network?.publish(mask);
        this.present(mask);
    }

    private ensureNetwork(): void {
        if (!this.network && this.proxy.context.isReady) this.network = new IronmanNetwork(this.proxy);
    }

    private canControl(): boolean {
        const context = this.proxy.context;
        return this.enabled && context.isReady && CS.UnityEngine.Time.timeScale > 0
            && this.network?.ready === true && context.canReadInput
            && context.character != null && !API.IsCharacterDead(context.character);
    }

    private update(dt: number): void {
        this.ensureNetwork();
        this.network?.update();
        const character = this.proxy.context.character;
        if (!this.enabled || !character || !this.network?.ready || API.IsCharacterDead(character)) {
            this.cancelInput();
            this.network?.publish(0);
            this.present(0);
            return;
        }
        let mask = 0;
        if (this.canControl()) {
            const desktop = this.isDesktop();
            if (!this.hadControl || desktop !== this.desktopMode) this.cancelInput();
            this.desktopMode = desktop;
            this.hadControl = true;
            if (desktop) {
                if (this.repulsorCast?.IsActive) {
                    const hand = this.hands[this.repulsorCast.Hand === VX.Mod.AbilityHand.Left ? 0 : 1];
                    hand.charge = Math.min(this.chargeSeconds, hand.charge + Math.max(0, dt));
                }
                mask = this.desktopMask();
            } else {
                if (!API.IsCharacterGrounded(character) && this.move().sqrMagnitude > 0.0001) mask |= 1;
                for (const hand of this.hands) {
                    const rocket = (hand.left ? this.input.GetAbilityLInput() : this.input.GetAbilityRInput()) > 0.5;
                    if (rocket && !hand.rocketHeld) this.fire(character, hand.left, true);
                    hand.rocketHeld = rocket;
                    const pressed = (hand.left ? this.input.GetFireLInput() : this.input.GetFireRInput()) > 0.5;
                    if (pressed) {
                        hand.charge = Math.min(this.chargeSeconds, hand.charge + Math.max(0, dt));
                        mask |= hand.left ? 2 : 4;
                    } else {
                        if (hand.triggerHeld && hand.charge >= this.chargeSeconds) this.fire(character, hand.left, false);
                        hand.charge = 0;
                    }
                    hand.triggerHeld = pressed;
                }
            }
            this.network.publish(mask);
        } else {
            this.cancelInput();
            if (this.proxy.context.isLocalPlayer) this.network.publish(0);
            else mask = this.network.mask;
        }
        this.present(mask);
    }

    private fire(character: VX.Entity.EntityCharacter, left: boolean, rocket: boolean): void {
        if (!this.canControl()) return;
        const desktop = this.isDesktop();
        const pose = this.pose(character, left, rocket);
        if (desktop) {
            const view = this.view(character);
            let point = V.op_Addition(view.position, V.op_Multiply(view.forward, 250));
            let distance = 250;
            const hits = CS.Px5.Unity.PxPhysics.RaycastAll(view.position, view.forward, distance,
                VX.Engine.LayerMasksHelper.bulletHitLayerMask.value, CS.UnityEngine.QueryTriggerInteraction.Ignore);
            for (let i = 0; i < hits.Length; i++) {
                const hit = hits.get_Item(i) as CS.Px5.UnityExtensions.RaycastHit;
                const body = hit.rigidbody ?? hit.collider?.attachedRigidbody;
                if (!hit.collider || !Number.isFinite(hit.distance) || hit.distance <= 0 || hit.distance >= distance
                    || !Number.isFinite(hit.point.x) || !Number.isFinite(hit.point.y) || !Number.isFinite(hit.point.z)
                    || hit.collider.transform.IsChildOf(character.transform)
                    || (body && (API.CharacterContainsRigidbody(character, body)
                        || API.IsCharacterCarryingRigidbody(character, body)))) continue;
                distance = hit.distance;
                point = hit.point;
            }
            const direction = V.op_Subtraction(point, pose.position);
            pose.forward = direction.sqrMagnitude > 0.0001 ? direction.normalized : view.forward;
            pose.rotation = Q.LookRotation(pose.forward, view.up);
        }
        const options = new VX.Mod.ModProjectileOptions();
        options.Position = pose.position;
        options.Rotation = pose.rotation;
        options.Velocity = V.op_Multiply(pose.forward, rocket ? this.rocketSpeed : this.repulsorSpeed);
        API.SpawnProjectile(this.proxy, rocket ? "rocket" : "energy_bolt", options);
        API.PlaySoundAt(rocket ? "Weapon_RocketLauncherShot" : "Weapon_PlasmaGun_Beam", pose.position);
        const muzzle = API.PlayVFX(rocket ? "Gunshot_Smoke_Big" : "Lasergun_Smoke", pose.position);
        if (muzzle) muzzle.transform.rotation = pose.rotation;
        if (!desktop) API.VibrateXRController(left, rocket ? 0.65 : 0.4, 0.08);
    }

    private pose(character: VX.Entity.EntityCharacter, left: boolean, rocket: boolean):
        { position: CS.UnityEngine.Vector3; forward: CS.UnityEngine.Vector3; rotation: CS.UnityEngine.Quaternion } {
        const view = this.view(character);
        if (this.proxy.context.canReadInput && this.isDesktop()) {
            const position = V.op_Addition(view.position, V.op_Addition(
                V.op_Multiply(view.forward, 0.6), V.op_Addition(
                    V.op_Multiply(view.right, (left ? -1 : 1) * (rocket ? 0.4 : 0.22)),
                    V.op_Multiply(view.up, rocket ? -0.1 : -0.25))));
            return { position, forward: view.forward, rotation: Q.LookRotation(view.forward, view.up) };
        }
        const body = API.GetCharacterBody(character, rocket ? (left ? "LeftArmUp" : "RightArmUp") : (left ? "LeftHand" : "RightHand"));
        // Repulsors leave the palm (+Z), not the fist/finger axis (+Y).
        const forward = !rocket && body ? body.transform.forward : view.forward;
        const up = !rocket && body ? body.transform.up : view.up;
        let position = body ? body.worldCenterOfMass
            : V.op_Addition(API.GetCharacterBody(character, "Torso")?.worldCenterOfMass ?? this.proxy.transform.position,
                V.op_Multiply(view.right, left ? -0.45 : 0.45));
        position = V.op_Addition(position, V.op_Multiply(forward, rocket ? 0.4 : 0.1));
        if (rocket) {
            position = V.op_Addition(position, V.op_Multiply(view.up, 0.28));
            position = V.op_Addition(position, V.op_Multiply(view.right, left ? -0.14 : 0.14));
        }
        return { position, forward, rotation: Q.LookRotation(forward, up) };
    }

    private view(character: VX.Entity.EntityCharacter): CS.UnityEngine.Transform {
        if (this.proxy.context.canReadInput) {
            const camera = API.GetMainCamera();
            if (camera) return camera.transform;
        }
        return API.GetCharacterBody(character, "Head")?.transform ?? this.proxy.transform;
    }

    private move(): CS.UnityEngine.Vector3 {
        const value = this.input.GetMoveInput();
        let move = new V(value.x, 0, value.y);
        const camera = API.GetMainCamera();
        if (camera) move = Q.op_Multiply(camera.transform.rotation, move);
        move.y += this.input.GetJumpInput() * 1.5;
        return move;
    }

    private fixedUpdate(dt: number): void {
        const character = this.proxy.context.character;
        if (!this.canControl() || !character) return;
        const desktop = this.isDesktop();
        if (desktop ? !this.flightCast?.IsActive : API.IsCharacterGrounded(character)) return;
        const info = API.GetEntityNetworkInfo(character);
        if (!info?.IsPhysicsReady || info.SimulationOwner !== info.OwnerPlayerId) return;
        const move = desktop ? this.view(character).forward : this.move();
        if (move.sqrMagnitude <= 0.0001) return;
        const thrust = V.op_Multiply(move.normalized, 45 * dt * (1 + this.input.GetSprintInput() * 2));
        const hip = API.GetCharacterBody(character, "Hip");
        if (hip && hip.valid && !hip.isKinematic) hip.AddForce(thrust, ForceMode.VelocityChange);
        API.AddCharacterMotion(character, thrust, ForceMode.VelocityChange);
    }

    private present(mask: number): void {
        const character = this.proxy.context.character;
        const thrust = (mask & 1) !== 0 && this.enabled;
        this.sound(this.jetSound, this.proxy.transform, thrust);
        for (let i = 0; i < 2; i++) {
            const fx = this.footFX[i];
            if (!this.isAlive(fx)) {
                this.footFX[i] = null;
                continue;
            }
            const foot = character ? API.GetCharacterBody(character, i === 0 ? "LeftFoot" : "RightFoot") : null;
            const footReady = this.isAlive(foot) && foot.valid;
            fx.gameObject.SetActive(thrust && footReady);
            if (footReady) fx.SetPositionAndRotation(V.op_Addition(foot.worldCenterOfMass, new V(0, -0.24, 0)),
                Q.LookRotation(V.down, V.forward));
        }
        for (const hand of this.hands) {
            if (!this.isAlive(hand.glow)) {
                hand.glow = null;
                hand.emitter = null;
            }
            const charging = this.enabled && (mask & (hand.left ? 2 : 4)) !== 0 && character != null;
            if (charging) {
                this.ensureGlow(hand);
                const pose = this.pose(character!, hand.left, false);
                hand.emitter?.SetPositionAndRotation(pose.position, pose.rotation);
                if (hand.emitter)
                    hand.emitter.localScale = V.op_Multiply(V.one,
                        this.hadControl ? 0.4 + 0.6 * hand.charge / this.chargeSeconds : 1);
                if (!this.chargeSound) this.chargeSound = API.GetSoundEvent("Weapon_Energy_Charge");
            }
            if (hand.glow) hand.glow.SetActive(charging);
            if (hand.emitter) this.sound(this.chargeSound, hand.emitter, charging);
        }
    }

    private ensureGlow(hand: Hand): void {
        if (this.isAlive(hand.glow)) {
            hand.emitter = hand.glow.transform;
            return;
        }
        const go = new CS.UnityEngine.GameObject("Ironman_PalmCharge_" + (hand.left ? "L" : "R"));
        go.transform.SetParent(this.proxy.transform, false);
        hand.glow = go;
        hand.emitter = go.transform;
        if (!this.isAlive(this.glowMaterial)) {
            const shader = CS.UnityEngine.Shader.Find("Universal Render Pipeline/Particles/Unlit");
            if (!shader) { API.Log("Ironman: missing charge glow shader."); return; }
            this.glowMaterial = new CS.UnityEngine.Material(shader);
            this.glowMaterial.SetColor("_BaseColor", new CS.UnityEngine.Color(0.2, 1, 2, 1));
        }
        const line = go.AddComponent(LineType) as CS.UnityEngine.LineRenderer;
        line.sharedMaterial = this.glowMaterial;
        line.useWorldSpace = false;
        line.loop = true;
        line.startWidth = line.endWidth = 0.015;
        line.positionCount = 24;
        for (let i = 0; i < 24; i++) {
            const angle = i / 24 * Math.PI * 2;
            line.SetPosition(i, new V(Math.cos(angle) * 0.065, Math.sin(angle) * 0.065, 0));
        }
    }

    private sound(sound: CS.Sonity.SoundEvent | null, emitter: CS.UnityEngine.Transform, active: boolean): void {
        if (!this.isAlive(sound) || !this.isAlive(emitter)) return;
        if (active) {
            if (!API.IsSoundPlaying(sound, emitter)) API.PlaySoundOnTransform(sound, emitter);
        } else API.StopSoundOnTransform(sound, emitter);
    }

    private isAlive<T extends CS.UnityEngine.Object>(value: T | null): value is T {
        // Puerts wrappers stay truthy after the native Unity object is destroyed.
        return value != null && !UnityObject.op_Equality(value, null as never as CS.UnityEngine.Object);
    }

    private cancelInput(): void {
        const flight = this.flightCast, repulsor = this.repulsorCast;
        this.flightCast = this.repulsorCast = null;
        flight?.Cancel("InputUnavailable");
        repulsor?.Cancel("InputUnavailable");
        this.hadControl = false;
        for (const hand of this.hands) {
            hand.rocketHeld = hand.triggerHeld = false;
            hand.charge = 0;
        }
    }

    private disable(): void {
        this.network?.publish(0);
        this.enabled = false;
        this.cancelInput();
        this.present(0);
    }

    private destroy(): void {
        this.disable();
        this.network?.dispose();
        this.network = null;
        this.abilities?.Dispose();
        this.abilities = null;
        this.input.Dispose();
        for (const hand of this.hands) {
            if (this.isAlive(hand.glow)) UnityObject.Destroy(hand.glow);
            hand.glow = null;
            hand.emitter = null;
        }
        if (this.isAlive(this.glowMaterial)) UnityObject.Destroy(this.glowMaterial);
        this.glowMaterial = null;
    }
}
