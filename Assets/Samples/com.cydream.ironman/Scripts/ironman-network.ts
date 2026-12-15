/** Only jet/charge transitions; SpawnProjectile already synchronizes shots and their presentation. */
export class IronmanNetwork {
    private readonly net;
    private lastMask = 0;
    private revision = 0;
    private controller: number;

    constructor(private readonly proxy: VX.Mod.JsComponentProxy) {
        const { field, defineGameplayModule, bindGameplayModule } = VX.GameplayNetworking;
        const mode = { mask: field.int(), revision: field.int() };
        this.net = bindGameplayModule(proxy, "ironman", proxy.context.moduleAddress, 2,
            defineGameplayModule({ state: mode, requests: { mode } }), { minPublishInterval: 0 });
        this.controller = this.owner;
        this.net.onRequestReceived = (sender, _name, value) => {
            const character = proxy.context.character;
            if (!character || sender !== this.owner || (value.mask !== 0 && VX.Mod.ModAPI.IsCharacterDead(character)))
                return "Not the living avatar's owner.";
            if (!Number.isInteger(value.mask) || value.mask < 0 || value.mask > 7
                || !Number.isInteger(value.revision) || value.revision <= this.net.state.revision)
                return "Invalid or stale Ironman mode.";
            this.net.setState(value);
            this.net.flushState();
            return null;
        };
    }

    get ready(): boolean { return this.net.hasState && !this.net.isClosed; }
    get mask(): number { return this.net.state.mask; }
    private get owner(): number {
        const character = this.proxy.context.character;
        return character ? VX.Mod.ModAPI.GetEntityNetworkInfo(character)?.OwnerPlayerId ?? -1 : -1;
    }

    update(): void {
        if (!this.ready || !this.net.isHost) return;
        const owner = this.owner;
        const character = this.proxy.context.character;
        if (this.mask && (owner !== this.controller || !character || VX.Mod.ModAPI.IsCharacterDead(character))) {
            this.net.setState({ mask: 0, revision: this.net.state.revision + 1 });
            this.net.flushState();
        }
        this.controller = owner;
    }

    publish(mask: number): void {
        if (!this.ready || this.lastMask === mask
            || !(this.proxy.context.canReadInput || (mask === 0 && this.proxy.context.isLocalPlayer))) return;
        const revision = Math.max(this.revision, this.net.state.revision) + 1;
        if (this.net.request("mode", { mask, revision })) {
            this.lastMask = mask;
            this.revision = revision;
        }
    }

    dispose(): void { this.net.dispose(); }
}
