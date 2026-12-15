/** Impact presentation runs on the reporter and observers, including fast hits. */
export class Asteroid {
    constructor(bindTo: VX.Mod.JsComponentProxy) {
        const projectile = VX.Mod.ModAPI.GetProjectile(bindTo);
        projectile.onImpact = (point) => {
            VX.Mod.ModAPI.PlayVFX("NuclearBomb_Explode", point, 3);
            VX.Mod.ModAPI.PlaySoundAt("Explosion_Nuke", point);
        };
    }
}
