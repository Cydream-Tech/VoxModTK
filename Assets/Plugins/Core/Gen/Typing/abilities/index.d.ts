declare namespace CS {
    namespace VoxelPlayground.Mod {
        interface AbilityCallbacks {
            canBegin?: ((cast: AbilityCast) => boolean) | null;
            onBegin?: ((cast: AbilityCast) => void) | null;
            onCommit?: ((cast: AbilityCast) => void) | null;
            onEnd?: ((cast: AbilityCast) => void) | null;
            onCancel?: ((cast: AbilityCast) => void) | null;
            onPresent?: ((cast: AbilityCast, phase: "begin" | "commit" | "end" | "cancel") => void) | null;
        }
    }
}
