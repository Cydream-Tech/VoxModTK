#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Xml.Linq;
using UnityEditor;
using UnityEngine;
using VoxelPlayground.Mod;
using Object = UnityEngine.Object;

// Brush overrides, sampling, resizing, rotation, and derived voxbox assets.
public partial class TeardownSceneModImporterWindow
{
    private const string DerivedVoxBoxFolderName = "VoxBox";
    private const string VoxBoxBakeVersion = "zmirror4_" + VoxelChunkLayoutVersion;
    private const float DenseVoxBoxBrushFillThreshold = 0.85f;

    private static GameObject CreateOrLoadDerivedVoxBoxSourceObject(
        GameObject sourceObject,
        string voxAssetPath,
        string objectName,
        Vector3Int requestedSize,
        Vector3Int brushOffset,
        VoxelBrushOverride brushOverride,
        ImportContext context)
    {
        if (sourceObject == null)
            return null;

        var sourceProxy = sourceObject.GetComponent<VoxelObjectProxy>();
        if (sourceProxy == null || sourceProxy.voxelFile == null)
        {
            context.Report.AddWarning("Cannot bake voxbox '" + objectName + "' because the converted source object has no VoxelObjectProxy voxel file.");
            return sourceObject;
        }

        if (!context.TryGetVoxelBounds(sourceProxy.voxelFile, out var sourceBounds) || !sourceBounds.HasVolumeSize)
        {
            context.Report.AddWarning("Cannot bake voxbox '" + objectName + "' because the converted source voxel bounds could not be read.");
            return sourceObject;
        }

        var bakeResolution = GetBrushVoxBoxBakeResolution(
            requestedSize,
            context.Options.ElementScaleOrDefault(),
            context.Options.BrushVoxBoxVoxelSizeOrDefault());
        var prefabPath = context.GetDerivedVoxBoxPrefabPath(voxAssetPath, objectName, bakeResolution, brushOffset, brushOverride);
        if (!context.Options.OverwriteExistingDependencies)
        {
            var existingPrefab = AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath);
            if (existingPrefab != null)
            {
                context.Report.ReusedVoxBoxDependencyCount++;
                return existingPrefab;
            }
        }

        object deserialized;
        try
        {
            deserialized = DeserializeVoxelSaveData(sourceProxy.voxelFile.bytes);
        }
        catch (Exception e)
        {
            context.Report.AddWarning("Cannot bake voxbox '" + objectName + "' because the source voxel data failed to deserialize: " + e.Message);
            return sourceObject;
        }

        if (!(deserialized is VoxelVolumeSaveDataV2Surrogate sourceSaveData))
        {
            context.Report.AddWarning("Cannot bake voxbox '" + objectName + "' because only V2 voxel data is supported for voxbox baking.");
            return sourceObject;
        }

        VoxelVolumeSaveDataV2Surrogate bakedSaveData;
        try
        {
            bakedSaveData = CreateVoxBoxSaveData(
                sourceSaveData,
                sourceBounds,
                requestedSize,
                bakeResolution.BakedSize,
                brushOffset,
                sourceObject.transform.localRotation,
                brushOverride);
        }
        catch (Exception e)
        {
            context.Report.AddWarning("Cannot bake voxbox '" + objectName + "' to " + FormatVector3Int(requestedSize) + ": " + e.Message);
            return sourceObject;
        }

        var dataPath = context.GetDerivedVoxBoxDataPath(voxAssetPath, objectName, bakeResolution, brushOffset, brushOverride);
        EnsureAssetFolder(Path.GetDirectoryName(dataPath));
        EnsureAssetFolder(Path.GetDirectoryName(prefabPath));

        try
        {
            File.WriteAllBytes(ToAbsolutePath(dataPath), SerializeRuntimeVoxelSaveDataV2(bakedSaveData));
            AssetDatabase.ImportAsset(dataPath, ImportAssetOptions.ForceUpdate);
        }
        catch (Exception e)
        {
            context.Report.AddWarning("Failed to write baked voxbox voxel data '" + dataPath + "': " + e.Message);
            return sourceObject;
        }

        var bakedVoxelFile = AssetDatabase.LoadAssetAtPath<TextAsset>(dataPath);
        if (bakedVoxelFile == null)
        {
            AssetDatabase.Refresh();
            bakedVoxelFile = AssetDatabase.LoadAssetAtPath<TextAsset>(dataPath);
        }

        if (bakedVoxelFile == null)
        {
            context.Report.AddWarning("Failed to load baked voxbox voxel data '" + dataPath + "' after import.");
            return sourceObject;
        }

        GameObject prefabRoot = null;
        try
        {
            prefabRoot = Object.Instantiate(sourceObject);
            prefabRoot.name = SanitizeObjectName(GetDisplayObjectName(sourceObject, objectName));
            // Voxbox placement is authored by XML; source brush transforms are only atlas metadata.
            prefabRoot.transform.localPosition = Vector3.zero;
            prefabRoot.transform.localRotation = Quaternion.identity;
            prefabRoot.transform.localScale = GetBrushVoxBoxLocalScale(
                bakeResolution,
                context.Options.ElementScaleOrDefault());

            var bakedProxy = prefabRoot.GetComponent<VoxelObjectProxy>();
            if (bakedProxy == null)
                bakedProxy = prefabRoot.AddComponent<VoxelObjectProxy>();
            bakedProxy.voxelFile = bakedVoxelFile;
            bakedProxy.originalSolidBlockCount = bakedSaveData.solidBlockCount;
            EditorUtility.SetDirty(bakedProxy);
            ConfigureGeneratedVoxelRuntime(prefabRoot, GeneratedVoxelRuntimeKind.ProceduralBuildingElement, context, bakedSaveData);

            var savedPrefab = PrefabUtility.SaveAsPrefabAsset(prefabRoot, prefabPath);
            if (savedPrefab == null)
                throw new InvalidOperationException("Unity did not return a prefab after saving " + prefabPath);

            context.Report.GeneratedVoxBoxDependencyCount++;
            return savedPrefab;
        }
        catch (Exception e)
        {
            context.Report.AddWarning("Failed to save baked voxbox prefab '" + prefabPath + "': " + e.Message);
            return sourceObject;
        }
        finally
        {
            if (prefabRoot != null)
                Object.DestroyImmediate(prefabRoot);
        }
    }

    private static VoxelBrushOverride CreateVoxBoxBrushOverride(XElement element, string sourceFile)
    {
        var hasExplicitColor = !string.IsNullOrWhiteSpace(GetAttribute(element, "color", ""));
        var hasExplicitMaterial = !string.IsNullOrWhiteSpace(GetAttribute(element, "material", ""));
        var sourceLooksLikeBrush = IsTeardownBrushReference(sourceFile);

        var materialId = ResolveTeardownMaterialIdFromElement(element, MaterialIdConcrete);
        var color = hasExplicitColor
            ? ParseColor32(GetAttribute(element, "color", ""), GetDefaultVoxelColor(materialId))
            : GetDefaultVoxelColor(materialId);

        return new VoxelBrushOverride
        {
            HasMaterial = hasExplicitMaterial,
            MaterialId = materialId,
            HasColor = hasExplicitColor || (!sourceLooksLikeBrush && hasExplicitMaterial),
            Color = color,
            ColorIsTint = sourceLooksLikeBrush && hasExplicitColor
        };
    }

    private static bool IsTeardownBrushReference(string sourceFile)
    {
        var normalized = NormalizeAssetPath(sourceFile).ToLowerInvariant();
        return normalized.StartsWith("built-in/brush/", StringComparison.OrdinalIgnoreCase) ||
               normalized.Contains("/brush/") ||
               normalized.StartsWith("mod/assets/brush/", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsTeardownHoleBrushReference(string sourceFile)
    {
        var reference = NormalizeAssetPath(sourceFile).Trim();
        return string.Equals(reference, "hole", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(reference, "BUILT-IN/brush/hole.vox", StringComparison.OrdinalIgnoreCase);
    }

    private static bool ShouldGenerateSolidVoxBox(string sourceFile)
    {
        return string.IsNullOrWhiteSpace(sourceFile) ||
               IsTeardownSolidBrushPlaceholderReference(sourceFile);
    }

    private static bool IsTeardownSolidBrushPlaceholderReference(string sourceFile)
    {
        var normalized = NormalizeAssetPath(sourceFile).Trim('/');
        return string.Equals(normalized, "BUILT-IN/brush", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(normalized, "MOD", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(normalized, "MOD/assets", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(normalized, "MOD/assets/brush", StringComparison.OrdinalIgnoreCase);
    }

    private static VoxelVolumeSaveDataV2Surrogate CreateVoxBoxSaveData(
        VoxelVolumeSaveDataV2Surrogate sourceSaveData,
        VoxelBoundsInfo sourceBounds,
        Vector3Int requestedSize,
        Vector3Int bakedSize,
        Vector3Int brushOffset,
        Quaternion sourceRotation,
        VoxelBrushOverride brushOverride)
    {
        requestedSize = MaxVector3Int(Vector3Int.one, requestedSize);
        bakedSize = MaxVector3Int(Vector3Int.one, bakedSize);
        var sourceVolumeSize = GetVolumeSize(sourceSaveData);
        if (!HasPositiveSize(sourceVolumeSize) || sourceSaveData.cubeByteData == null)
            throw new InvalidOperationException("Source voxel data has no readable volume.");

        if (!CanReadRawPointData(sourceSaveData.cubeByteData, sourceVolumeSize, VoxelDataV2PointStride))
            throw new InvalidOperationException("Source voxel point data is smaller than expected.");

        var sourceMin = sourceBounds.HasOccupiedBounds ? sourceBounds.OccupiedMin : Vector3Int.zero;
        var sourceSize = MaxVector3Int(Vector3Int.one, sourceBounds.PlacementSize);
        var sourceSampleSize = GetRotatedVoxelSize(sourceSize, sourceRotation);
        var occupiedSourceLocalPositions = CollectOccupiedSourceLocalPositions(
            sourceSaveData.cubeByteData,
            sourceVolumeSize,
            sourceMin,
            sourceSize);
        var fillDenseBrushGaps = IsDenseVoxBoxBrush(occupiedSourceLocalPositions.Count, sourceSize);
        var denseBrushFallbackSourcePositionByLocalPosition = fillDenseBrushGaps
            ? new Dictionary<Vector3Int, Vector3Int>()
            : null;
        GuessVoxelChunkLayout(bakedSize, out var chunkCount, out var chunkSize);
        var volumeSize = Vector3Int.Scale(chunkCount, chunkSize);
        var pointByteCount = GetPointDataByteCount(volumeSize, VoxelDataV2PointStride);
        if (pointByteCount > int.MaxValue)
            throw new InvalidOperationException("Baked voxbox data is too large: " + pointByteCount + " bytes.");

        var chunkTotal = GetChunkTotal(chunkCount);
        var chunkMins = new Int3Surrogate[chunkTotal];
        var chunkMaxs = new Int3Surrogate[chunkTotal];
        for (var i = 0; i < chunkTotal; i++)
        {
            chunkMins[i] = ToInt3Surrogate(chunkSize);
            chunkMaxs[i] = ToInt3Surrogate(new Vector3Int(-1, -1, -1));
        }

        var targetData = new byte[(int)pointByteCount];
        var solidBlockCount = 0;
        for (var z = 0; z < bakedSize.z; z++)
        {
            var requestedZ = MapBakedVoxBoxCoordinateToRequested(z, requestedSize.z, bakedSize.z);
            for (var y = 0; y < bakedSize.y; y++)
            {
                var requestedY = MapBakedVoxBoxCoordinateToRequested(y, requestedSize.y, bakedSize.y);
                for (var x = 0; x < bakedSize.x; x++)
                {
                    var requestedX = MapBakedVoxBoxCoordinateToRequested(x, requestedSize.x, bakedSize.x);
                    var sourceLocalPosition = MapRotatedVoxBoxSampleToSource(
                        new Vector3Int(
                            PositiveModulo(requestedX + brushOffset.x, sourceSampleSize.x),
                            PositiveModulo(requestedY + brushOffset.y, sourceSampleSize.y),
                            PositiveModulo(requestedSize.z - 1 - requestedZ + brushOffset.z, sourceSampleSize.z)),
                        sourceSize,
                        sourceSampleSize,
                        sourceRotation);
                    var sourcePosition = sourceMin + sourceLocalPosition;

                    if (!IsPointOccupied(
                            sourceSaveData.cubeByteData,
                            sourceVolumeSize,
                            sourcePosition,
                            VoxelDataV2PointStride,
                            VoxelDataV2IdByteOffset,
                            VoxelDataV2IdMask))
                    {
                        if (!fillDenseBrushGaps ||
                            !TryResolveDenseBrushFallbackSourcePosition(
                                sourceLocalPosition,
                                sourceMin,
                                occupiedSourceLocalPositions,
                                denseBrushFallbackSourcePositionByLocalPosition,
                                out sourcePosition))
                            continue;
                    }

                    var targetPosition = new Vector3Int(x, y, z);
                    CopyPointData(
                        sourceSaveData.cubeByteData,
                        sourceVolumeSize,
                        sourcePosition,
                        targetData,
                        volumeSize,
                        targetPosition,
                        VoxelDataV2PointStride);
                    ApplyVoxelBrushOverride(targetData, volumeSize, targetPosition, brushOverride);
                    UpdateChunkBounds(chunkMins, chunkMaxs, chunkCount, chunkSize, targetPosition);
                    solidBlockCount++;
                }
            }
        }

        return new VoxelVolumeSaveDataV2Surrogate
        {
            chunkCount = ToInt3Surrogate(chunkCount),
            cubeCountPerAxisInAChunk = ToInt3Surrogate(chunkSize),
            solidBlockCount = solidBlockCount,
            chunkMins = chunkMins,
            chunkMaxs = chunkMaxs,
            cubeByteData = targetData
        };
    }

    private static void ApplyVoxelBrushOverride(
        byte[] targetData,
        Vector3Int volumeSize,
        Vector3Int position,
        VoxelBrushOverride brushOverride)
    {
        if (!brushOverride.HasAny)
            return;

        var pointOffset = GetPointByteOffset(position, volumeSize, VoxelDataV2PointStride);
        if (brushOverride.HasColor)
        {
            var color = brushOverride.ColorIsTint
                ? TintVoxelDataV2Color(BitConverter.ToUInt16(targetData, pointOffset), brushOverride.Color)
                : brushOverride.Color;
            WriteVoxelDataV2Color(targetData, pointOffset, color);
        }
        if (brushOverride.HasMaterial)
            WritePackedMaterialId(targetData, pointOffset + VoxelDataV2IdByteOffset, brushOverride.MaterialId, VoxelDataV2IdMask);
    }

    private static List<Vector3Int> CollectOccupiedSourceLocalPositions(
        byte[] sourceData,
        Vector3Int sourceVolumeSize,
        Vector3Int sourceMin,
        Vector3Int sourceSize)
    {
        var occupiedSourceLocalPositions = new List<Vector3Int>();
        for (var z = 0; z < sourceSize.z; z++)
        {
            for (var y = 0; y < sourceSize.y; y++)
            {
                for (var x = 0; x < sourceSize.x; x++)
                {
                    var localPosition = new Vector3Int(x, y, z);
                    var sourcePosition = sourceMin + localPosition;
                    if (IsPointOccupied(
                            sourceData,
                            sourceVolumeSize,
                            sourcePosition,
                            VoxelDataV2PointStride,
                            VoxelDataV2IdByteOffset,
                            VoxelDataV2IdMask))
                        occupiedSourceLocalPositions.Add(localPosition);
                }
            }
        }

        return occupiedSourceLocalPositions;
    }

    private static bool IsDenseVoxBoxBrush(int occupiedVoxelCount, Vector3Int sourceSize)
    {
        var sourceVolume = (long)sourceSize.x * sourceSize.y * sourceSize.z;
        return sourceVolume > 0 &&
               occupiedVoxelCount / (float)sourceVolume >= DenseVoxBoxBrushFillThreshold;
    }

    private static bool TryResolveDenseBrushFallbackSourcePosition(
        Vector3Int sourceLocalPosition,
        Vector3Int sourceMin,
        List<Vector3Int> occupiedSourceLocalPositions,
        Dictionary<Vector3Int, Vector3Int> fallbackSourceLocalPositionByLocalPosition,
        out Vector3Int sourcePosition)
    {
        if (fallbackSourceLocalPositionByLocalPosition != null &&
            fallbackSourceLocalPositionByLocalPosition.TryGetValue(sourceLocalPosition, out var cachedSourceLocalPosition))
        {
            sourcePosition = sourceMin + cachedSourceLocalPosition;
            return true;
        }

        if (!TryFindNearestOccupiedSourceLocalPosition(
                sourceLocalPosition,
                occupiedSourceLocalPositions,
                out var fallbackSourceLocalPosition))
        {
            sourcePosition = sourceMin;
            return false;
        }

        if (fallbackSourceLocalPositionByLocalPosition != null)
            fallbackSourceLocalPositionByLocalPosition[sourceLocalPosition] = fallbackSourceLocalPosition;

        sourcePosition = sourceMin + fallbackSourceLocalPosition;
        return true;
    }

    private static bool TryFindNearestOccupiedSourceLocalPosition(
        Vector3Int sourceLocalPosition,
        List<Vector3Int> occupiedSourceLocalPositions,
        out Vector3Int nearestSourceLocalPosition)
    {
        nearestSourceLocalPosition = Vector3Int.zero;
        if (occupiedSourceLocalPositions == null || occupiedSourceLocalPositions.Count == 0)
            return false;

        var bestDistance = long.MaxValue;
        foreach (var occupiedSourceLocalPosition in occupiedSourceLocalPositions)
        {
            var distance = GetSquaredDistance(sourceLocalPosition, occupiedSourceLocalPosition);
            if (distance >= bestDistance)
                continue;

            bestDistance = distance;
            nearestSourceLocalPosition = occupiedSourceLocalPosition;
            if (bestDistance == 1)
                break;
        }

        return true;
    }

    private static long GetSquaredDistance(Vector3Int a, Vector3Int b)
    {
        var dx = a.x - b.x;
        var dy = a.y - b.y;
        var dz = a.z - b.z;
        return (long)dx * dx + (long)dy * dy + (long)dz * dz;
    }

    internal static VoxBoxBakeResolution GetBrushVoxBoxBakeResolution(
        Vector3Int requestedSize,
        float elementScale,
        float targetVoxelSize)
    {
        requestedSize = MaxVector3Int(Vector3Int.one, requestedSize);
        elementScale = Mathf.Max(0.001f, elementScale);
        targetVoxelSize = Mathf.Max(elementScale, targetVoxelSize);

        return new VoxBoxBakeResolution(
            requestedSize,
            new Vector3Int(
                CalculateBrushVoxBoxBakedAxisSize(requestedSize.x, elementScale, targetVoxelSize),
                CalculateBrushVoxBoxBakedAxisSize(requestedSize.y, elementScale, targetVoxelSize),
                CalculateBrushVoxBoxBakedAxisSize(requestedSize.z, elementScale, targetVoxelSize)),
            targetVoxelSize);
    }

    internal static Vector3 GetBrushVoxBoxLocalScale(VoxBoxBakeResolution bakeResolution, float elementScale)
    {
        var requestedSize = MaxVector3Int(Vector3Int.one, bakeResolution.RequestedSize);
        var bakedSize = MaxVector3Int(Vector3Int.one, bakeResolution.BakedSize);
        elementScale = Mathf.Max(0.001f, elementScale);

        return new Vector3(
            requestedSize.x * elementScale / bakedSize.x,
            requestedSize.y * elementScale / bakedSize.y,
            requestedSize.z * elementScale / bakedSize.z);
    }

    private static int CalculateBrushVoxBoxBakedAxisSize(int requestedAxisSize, float elementScale, float targetVoxelSize)
    {
        requestedAxisSize = Mathf.Max(1, requestedAxisSize);
        var worldSize = requestedAxisSize * elementScale;
        return Mathf.Max(1, Mathf.CeilToInt(worldSize / targetVoxelSize));
    }

    internal static int MapBakedVoxBoxCoordinateToRequested(int bakedCoordinate, int requestedAxisSize, int bakedAxisSize)
    {
        requestedAxisSize = Mathf.Max(1, requestedAxisSize);
        bakedAxisSize = Mathf.Max(1, bakedAxisSize);
        bakedCoordinate = Mathf.Clamp(bakedCoordinate, 0, bakedAxisSize - 1);
        return Mathf.Clamp(
            Mathf.FloorToInt((bakedCoordinate + 0.5f) * requestedAxisSize / bakedAxisSize),
            0,
            requestedAxisSize - 1);
    }

    private static Vector3Int GetRotatedVoxelSize(Vector3Int sourceSize, Quaternion rotation)
    {
        if (IsIdentityRotation(rotation))
            return MaxVector3Int(Vector3Int.one, sourceSize);

        var xAxis = AbsRoundedAxis(rotation * Vector3.right);
        var yAxis = AbsRoundedAxis(rotation * Vector3.up);
        var zAxis = AbsRoundedAxis(rotation * Vector3.forward);
        return MaxVector3Int(
            Vector3Int.one,
            new Vector3Int(
                Mathf.RoundToInt(xAxis.x * sourceSize.x + yAxis.x * sourceSize.y + zAxis.x * sourceSize.z),
                Mathf.RoundToInt(xAxis.y * sourceSize.x + yAxis.y * sourceSize.y + zAxis.y * sourceSize.z),
                Mathf.RoundToInt(xAxis.z * sourceSize.x + yAxis.z * sourceSize.y + zAxis.z * sourceSize.z)));
    }

    private static Vector3Int MapRotatedVoxBoxSampleToSource(
        Vector3Int samplePosition,
        Vector3Int sourceSize,
        Vector3Int sampleSize,
        Quaternion sourceRotation)
    {
        if (IsIdentityRotation(sourceRotation) && sourceSize == sampleSize)
            return samplePosition;

        var sampleCentered = new Vector3(
            samplePosition.x + 0.5f - sampleSize.x * 0.5f,
            samplePosition.y + 0.5f - sampleSize.y * 0.5f,
            samplePosition.z + 0.5f - sampleSize.z * 0.5f);
        var sourceCentered = Quaternion.Inverse(sourceRotation) * sampleCentered;

        return new Vector3Int(
            ClampVoxelIndex(Mathf.FloorToInt(sourceCentered.x + sourceSize.x * 0.5f + 0.0001f), sourceSize.x),
            ClampVoxelIndex(Mathf.FloorToInt(sourceCentered.y + sourceSize.y * 0.5f + 0.0001f), sourceSize.y),
            ClampVoxelIndex(Mathf.FloorToInt(sourceCentered.z + sourceSize.z * 0.5f + 0.0001f), sourceSize.z));
    }

    internal static Vector3Int GetVoxBoxVolumeSize(Vector3Int requestedSize, Vector3Int chunkSize)
    {
        requestedSize = MaxVector3Int(Vector3Int.one, requestedSize);
        chunkSize = MaxVector3Int(Vector3Int.one, chunkSize);
        var chunkCount = new Vector3Int(
            CeilDivide(requestedSize.x, chunkSize.x),
            CeilDivide(requestedSize.y, chunkSize.y),
            CeilDivide(requestedSize.z, chunkSize.z));
        return Vector3Int.Scale(chunkCount, chunkSize);
    }

    internal struct VoxBoxBakeResolution
    {
        public readonly Vector3Int RequestedSize;
        public readonly Vector3Int BakedSize;
        public readonly float VoxelSize;

        public VoxBoxBakeResolution(Vector3Int requestedSize, Vector3Int bakedSize, float voxelSize)
        {
            RequestedSize = requestedSize;
            BakedSize = bakedSize;
            VoxelSize = voxelSize;
        }
    }

    private struct VoxelBrushOverride
    {
        public bool HasMaterial;
        public byte MaterialId;
        public bool HasColor;
        public Color32 Color;
        public bool ColorIsTint;

        public bool HasAny => HasMaterial || HasColor;

        public string ToCacheKey()
        {
            if (!HasAny)
                return "";

            return (HasMaterial ? "m" + MaterialId.ToString(CultureInfo.InvariantCulture) : "m") +
                   "_" +
                   (HasColor ? (ColorIsTint ? "ct" : "c") + FormatColorForAssetPath(Color) : "c");
        }
    }
}
#endif
