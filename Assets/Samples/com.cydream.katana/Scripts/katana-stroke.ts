const { field, defineGameplayModule, bindGameplayModule } = VX.GameplayNetworking;
const strokeDefinition = defineGameplayModule({
    state: {
        controller: field.int(), run: field.int(), active: field.bool(),
        points: field.numberArray({ maxLength: 96 })
    },
    requests: {
        begin: { run: field.int() },
        finish: { run: field.int(), cut: field.bool() },
        cancel: { run: field.int() }
    },
    events: { sound: { cut: field.bool() } },
    inputs: { stroke: { run: field.int(), points: field.numberArray({ maxLength: 96 }) } }
});

/** Synchronizes presentation only. Voxel cuts remain a single holder operation. */
export class KatanaStroke {
    private readonly net;
    private run = 0;
    private sendElapsed = 0;

    constructor(
        private readonly owner: VX.Mod.JsComponentProxy,
        private readonly draw: (active: boolean, points: readonly number[]) => void,
        sound: (cut: boolean) => void
    ) {
        const net = this.net = bindGameplayModule(owner, "stroke", owner.context.moduleAddress, 1, strokeDefinition);
        net.onRequestReceived = (sender, name, payload) => {
            if (sender !== this.holder()) return "Only the holder can control a stroke";
            const state = net.state;
            if (name === "begin") {
                if ((state.active && state.controller === sender) || payload.run <= 0
                    || (sender === state.controller && payload.run <= state.run))
                    return "Stale stroke";
                net.setState({ controller: sender, run: payload.run, active: true, points: [] });
                net.emit("sound", { cut: false });
            } else {
                if (!state.active || state.controller !== sender || state.run !== payload.run) return "Stale stroke";
                net.setState({ ...state, active: false, points: [] });
                if (name === "finish" && "cut" in payload && payload.cut)
                    net.emit("sound", { cut: true });
            }
            net.flushState();
            return null;
        };
        net.onInputReceived = (sender, _name, payload) => {
            const state = net.state;
            if (sender !== this.holder() || sender !== state.controller || !state.active || payload.run !== state.run
                || payload.points.length % 3 !== 0) return;
            net.setState({ ...state, points: payload.points });
        };
        net.onStateChanged = state => {
            if (!owner.context.canReadInput) draw(state.active, state.points);
        };
        net.onEventReceived = (_name, payload) => sound(payload.cut);
        net.presentCurrentState();
    }

    begin(): void {
        this.run = Math.max(this.run, this.net.state.controller === this.holder() ? this.net.state.run : 0) + 1;
        this.sendElapsed = 0;
        this.net.request("begin", { run: this.run });
    }

    finish(cut: boolean): void {
        this.net.request("finish", { run: this.run, cut });
    }

    cancel(): void {
        this.net.request("cancel", { run: this.run });
        this.draw(false, []);
    }

    update(dt: number, points: readonly CS.UnityEngine.Vector3[], capturing: boolean): void {
        const state = this.net.state;
        if (this.net.isHost && state.active && this.holder() !== state.controller) {
            this.net.setState({ ...state, active: false, points: [] });
            this.net.flushState();
        }
        if (!capturing) return;
        this.sendElapsed += dt;
        if (this.sendElapsed < 0.1) return;
        this.sendElapsed = 0;
        const packed: number[] = [];
        for (const p of points) packed.push(p.x, p.y, p.z);
        this.net.sendInput("stroke", { run: this.run, points: packed });
    }

    disable(): void {
        this.cancel();
        if (this.net.isHost) {
            this.net.setState({ ...this.net.state, active: false, points: [] });
            this.net.flushState();
        }
    }

    private holder(): number {
        const character = this.owner.context.character;
        return character ? VX.Mod.ModAPI.GetEntityNetworkInfo(character).OwnerPlayerId : 0;
    }
}
