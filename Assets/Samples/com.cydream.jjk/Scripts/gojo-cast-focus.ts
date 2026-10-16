const ModAPI = VX.Mod.ModAPI;
const WeaponType = puerts.$typeof(VX.Entity.EntityFirableWeapon);

/** Keep the voxel-backed casting grip invisible without disabling its physics. */
export class GojoCastFocus {
    private weapon: VX.Entity.EntityFirableWeapon | null;
    private hideTimer = 0;

    constructor(bindTo: VX.Mod.JsComponentProxy) {
        this.weapon = bindTo.GetComponent(WeaponType) as VX.Entity.EntityFirableWeapon | null;
        bindTo.onStart = () => this.hide();
        bindTo.onEnable = () => this.hide();
        bindTo.onUpdate = dt => {
            this.hideTimer -= dt;
            if (this.hideTimer <= 0) {
                this.hide();
                this.hideTimer = 0.25;
            }
        };
        this.hide();
    }

    private hide(): void {
        if (this.weapon) {
            // SetEntityVisible also marks voxel meshes hidden before they are generated.
            ModAPI.SetEntityVisible(this.weapon, false);
        }
    }
}
