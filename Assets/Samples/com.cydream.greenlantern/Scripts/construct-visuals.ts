const Color = CS.UnityEngine.Color;
const Material = CS.UnityEngine.Material;
const Shader = CS.UnityEngine.Shader;
const RendererType = puerts.$typeof(CS.UnityEngine.Renderer);
const MaterialType = puerts.$typeof(CS.UnityEngine.Material);

export interface ConstructVisualOptions {
    color?: CS.UnityEngine.Color;
    alpha?: number;
}

export class ConstructVisuals {
    private readonly constructMaterial: CS.UnityEngine.Material;

    constructor(options: ConstructVisualOptions = {}) {
        const color = options.color ?? new Color(0.18, 1.0, 0.32, options.alpha ?? 0.86);
        this.constructMaterial = this.createConstructMaterial(color);
    }

    public apply(target: CS.UnityEngine.GameObject | CS.UnityEngine.Transform | null): void {
        const go = this.getGameObject(target);
        if (go == null) {
            return;
        }

        const renderers = go.GetComponentsInChildren(RendererType, true);
        for (let i = 0; i < renderers.Length; i++) {
            const renderer = renderers.get_Item(i) as CS.UnityEngine.Renderer | null;
            if (renderer == null) {
                continue;
            }

            this.applyToRenderer(renderer);
        }
    }

    public destroy(): void {
        // Grabbed objects can outlive the avatar script and keep referencing this material.
    }

    private applyToRenderer(renderer: CS.UnityEngine.Renderer): void {
        const currentMaterials = renderer.sharedMaterials;
        const count = currentMaterials && currentMaterials.Length > 0 ? currentMaterials.Length : 1;
        const constructMaterials = CS.System.Array.CreateInstance(
            MaterialType,
            count
        ) as CS.System.Array$1<CS.UnityEngine.Material>;

        for (let i = 0; i < count; i++) {
            constructMaterials.set_Item(i, this.constructMaterial);
        }

        renderer.sharedMaterials = constructMaterials;
        renderer.enabled = true;
    }

    private getGameObject(
        target: CS.UnityEngine.GameObject | CS.UnityEngine.Transform | null
    ): CS.UnityEngine.GameObject | null {
        if (target == null) {
            return null;
        }

        const targetView = target as any;
        if (targetView.gameObject != null) {
            return targetView.gameObject as CS.UnityEngine.GameObject;
        }

        return target as CS.UnityEngine.GameObject;
    }

    private createConstructMaterial(color: CS.UnityEngine.Color): CS.UnityEngine.Material {
        const shader =
            Shader.Find("Universal Render Pipeline/Lit") ??
            Shader.Find("Standard") ??
            Shader.Find("Sprites/Default") ??
            Shader.Find("Unlit/Color");
        const material = new Material(shader);
        material.name = "GreenLantern_ConstructTransparent";
        material.color = color;
        material.renderQueue = 3000;
        material.SetOverrideTag("RenderType", "Transparent");

        if (material.HasProperty("_Color")) {
            material.SetColor("_Color", color);
        }

        if (material.HasProperty("_BaseColor")) {
            material.SetColor("_BaseColor", color);
        }

        if (material.HasProperty("_Mode")) {
            material.SetFloat("_Mode", 3);
        }

        if (material.HasProperty("_Surface")) {
            material.SetFloat("_Surface", 1);
        }

        if (material.HasProperty("_SrcBlend")) {
            material.SetInt("_SrcBlend", 5);
        }

        if (material.HasProperty("_DstBlend")) {
            material.SetInt("_DstBlend", 10);
        }

        if (material.HasProperty("_ZWrite")) {
            material.SetInt("_ZWrite", 0);
        }

        material.EnableKeyword("_ALPHABLEND_ON");
        material.EnableKeyword("_SURFACE_TYPE_TRANSPARENT");
        return material;
    }
}
