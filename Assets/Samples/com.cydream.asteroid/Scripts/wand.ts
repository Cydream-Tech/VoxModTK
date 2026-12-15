const ModAPI = VX.Mod.ModAPI;

/** The holder reports one launch; the projectile service creates observers. */
export class Wand {
    constructor(private readonly bindTo: VX.Mod.JsComponentProxy) {
        const weapon = bindTo.GetComponent(puerts.$typeof(VX.Entity.EntityHoldWeapon)) as VX.Entity.EntityHoldWeapon;
        const fire = () => this.fireOnce();
        ModAPI.AddWeaponFiredListener(weapon, fire);
        bindTo.onDestroy = () => ModAPI.RemoveWeaponFiredListener(weapon, fire);
    }

    private fireOnce(): void {
        if (!this.bindTo.context.canReadInput) return;

        const aim = CS.UnityEngine.Camera.main.transform;
        const v3 = CS.UnityEngine.Vector3;
        const options = new VX.Mod.ModProjectileOptions();
        options.Position = v3.op_Addition(
            v3.op_Addition(this.bindTo.transform.position, v3.op_Multiply(aim.forward, 50)),
            v3.op_Multiply(v3.up, 100)
        );
        options.Velocity = v3.op_Addition(
            v3.op_Addition(v3.op_Multiply(aim.forward, 10), v3.op_Multiply(aim.right, 10)),
            v3.op_Multiply(v3.down, 100)
        );
        ModAPI.SpawnProjectile(this.bindTo, "projectile:com.cydream.asteroid/asteroid", options);
    }
}
