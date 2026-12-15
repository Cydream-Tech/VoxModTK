export const enum DoomMode {
    Flight = 1,
    LeftOrb = 2,
    RightOrb = 4,
    Charge = 8,
    LeftBeam = 16,
    RightBeam = 32,
    Shield = 64,
    Flatscreen = 128,
}

/** Reliable modes plus a bounded, presentation-only beam endpoint stream. */
export class DoctorDoomNetwork {
    private readonly net;
    private lastMask = -1;
    private run = 0;
    private nextAimTime = 0;
    private controller: number;
    private readonly beamSilenceTimeout = 1;

    constructor(private readonly proxy: VX.Mod.JsComponentProxy) {
        const { field, defineGameplayModule, bindGameplayModule } = VX.GameplayNetworking;
        const aim = { run: field.int(),
            end: field.numberArray({ default: [0, 0, 0], maxLength: 3 }) };
        const mode = { mask: field.int(), phaseTime: field.number(), ...aim };
        this.net = bindGameplayModule(proxy, "doom", proxy.context.moduleAddress, 4,
            defineGameplayModule({ state: mode, requests: { mode }, inputs: { aim } }));
        this.controller = this.owner;
        this.net.onRequestReceived = (sender, _name, value) => {
            const character = proxy.context.character;
            if (!character || this.owner !== sender
                || (value.mask !== 0 && VX.Mod.ModAPI.IsCharacterDead(character)))
                return "Only the living avatar's owner can publish Doom actions.";
            const beam = value.mask & (DoomMode.LeftBeam | DoomMode.RightBeam);
            if (!Number.isInteger(value.mask) || value.mask < 0 || value.mask > 255
                || !Number.isFinite(value.phaseTime) || value.phaseTime < 0
                || !Number.isInteger(value.run) || value.run < 0 || value.run > 2147483647
                || !this.validEnd(value.end)
                || beam === (DoomMode.LeftBeam | DoomMode.RightBeam)
                || (beam !== 0 && (value.mask & (DoomMode.Charge | DoomMode.Shield)) !== 0))
                return "Invalid Doom mode.";
            // Host authenticates the reporter, not the client's gesture or charge decision.
            // Beam lifetime belongs to the owner; network time only bounds stream silence.
            this.net.setState({ ...value,
                phaseTime: beam ? this.hostTime + this.beamSilenceTimeout : value.phaseTime });
            this.net.flushState();
            return null;
        };
        this.net.onInputReceived = (sender, _name, value) => {
            const character = proxy.context.character;
            const state = this.net.state;
            if (!this.ready || !this.net.isHost || !character || this.owner !== sender
                || VX.Mod.ModAPI.IsCharacterDead(character)
                || !(state.mask & (DoomMode.LeftBeam | DoomMode.RightBeam))
                || value.run !== state.run || !this.validEnd(value.end)) return;
            // The mode generation rejects delayed samples, even if beam end times coincide.
            this.net.setState({ ...state, end: value.end,
                phaseTime: this.hostTime + this.beamSilenceTimeout });
        };
    }

    get ready(): boolean { return this.net.hasState && !this.net.isClosed; }
    get hostTime(): number { return this.net.hostTime; }
    get state(): {
        readonly mask: number; readonly phaseTime: number; readonly run: number; readonly end: readonly number[];
    } {
        return this.net.state;
    }

    private validEnd(end: readonly number[]): boolean {
        return Array.isArray(end) && end.length === 3
            && end.every(value => Number.isFinite(value) && Math.abs(value) <= 100000);
    }

    private get owner(): number {
        const character = this.proxy.context.character;
        return character ? VX.Mod.ModAPI.GetEntityNetworkInfo(character).OwnerPlayerId : -1;
    }

    update(): void {
        if (!this.ready || !this.net.isHost) return;
        const character = this.proxy.context.character;
        const owner = this.owner;
        if (owner !== this.controller || !character || VX.Mod.ModAPI.IsCharacterDead(character)) {
            if (this.net.state.mask !== 0) {
                this.net.setState({ ...this.net.state, mask: 0, phaseTime: 0, end: [0, 0, 0] });
                this.net.flushState();
            }
        }
        this.controller = owner;
    }

    publish(mask: number, phaseTime = 0, end: readonly number[] = [0, 0, 0]): void {
        const context = this.proxy.context;
        if (!this.ready || !this.validEnd(end)
            || !(context.canReadInput || (mask === 0 && context.isLocalPlayer))) return;
        const beam = (mask & (DoomMode.LeftBeam | DoomMode.RightBeam)) !== 0;
        if (mask !== this.lastMask) {
            const run = Math.max(this.run, this.net.state.run) + 1;
            if (this.net.request("mode", { mask, phaseTime, run, end: beam ? end : [0, 0, 0] }) !== 0) {
                this.lastMask = mask;
                this.run = run;
                this.nextAimTime = this.hostTime + 0.1;
            }
        } else if (beam && this.hostTime >= this.nextAimTime) {
            this.net.sendUnreliableInput("aim", { run: this.run, end });
            this.nextAimTime = this.hostTime + 0.1;
        }
    }

    reset(): void { this.lastMask = -1; }
    dispose(): void { this.net.dispose(); }
}
