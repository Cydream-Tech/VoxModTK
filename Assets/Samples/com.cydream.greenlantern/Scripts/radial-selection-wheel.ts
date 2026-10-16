const Vec3 = CS.UnityEngine.Vector3;
const Quat = CS.UnityEngine.Quaternion;
const Mathf = CS.UnityEngine.Mathf;
const Object = CS.UnityEngine.Object;
const GameObject = CS.UnityEngine.GameObject;
const Color = CS.UnityEngine.Color;
const Mesh = CS.UnityEngine.Mesh;
const Material = CS.UnityEngine.Material;
const Shader = CS.UnityEngine.Shader;
const MeshFilterType = puerts.$typeof(CS.UnityEngine.MeshFilter);
const MeshRendererType = puerts.$typeof(CS.UnityEngine.MeshRenderer);
const RendererType = puerts.$typeof(CS.UnityEngine.Renderer);
const Vector3Type = puerts.$typeof(CS.UnityEngine.Vector3);
const NumberType = puerts.$typeof(CS.System.Int32);
const TextMeshType = puerts.$typeof((CS.UnityEngine as any).TextMesh);

export interface RadialSelectionItem<TId extends string = string> {
    id: TId;
    label: string;
    displayLabel?: string;
    locked?: boolean;
    bindingLabel?: string;
    icon?: CS.UnityEngine.GameObject | CS.UnityEngine.Transform | null;
    color?: CS.UnityEngine.Color;
}

export interface RadialSelectionWheelOptions {
    radius?: number;
    innerRadius?: number;
    distanceFromCamera?: number;
    segmentGapDegrees?: number;
    selectorDeadZone?: number;
    iconRadius?: number;
    labelRadius?: number;
    normalColor?: CS.UnityEngine.Color;
    selectedColor?: CS.UnityEngine.Color;
}

interface WheelSegment<TId extends string> {
    item: RadialSelectionItem<TId>;
    go: CS.UnityEngine.GameObject;
    renderer: CS.UnityEngine.MeshRenderer;
    normalMaterial: CS.UnityEngine.Material;
    selectedMaterial: CS.UnityEngine.Material;
    icon: CS.UnityEngine.GameObject | null;
    label: CS.UnityEngine.GameObject;
    labelText: any;
}

export class RadialSelectionWheel<TId extends string = string> {
    private readonly root: CS.UnityEngine.GameObject;
    private readonly radius: number;
    private readonly innerRadius: number;
    private readonly distanceFromCamera: number;
    private readonly segmentGapDegrees: number;
    private readonly selectorDeadZone: number;
    private readonly iconRadius: number;
    private readonly labelRadius: number;
    private readonly normalColor: CS.UnityEngine.Color;
    private readonly selectedColor: CS.UnityEngine.Color;
    private readonly cursor: CS.UnityEngine.GameObject;
    private readonly cursorMaterial: CS.UnityEngine.Material;

    private segments: WheelSegment<TId>[] = [];
    private selectedIndex = 0;
    private visible = false;

    constructor(name: string, options: RadialSelectionWheelOptions = {}) {
        this.radius = options.radius ?? 0.55;
        this.innerRadius = options.innerRadius ?? 0.16;
        this.distanceFromCamera = options.distanceFromCamera ?? 1.0;
        this.segmentGapDegrees = options.segmentGapDegrees ?? 2.0;
        this.selectorDeadZone = options.selectorDeadZone ?? 0.08;
        this.iconRadius = options.iconRadius ?? (this.innerRadius + (this.radius - this.innerRadius) * 0.58);
        this.labelRadius = options.labelRadius ?? (this.innerRadius + (this.radius - this.innerRadius) * 0.7);
        this.normalColor = options.normalColor ?? new Color(0.025, 0.22, 0.075, 0.94);
        this.selectedColor = options.selectedColor ?? new Color(0.45, 1.0, 0.55, 0.97);

        this.root = new GameObject(name);
        this.cursorMaterial = this.createMaterial(new Color(1.0, 1.0, 1.0, 0.98));
        this.cursor = this.createMarker(name + "_Cursor", 0.035, this.cursorMaterial);
        this.cursor.transform.SetParent(this.root.transform, false);
        this.root.SetActive(false);
    }

    public show(items: RadialSelectionItem<TId>[], selectedId: TId | null = null): void {
        this.visible = true;
        this.rebuild(items, selectedId);
        this.root.SetActive(true);
    }

    public hide(): void {
        this.visible = false;
        this.root.SetActive(false);
    }

    public getCenter(camera: CS.UnityEngine.Camera): CS.UnityEngine.Vector3 {
        return Vec3.op_Addition(
            camera.transform.position,
            Vec3.op_Multiply(camera.transform.forward, this.distanceFromCamera)
        );
    }

    public update(camera: CS.UnityEngine.Camera, selectorWorldPosition: CS.UnityEngine.Vector3): void {
        if (!this.visible || this.segments.length === 0) {
            return;
        }

        const center = this.getCenter(camera);
        this.root.transform.SetPositionAndRotation(center, Quat.LookRotation(camera.transform.forward, camera.transform.up));

        const delta = Vec3.op_Subtraction(selectorWorldPosition, center);
        const x = Vec3.Dot(delta, camera.transform.right);
        const y = Vec3.Dot(delta, camera.transform.up);
        const planarMagnitude = Math.sqrt(x * x + y * y);

        if (planarMagnitude > this.selectorDeadZone) {
            this.selectedIndex = this.angleToIndex(Math.atan2(x, y) * Mathf.Rad2Deg, this.segments.length);
        }

        const maxCursorMagnitude = this.radius * 0.92;
        const cursorScale = planarMagnitude > maxCursorMagnitude
            ? maxCursorMagnitude / planarMagnitude
            : 1.0;
        this.cursor.transform.localPosition = new Vec3(x * cursorScale, y * cursorScale, -0.015);
        this.refreshSelectionVisuals();
    }

    public getSelectedItem(): RadialSelectionItem<TId> | null {
        if (this.selectedIndex < 0 || this.selectedIndex >= this.segments.length) {
            return null;
        }

        return this.segments[this.selectedIndex].item;
    }

    public refreshItemLabels(): void {
        for (const segment of this.segments) {
            segment.labelText.text = this.getDisplayText(segment.item);
        }
    }

    public destroy(): void {
        Object.Destroy(this.root);
        Object.Destroy(this.cursorMaterial);
    }

    private rebuild(items: RadialSelectionItem<TId>[], selectedId: TId | null): void {
        this.clearSegments();
        if (items.length <= 0) {
            this.selectedIndex = 0;
            return;
        }

        const segmentDegrees = 360 / items.length;
        const gapHalf = Math.min(this.segmentGapDegrees, segmentDegrees * 0.35) * 0.5;
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const baseColor = item.color ?? this.normalColor;
            const normalMaterial = this.createMaterial(baseColor);
            const selectedMaterial = this.createMaterial(this.selectedColor);
            const go = new GameObject("WheelSegment_" + item.id);
            go.transform.SetParent(this.root.transform, false);

            const filter = go.AddComponent(MeshFilterType) as CS.UnityEngine.MeshFilter;
            const renderer = go.AddComponent(MeshRendererType) as CS.UnityEngine.MeshRenderer;
            filter.mesh = this.createSegmentMesh(
                i * segmentDegrees - segmentDegrees * 0.5 + gapHalf,
                i * segmentDegrees + segmentDegrees * 0.5 - gapHalf
            );
            renderer.sharedMaterial = normalMaterial;
            renderer.sortingOrder = 100;

            const icon = this.createIcon(item, i, items.length);
            if (icon != null) {
                icon.transform.SetParent(this.root.transform, false);
            }
            const label = this.createLabel(item, i, items.length);
            label.go.transform.SetParent(this.root.transform, false);

            this.segments.push({
                item,
                go,
                renderer,
                normalMaterial,
                selectedMaterial,
                icon,
                label: label.go,
                labelText: label.text,
            });
        }

        const selectedIndex = selectedId == null ? -1 : items.findIndex((item) => item.id === selectedId);
        this.selectedIndex = selectedIndex >= 0 ? selectedIndex : 0;
        this.refreshSelectionVisuals();
    }

    private clearSegments(): void {
        for (const segment of this.segments) {
            Object.Destroy(segment.go);
            if (segment.icon != null) {
                Object.Destroy(segment.icon);
            }
            Object.Destroy(segment.label);
            Object.Destroy(segment.normalMaterial);
            Object.Destroy(segment.selectedMaterial);
        }

        this.segments = [];
    }

    private createSegmentMesh(startDegrees: number, endDegrees: number): CS.UnityEngine.Mesh {
        const steps = Math.max(3, Math.ceil(Math.abs(endDegrees - startDegrees) / 7.5));
        const vertexCount = (steps + 1) * 2;
        const triangleIndexCount = steps * 6;
        const vertices = CS.System.Array.CreateInstance(Vector3Type, vertexCount) as CS.System.Array$1<CS.UnityEngine.Vector3>;
        const triangles = CS.System.Array.CreateInstance(NumberType, triangleIndexCount) as CS.System.Array$1<number>;

        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const angle = Mathf.Lerp(startDegrees, endDegrees, t) * Mathf.Deg2Rad;
            const sin = Math.sin(angle);
            const cos = Math.cos(angle);
            vertices.set_Item(i * 2, new Vec3(sin * this.innerRadius, cos * this.innerRadius, 0));
            vertices.set_Item(i * 2 + 1, new Vec3(sin * this.radius, cos * this.radius, 0));
        }

        for (let i = 0; i < steps; i++) {
            const vi = i * 2;
            const ti = i * 6;
            triangles.set_Item(ti, vi);
            triangles.set_Item(ti + 1, vi + 1);
            triangles.set_Item(ti + 2, vi + 3);
            triangles.set_Item(ti + 3, vi);
            triangles.set_Item(ti + 4, vi + 3);
            triangles.set_Item(ti + 5, vi + 2);
        }

        const mesh = new Mesh();
        mesh.name = "RadialSelectionSegmentMesh";
        mesh.vertices = vertices;
        mesh.triangles = triangles;
        mesh.RecalculateBounds();
        return mesh;
    }

    private createIcon(item: RadialSelectionItem<TId>, index: number, count: number): CS.UnityEngine.GameObject | null {
        const source = this.getIconSource(item.icon ?? null);
        if (source == null) {
            return null;
        }

        const icon = Object.Instantiate(source) as CS.UnityEngine.GameObject;
        icon.name = "WheelIcon_" + item.id;
        icon.transform.localPosition = this.getIconLocalPosition(index, count, this.iconRadius, -0.03);
        icon.transform.localRotation = Quat.identity;
        icon.transform.localScale = Vec3.one;

        const renderers = icon.GetComponentsInChildren(RendererType, true);
        for (let i = 0; i < renderers.Length; i++) {
            const renderer = renderers.get_Item(i) as CS.UnityEngine.Renderer | null;
            if (renderer != null) {
                renderer.sortingOrder = 120;
            }
        }

        return icon;
    }

    private createLabel(
        item: RadialSelectionItem<TId>,
        index: number,
        count: number
    ): { go: CS.UnityEngine.GameObject; text: any } {
        const go = new GameObject("WheelLabel_" + item.id);
        const text = go.AddComponent(TextMeshType) as any;
        text.text = this.getDisplayText(item);
        text.fontSize = 64;
        text.characterSize = 0.009;
        text.anchor = 4; // TextAnchor.MiddleCenter
        text.alignment = 1; // TextAlignment.Center
        text.richText = true;
        text.color = new Color(0.82, 1.0, 0.86, item.locked ? 0.62 : 1.0);
        go.transform.localPosition = this.getIconLocalPosition(index, count, this.labelRadius, -0.055);
        go.transform.localRotation = Quat.identity;

        const renderer = go.GetComponent(RendererType) as CS.UnityEngine.Renderer | null;
        if (renderer != null) {
            renderer.sortingOrder = 140;
        }

        return { go, text };
    }

    private getDisplayText(item: RadialSelectionItem<TId>): string {
        const status = item.locked ? "LOCKED" : item.bindingLabel ?? "UNBOUND";
        return (item.displayLabel ?? item.label) + "\n<size=45><b>[" + status + "]</b></size>";
    }

    private getIconSource(
        icon: CS.UnityEngine.GameObject | CS.UnityEngine.Transform | null
    ): CS.UnityEngine.GameObject | null {
        if (icon == null) {
            return null;
        }

        const iconView = icon as any;
        if (iconView.gameObject != null) {
            return iconView.gameObject as CS.UnityEngine.GameObject;
        }

        return icon as CS.UnityEngine.GameObject;
    }

    private createMarker(name: string, size: number, material: CS.UnityEngine.Material): CS.UnityEngine.GameObject {
        const go = new GameObject(name);
        const filter = go.AddComponent(MeshFilterType) as CS.UnityEngine.MeshFilter;
        const renderer = go.AddComponent(MeshRendererType) as CS.UnityEngine.MeshRenderer;
        filter.mesh = this.createDiamondMesh(size);
        renderer.sharedMaterial = material;
        renderer.sortingOrder = 120;
        return go;
    }

    private createDiamondMesh(size: number): CS.UnityEngine.Mesh {
        const vertices = CS.System.Array.CreateInstance(Vector3Type, 4) as CS.System.Array$1<CS.UnityEngine.Vector3>;
        const triangles = CS.System.Array.CreateInstance(NumberType, 6) as CS.System.Array$1<number>;
        vertices.set_Item(0, new Vec3(0, size, 0));
        vertices.set_Item(1, new Vec3(size, 0, 0));
        vertices.set_Item(2, new Vec3(0, -size, 0));
        vertices.set_Item(3, new Vec3(-size, 0, 0));
        triangles.set_Item(0, 0);
        triangles.set_Item(1, 1);
        triangles.set_Item(2, 2);
        triangles.set_Item(3, 0);
        triangles.set_Item(4, 2);
        triangles.set_Item(5, 3);

        const mesh = new Mesh();
        mesh.name = "RadialSelectionDiamondMesh";
        mesh.vertices = vertices;
        mesh.triangles = triangles;
        mesh.RecalculateBounds();
        return mesh;
    }

    private refreshSelectionVisuals(): void {
        for (let i = 0; i < this.segments.length; i++) {
            const selected = i === this.selectedIndex;
            const segment = this.segments[i];
            segment.renderer.sharedMaterial = selected ? segment.selectedMaterial : segment.normalMaterial;
            if (segment.icon != null) {
                segment.icon.transform.localScale = Vec3.one;
                segment.icon.transform.localPosition = this.getIconLocalPosition(
                    i,
                    this.segments.length,
                    this.iconRadius,
                    -0.035
                );
            }
            segment.label.transform.localPosition = this.getIconLocalPosition(
                i,
                this.segments.length,
                this.labelRadius,
                -0.055
            );
            segment.labelText.color = selected
                ? new Color(0.015, 0.15, 0.05, segment.item.locked ? 0.62 : 1.0)
                : new Color(0.82, 1.0, 0.86, segment.item.locked ? 0.62 : 1.0);
        }
    }

    private getIconLocalPosition(index: number, count: number, radius: number, z: number): CS.UnityEngine.Vector3 {
        const angle = (index * 360 / count) * Mathf.Deg2Rad;
        return new Vec3(Math.sin(angle) * radius, Math.cos(angle) * radius, z);
    }

    private angleToIndex(angleDegrees: number, count: number): number {
        const normalized = (angleDegrees + 360) % 360;
        return Math.floor((normalized + 180 / count) / (360 / count)) % count;
    }

    private createMaterial(color: CS.UnityEngine.Color): CS.UnityEngine.Material {
        const shader = Shader.Find("Sprites/Default") ?? Shader.Find("Unlit/Color") ?? Shader.Find("Standard");
        const material = new Material(shader);
        material.color = color;
        material.renderQueue = 3000;
        if (material.HasProperty("_Color")) {
            material.SetColor("_Color", color);
        }
        return material;
    }

}
