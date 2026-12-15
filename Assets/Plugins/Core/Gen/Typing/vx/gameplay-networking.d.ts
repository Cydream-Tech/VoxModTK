/** Bundled by JsModManager. Exported to Gen/Typing/vx by the ModTK declaration pipeline. */
declare namespace VX.GameplayNetworking {
    type Value = boolean | number | string | readonly number[] | readonly string[];
    interface Field<T extends Value> {
        readonly type: "bool" | "int" | "number" | "string" | "int[]" | "number[]" | "string[]";
        readonly default: T;
        readonly maxLength?: number;
    }
    interface ArrayOptions<T> {
        readonly default?: readonly T[];
        /** 0–128 items per field; at most 256 array elements and 4096 binary bytes per payload. */
        readonly maxLength?: number;
    }
    const field: {
        bool(value?: boolean): Field<boolean>;
        int(value?: number): Field<number>;
        number(value?: number): Field<number>;
        string(value?: string): Field<string>;
        intArray(options?: ArrayOptions<number>): Field<readonly number[]>;
        numberArray(options?: ArrayOptions<number>): Field<readonly number[]>;
        stringArray(options?: ArrayOptions<string>): Field<readonly string[]>;
    };

    type Fields = Readonly<Record<string, Field<Value>>>;
    type Messages = Readonly<Record<string, Fields>>;
    type Payload<F extends Fields> = { readonly [K in keyof F]: F[K]["default"] };
    const definitionType: unique symbol;
    interface Definition<S extends Fields, R extends Messages = {}, E extends Messages = {}, I extends Messages = {}> {
        readonly initialState: Payload<S>;
        /** Opaque definition: construct through defineGameplayModule. */
        readonly [definitionType]: { readonly state: S; readonly requests: R; readonly events: E; readonly inputs: I };
    }

    function defineGameplayModule<S extends Fields, R extends Messages = {}, E extends Messages = {}, I extends Messages = {}>(definition: {
        readonly state: S;
        readonly requests?: R;
        readonly events?: E;
        readonly inputs?: I;
    }): Definition<S, R, E, I>;

    interface BindOptions {
        /** Minimum interval in seconds between normal publications; default 0.1. Zero disables coalescing. */
        readonly minPublishInterval?: number;
    }
    type Arguments<F extends Fields> = keyof F extends never ? [payload?: Payload<F>] : [payload: Payload<F>];
    type MessageArguments<M extends Messages> = {
        [K in keyof M & string]: [name: K, payload: Payload<M[K]>]
    }[keyof M & string];
    type RequestArguments<M extends Messages> = {
        [K in keyof M & string]: [playerId: number, name: K, payload: Payload<M[K]>]
    }[keyof M & string];
    interface Module<S extends Fields, R extends Messages = {}, E extends Messages = {}, I extends Messages = {}> {
        readonly state: Payload<S>;
        readonly isHost: boolean;
        readonly isClosed: boolean;
        readonly hasState: boolean;
        readonly lastError: string | null;
        readonly hostTime: number;
        onStateChanged: ((state: Payload<S>) => void) | null;
        onEventReceived: ((...args: MessageArguments<E>) => void) | null;
        onRequestReceived: ((...args: RequestArguments<R>) => string | null) | null;
        onInputReceived: ((...args: RequestArguments<I>) => void) | null;
        onRequestCompleted: ((requestId: number, rejection: string | null) => void) | null;
        onFailed: ((reason: string) => void) | null;
        /** Capture pure gameplay data when publication is due. Assign once, then call markStateDirty. */
        stateProvider: (() => Payload<S>) | null;
        setState(state: Payload<S>): boolean;
        markStateDirty(): boolean;
        presentCurrentState(): void;
        request<K extends keyof R & string>(name: K, ...args: Arguments<R[K]>): number;
        /** Unreliable latest-value client-to-host input. Sending does not imply delivery or gameplay acceptance. */
        sendUnreliableInput<K extends keyof I & string>(name: K, ...args: Arguments<I[K]>): boolean;
        /** Host only: relay a validated input to observers; invokes their input callbacks with the authenticated sender ID. */
        relayUnreliableInput<K extends keyof I & string>(playerId: number, name: K, ...args: Arguments<I[K]>): boolean;
        emit<K extends keyof E & string>(name: K, ...args: Arguments<E[K]>): boolean;
        flushState(): void;
        dispose(): void;
    }

    function bindGameplayModule<S extends Fields, R extends Messages = {}, E extends Messages = {}, I extends Messages = {}>(
        owner: CS.VoxelPlayground.Mod.JsComponentProxy,
        moduleName: string,
        instanceId: string,
        version: number,
        definition: Definition<S, R, E, I>,
        options?: BindOptions,
    ): Module<S, R, E, I>;
}
