const UnityObject = CS.UnityEngine.Object;
const ParticleType = puerts.$typeof(CS.UnityEngine.ParticleSystem);

export class GatlingSummonFx {
    private readonly source: CS.UnityEngine.Transform | null;
    private effects: {
        object: CS.UnityEngine.GameObject;
        gun: CS.UnityEngine.GameObject;
        scale: CS.UnityEngine.Vector3;
        particles: CS.UnityEngine.ParticleSystem[];
        startTime: number;
    }[] = [];

    constructor(bindTo: VX.Mod.JsComponentProxy) {
        const props = bindTo.GetComponent(puerts.$typeof(VX.Mod.JsProperties)) as VX.Mod.JsProperties | null;
        this.source = props?.Get("summonGatlingFx") as CS.UnityEngine.Transform | null;
        if (this.alive(this.source)) this.source.gameObject.SetActive(false);
    }

    public play(gun: CS.UnityEngine.GameObject): void {
        if (!this.alive(this.source) || !this.alive(gun)) return;
        const object = UnityObject.Instantiate(this.source.gameObject) as CS.UnityEngine.GameObject;
        object.SetActive(false);
        // Stay outside the gun hierarchy: its construct-material refresh must not
        // replace the artist's particle materials. Follow full gun pose explicitly.
        object.transform.SetParent(null as never as CS.UnityEngine.Transform);
        this.syncPose(object, gun, this.source.lossyScale);
        const systems = object.GetComponentsInChildren(ParticleType, true);
        const particles: CS.UnityEngine.ParticleSystem[] = [];
        for (let i = 0; i < systems.Length; i++) {
            const particle = systems.get_Item(i) as CS.UnityEngine.ParticleSystem;
            particle.Stop(false, CS.UnityEngine.ParticleSystemStopBehavior.StopEmittingAndClear);
            const main = particle.main;
            main.loop = false;
            particles.push(particle);
        }
        object.SetActive(true);
        for (const particle of particles) particle.Play(false);
        this.effects.push({ object, gun, scale: this.source.lossyScale, particles, startTime: CS.UnityEngine.Time.time });
    }

    public update(): void {
        const now = CS.UnityEngine.Time.time;
        this.effects = this.effects.filter(effect => {
            if (!this.alive(effect.object)) return false;
            if (!this.alive(effect.gun)) {
                UnityObject.Destroy(effect.object);
                return false;
            }
            this.syncPose(effect.object, effect.gun, effect.scale);
            const age = now - effect.startTime;
            if (age < 0.1 || (age < 8 && effect.particles.some(particle => particle.IsAlive(true)))) return true;
            UnityObject.Destroy(effect.object);
            return false;
        });
    }

    public stop(): void {
        for (const effect of this.effects) {
            if (this.alive(effect.object)) {
                effect.object.SetActive(false);
                UnityObject.Destroy(effect.object);
            }
        }
        this.effects = [];
    }

    private syncPose(object: CS.UnityEngine.GameObject, gun: CS.UnityEngine.GameObject, scale: CS.UnityEngine.Vector3): void {
        object.transform.SetPositionAndRotation(gun.transform.position, gun.transform.rotation);
        object.transform.localScale = CS.UnityEngine.Vector3.Scale(scale, gun.transform.lossyScale);
    }

    private alive<T extends CS.UnityEngine.Object>(value: T | null): value is T {
        return value != null && !UnityObject.op_Equality(value, null as never as CS.UnityEngine.Object);
    }
}
