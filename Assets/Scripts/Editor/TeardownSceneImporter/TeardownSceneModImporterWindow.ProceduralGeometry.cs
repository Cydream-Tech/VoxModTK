#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;
using VoxelPlayground.Mod;
using Object = UnityEngine.Object;

// Procedural voxel geometry and generated prefab/data assets.
public partial class TeardownSceneModImporterWindow
{
    private const string DerivedProceduralFolderName = "Procedural";

    internal static bool TryBuildVoxagonGeometry(
        IList<Vector2> sourceVertices,
        float elementScale,
        int extrude,
        out Vector3Int size,
        out Vector3 localOffsetMeters,
        out Vector2[] localVertices)
    {
        size = Vector3Int.zero;
        localOffsetMeters = Vector3.zero;
        localVertices = null;

        if (sourceVertices == null || sourceVertices.Count < 3)
            return false;

        elementScale = Mathf.Max(0.0001f, elementScale);
        var voxelsPerMeter = 1f / elementScale;
        var scaledVertices = sourceVertices
            .Select(vertex => vertex * voxelsPerMeter)
            .ToArray();

        var minX = Mathf.FloorToInt(scaledVertices.Min(vertex => vertex.x));
        var minZ = Mathf.FloorToInt(scaledVertices.Min(vertex => vertex.y));
        var maxX = Mathf.CeilToInt(scaledVertices.Max(vertex => vertex.x));
        var maxZ = Mathf.CeilToInt(scaledVertices.Max(vertex => vertex.y));
        var depth = Mathf.Max(1, Mathf.Abs(extrude));
        var minY = Mathf.Min(0, extrude);

        size = new Vector3Int(
            Mathf.Max(1, maxX - minX),
            depth,
            Mathf.Max(1, maxZ - minZ));
        localOffsetMeters = new Vector3(minX * elementScale, minY * elementScale, maxZ * elementScale);
        localVertices = scaledVertices
            .Select(vertex => new Vector2(vertex.x - minX, maxZ - vertex.y))
            .ToArray();
        return true;
    }

    private static GameObject CreateOrLoadProceduralVoxelSourceObject(
        ProceduralVoxelDefinition definition,
        ImportContext context)
    {
        if (definition == null)
            return null;

        var prefabPath = context.GetProceduralVoxelPrefabPath(definition);
        if (!context.Options.OverwriteExistingDependencies)
        {
            var existingPrefab = AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath);
            if (existingPrefab != null)
            {
                context.Report.ReusedVoxBoxDependencyCount++;
                return existingPrefab;
            }
        }

        VoxelVolumeSaveDataV2Surrogate saveData;
        try
        {
            saveData = CreateProceduralVoxelSaveData(definition, DefaultHeightmapChunkSize);
        }
        catch (Exception e)
        {
            context.Report.AddWarning("Failed to generate procedural voxels for '" + definition.Name + "': " + e.Message);
            return null;
        }

        if (saveData.solidBlockCount <= 0)
        {
            context.Report.AddWarning("Skipped empty procedural voxel object: " + definition.Name);
            return null;
        }

        var dataPath = context.GetProceduralVoxelDataPath(definition);
        EnsureAssetFolder(Path.GetDirectoryName(dataPath));
        EnsureAssetFolder(Path.GetDirectoryName(prefabPath));

        try
        {
            File.WriteAllBytes(ToAbsolutePath(dataPath), SerializeRuntimeVoxelSaveDataV2(saveData));
            AssetDatabase.ImportAsset(dataPath, ImportAssetOptions.ForceUpdate);
        }
        catch (Exception e)
        {
            context.Report.AddWarning("Failed to write procedural voxel data '" + dataPath + "': " + e.Message);
            return null;
        }

        var voxelFile = AssetDatabase.LoadAssetAtPath<TextAsset>(dataPath);
        if (voxelFile == null)
        {
            AssetDatabase.Refresh();
            voxelFile = AssetDatabase.LoadAssetAtPath<TextAsset>(dataPath);
        }

        if (voxelFile == null)
        {
            context.Report.AddWarning("Failed to load procedural voxel data '" + dataPath + "' after import.");
            return null;
        }

        GameObject prefabRoot = null;
        try
        {
            prefabRoot = new GameObject(definition.Name);
            if (context.Options.SetRuntimeLayers)
                prefabRoot.layer = GetLayer("Building", prefabRoot.layer);

            var proxy = prefabRoot.AddComponent<VoxelObjectProxy>();
            proxy.voxelFile = voxelFile;
            proxy.originalSolidBlockCount = saveData.solidBlockCount;
            EditorUtility.SetDirty(proxy);
            ConfigureGeneratedVoxelRuntime(prefabRoot, GeneratedVoxelRuntimeKind.ProceduralBuildingElement, context, saveData);

            var savedPrefab = PrefabUtility.SaveAsPrefabAsset(prefabRoot, prefabPath);
            if (savedPrefab == null)
                throw new InvalidOperationException("Unity did not return a prefab after saving " + prefabPath);

            context.Report.GeneratedVoxBoxDependencyCount++;
            return savedPrefab;
        }
        catch (Exception e)
        {
            context.Report.AddWarning("Failed to save procedural voxel prefab '" + prefabPath + "': " + e.Message);
            return null;
        }
        finally
        {
            if (prefabRoot != null)
                Object.DestroyImmediate(prefabRoot);
        }
    }

    internal static VoxelVolumeSaveDataV2Surrogate CreateSolidBoxSaveData(
        Vector3Int requestedSize,
        Color32 color,
        byte materialId,
        int chunkSize)
    {
        requestedSize = MaxVector3Int(Vector3Int.one, requestedSize);
        return CreateVoxelSaveData(
            requestedSize,
            chunkSize,
            position => ProceduralVoxelPoint.Occupied(color, materialId));
    }

    internal static VoxelVolumeSaveDataV2Surrogate CreateWindowFrameSaveData(
        Vector3Int requestedSize,
        int frameThickness,
        int verticalDividers,
        int dividerThickness,
        Color32 frameColor,
        byte frameMaterialId,
        Color32 glassColor,
        byte glassMaterialId,
        int chunkSize)
    {
        return CreateFramedOpeningSaveData(
            requestedSize,
            frameThickness,
            verticalDividers,
            dividerThickness,
            true,
            frameColor,
            frameMaterialId,
            glassColor,
            glassMaterialId,
            chunkSize);
    }

    internal static VoxelVolumeSaveDataV2Surrogate CreateDoorFrameSaveData(
        Vector3Int requestedSize,
        int frameThickness,
        Color32 frameColor,
        byte frameMaterialId,
        int chunkSize)
    {
        return CreateFramedOpeningSaveData(
            requestedSize,
            frameThickness,
            0,
            1,
            false,
            frameColor,
            frameMaterialId,
            default(Color32),
            0,
            chunkSize);
    }

    internal static VoxelVolumeSaveDataV2Surrogate CreateWallsSaveData(
        Vector3Int requestedSize,
        int wallThickness,
        Color32 color,
        byte materialId,
        int chunkSize)
    {
        requestedSize = MaxVector3Int(Vector3Int.one, requestedSize);
        wallThickness = Mathf.Clamp(
            wallThickness,
            1,
            Mathf.Max(1, Mathf.Min(requestedSize.x, requestedSize.z) / 2));

        return CreateVoxelSaveData(
            requestedSize,
            chunkSize,
            position =>
                position.x < wallThickness ||
                position.x >= requestedSize.x - wallThickness ||
                position.z < wallThickness ||
                position.z >= requestedSize.z - wallThickness
                    ? ProceduralVoxelPoint.Occupied(color, materialId)
                    : ProceduralVoxelPoint.Empty);
    }

    private static VoxelVolumeSaveDataV2Surrogate CreateProceduralVoxelSaveData(
        ProceduralVoxelDefinition definition,
        int chunkSize)
    {
        switch (definition.Kind)
        {
            case ProceduralVoxelKind.SolidBox:
                return CreateSolidBoxSaveData(
                    definition.Size,
                    definition.PrimaryColor,
                    definition.PrimaryMaterialId,
                    chunkSize);
            case ProceduralVoxelKind.WindowFrame:
                return CreateWindowFrameSaveData(
                    definition.Size,
                    definition.FrameThickness,
                    definition.VerticalDividers,
                    definition.DividerThickness,
                    definition.PrimaryColor,
                    definition.PrimaryMaterialId,
                    definition.SecondaryColor,
                    definition.SecondaryMaterialId,
                    chunkSize);
            case ProceduralVoxelKind.DoorFrame:
                return CreateDoorFrameSaveData(
                    definition.Size,
                    definition.FrameThickness,
                    definition.PrimaryColor,
                    definition.PrimaryMaterialId,
                    chunkSize);
            case ProceduralVoxelKind.Walls:
                return CreateWallsSaveData(
                    definition.Size,
                    definition.WallThickness,
                    definition.PrimaryColor,
                    definition.PrimaryMaterialId,
                    chunkSize);
            case ProceduralVoxelKind.PolygonPrism:
                return CreatePolygonPrismSaveData(
                    definition.Size,
                    definition.PolygonVertices,
                    definition.PrimaryColor,
                    definition.PrimaryMaterialId,
                    chunkSize);
            default:
                throw new ArgumentOutOfRangeException();
        }
    }

    internal static VoxelVolumeSaveDataV2Surrogate CreatePolygonPrismSaveData(
        Vector3Int requestedSize,
        Vector2[] polygonVertices,
        Color32 color,
        byte materialId,
        int chunkSize)
    {
        if (polygonVertices == null || polygonVertices.Length < 3)
            throw new ArgumentException("A polygon prism requires at least three vertices.", nameof(polygonVertices));

        requestedSize = MaxVector3Int(Vector3Int.one, requestedSize);
        return CreateVoxelSaveData(
            requestedSize,
            chunkSize,
            position =>
            {
                var sample = new Vector2(position.x + 0.5f, position.z + 0.5f);
                return IsPointInsidePolygon(sample, polygonVertices)
                    ? ProceduralVoxelPoint.Occupied(color, materialId)
                    : ProceduralVoxelPoint.Empty;
            });
    }

    private static bool IsPointInsidePolygon(Vector2 point, Vector2[] polygon)
    {
        var inside = false;
        for (int i = 0, j = polygon.Length - 1; i < polygon.Length; j = i++)
        {
            var a = polygon[i];
            var b = polygon[j];
            if (IsPointOnSegment(point, a, b))
                return true;

            var intersects = ((a.y > point.y) != (b.y > point.y)) &&
                             point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x;
            if (intersects)
                inside = !inside;
        }

        return inside;
    }

    private static bool IsPointOnSegment(Vector2 point, Vector2 a, Vector2 b)
    {
        var cross = (point.y - a.y) * (b.x - a.x) - (point.x - a.x) * (b.y - a.y);
        if (Mathf.Abs(cross) > 0.0001f)
            return false;

        var dot = (point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y);
        if (dot < -0.0001f)
            return false;

        var lengthSquared = (b - a).sqrMagnitude;
        return dot <= lengthSquared + 0.0001f;
    }

    private static VoxelVolumeSaveDataV2Surrogate CreateFramedOpeningSaveData(
        Vector3Int requestedSize,
        int frameThickness,
        int verticalDividers,
        int dividerThickness,
        bool includeGlass,
        Color32 frameColor,
        byte frameMaterialId,
        Color32 glassColor,
        byte glassMaterialId,
        int chunkSize)
    {
        requestedSize = MaxVector3Int(Vector3Int.one, requestedSize);
        frameThickness = Mathf.Clamp(frameThickness, 1, Mathf.Max(1, Mathf.Min(requestedSize.x, requestedSize.y) / 2));
        verticalDividers = Mathf.Max(0, verticalDividers);
        dividerThickness = Mathf.Max(1, dividerThickness);

        var depthStart = 1;
        var depthEnd = 2;
        if (requestedSize.z == 2)
        {
            depthStart = 0;
            depthEnd = 2;
        }
        else if (requestedSize.z == 1)
        {
            depthStart = 0;
            depthEnd = 1;
        }

        return CreateVoxelSaveData(
            requestedSize,
            chunkSize,
            position =>
            {
                if (IsFrameVoxel(position, requestedSize, frameThickness) ||
                    IsVerticalDividerVoxel(position, requestedSize, verticalDividers, dividerThickness, depthStart, depthEnd))
                    return ProceduralVoxelPoint.Occupied(frameColor, frameMaterialId);

                if (includeGlass &&
                    position.x >= frameThickness && position.x < requestedSize.x - frameThickness &&
                    position.y >= frameThickness && position.y < requestedSize.y - frameThickness &&
                    position.z >= depthStart && position.z < Mathf.Min(requestedSize.z, depthStart + 1))
                    return ProceduralVoxelPoint.Occupied(glassColor, glassMaterialId);

                return ProceduralVoxelPoint.Empty;
            });
    }

    private static bool IsFrameVoxel(Vector3Int position, Vector3Int size, int thickness)
    {
        return position.x < thickness ||
               position.x >= size.x - thickness ||
               position.y < thickness ||
               position.y >= size.y - thickness;
    }

    private static bool IsVerticalDividerVoxel(
        Vector3Int position,
        Vector3Int size,
        int verticalDividers,
        int dividerThickness,
        int depthStart,
        int depthEnd)
    {
        if (verticalDividers <= 0 ||
            position.z < depthStart ||
            position.z >= Mathf.Min(size.z, depthStart + depthEnd))
            return false;

        var glassCount = verticalDividers + 1;
        var dividerStep = verticalDividers % 2 == 0
            ? Mathf.FloorToInt(size.x / (float)glassCount + 1f)
            : Mathf.FloorToInt(size.x / (float)glassCount);
        dividerStep = Mathf.Max(1, dividerStep);

        for (var i = 1; i <= verticalDividers; i++)
        {
            var center = dividerStep * i;
            var minX = Mathf.Clamp(center - dividerThickness / 2, 0, size.x - 1);
            var maxX = Mathf.Clamp(minX + dividerThickness, minX + 1, size.x);
            if (position.x >= minX && position.x < maxX)
                return true;
        }

        return false;
    }

    private struct ProceduralVoxelPoint
    {
        public static readonly ProceduralVoxelPoint Empty = new ProceduralVoxelPoint();

        public bool IsOccupied;
        public Color32 Color;
        public byte MaterialId;

        public static ProceduralVoxelPoint Occupied(Color32 color, byte materialId)
        {
            return new ProceduralVoxelPoint
            {
                IsOccupied = true,
                Color = color,
                MaterialId = materialId
            };
        }
    }
}
#endif
