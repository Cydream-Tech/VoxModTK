#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Xml.Linq;
using UnityEditor;
using UnityEngine;
using VoxelPlayground.Mod;

// Teardown material mapping, converted-data remapping, colors, and tinting.
public partial class TeardownSceneModImporterWindow
{
    private const byte MaterialIdWood = 1;
    private const byte MaterialIdGrass = 2;
    private const byte MaterialIdPlastic = 3;
    private const byte MaterialIdDirt = 6;
    private const byte MaterialIdStone = 7;
    private const byte MaterialIdConcrete = 9;
    private const byte MaterialIdWeakMetal = 11;
    private const byte MaterialIdGlass = 14;

    private static void RemapConvertedVoxDependencyMaterials(
        ImportContext context,
        string prefabPath,
        string dataFolder,
        DateTime conversionStartedUtc)
    {
        AssetDatabase.Refresh();

        var voxelDataPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var convertedPrefab = AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath);
        if (convertedPrefab != null)
        {
            foreach (var proxy in convertedPrefab.GetComponentsInChildren<VoxelObjectProxy>(true))
            {
                if (proxy == null || proxy.voxelFile == null)
                    continue;

                var path = AssetDatabase.GetAssetPath(proxy.voxelFile);
                if (!string.IsNullOrWhiteSpace(path))
                    voxelDataPaths.Add(NormalizeAssetPath(path));
            }
        }

        if (voxelDataPaths.Count == 0)
        {
            var absoluteDataFolder = ToAbsolutePath(dataFolder);
            if (Directory.Exists(absoluteDataFolder))
            {
                foreach (var file in Directory.GetFiles(absoluteDataFolder, "*.txt", SearchOption.AllDirectories))
                {
                    if (File.GetLastWriteTimeUtc(file) >= conversionStartedUtc)
                        voxelDataPaths.Add(NormalizeAssetPath(file));
                }
            }
        }

        foreach (var voxelDataPath in voxelDataPaths.OrderBy(path => path, StringComparer.OrdinalIgnoreCase))
        {
            try
            {
                if (!RemapVoxelDataAssetMaterialIds(voxelDataPath, out var changedPointCount, out var occupiedPointCount))
                    continue;

                context.Report.RemappedVoxelDataFileCount++;
                context.Report.RemappedVoxelPointCount += changedPointCount;
                if (occupiedPointCount == 0)
                    context.Report.AddWarning("Remapped voxel data had no occupied points: " + voxelDataPath);
            }
            catch (Exception e)
            {
                context.Report.AddWarning("Failed to remap Teardown material IDs in '" + voxelDataPath + "': " + e.Message);
            }
        }
    }

    private static bool RemapVoxelDataAssetMaterialIds(
        string voxelDataPath,
        out int changedPointCount,
        out int occupiedPointCount)
    {
        changedPointCount = 0;
        occupiedPointCount = 0;

        voxelDataPath = NormalizeAssetPath(voxelDataPath);
        var voxelFile = AssetDatabase.LoadAssetAtPath<TextAsset>(voxelDataPath);
        if (voxelFile == null)
        {
            AssetDatabase.ImportAsset(voxelDataPath, ImportAssetOptions.ForceUpdate);
            voxelFile = AssetDatabase.LoadAssetAtPath<TextAsset>(voxelDataPath);
        }

        if (voxelFile == null)
            throw new InvalidOperationException("Could not load voxel data asset.");

        var saveData = DeserializeVoxelSaveData(voxelFile.bytes);
        if (!(saveData is VoxelVolumeSaveDataV2Surrogate saveDataV2))
            throw new InvalidOperationException("Only V2 voxel data can be remapped.");

        if (!TryRemapVoxelSaveDataMaterialIds(saveDataV2, out changedPointCount, out occupiedPointCount) ||
            changedPointCount <= 0)
            return false;

        File.WriteAllBytes(ToAbsolutePath(voxelDataPath), SerializeRuntimeVoxelSaveDataV2(saveDataV2));
        AssetDatabase.ImportAsset(voxelDataPath, ImportAssetOptions.ForceUpdate);
        return true;
    }

    internal static bool TryRemapVoxelSaveDataMaterialIds(
        VoxelVolumeSaveDataV2Surrogate saveData,
        out int changedPointCount,
        out int occupiedPointCount)
    {
        changedPointCount = 0;
        occupiedPointCount = 0;

        if (saveData == null || saveData.cubeByteData == null)
            return false;

        var volumeSize = GetVolumeSize(saveData);
        if (!CanReadRawPointData(saveData.cubeByteData, volumeSize, VoxelDataV2PointStride))
            return false;

        var pointCount = (long)volumeSize.x * volumeSize.y * volumeSize.z;
        for (var index = 0L; index < pointCount; index++)
        {
            var byteOffset = (int)(index * VoxelDataV2PointStride) + VoxelDataV2IdByteOffset;
            var materialId = ReadPackedMaterialId(saveData.cubeByteData, byteOffset, VoxelDataV2IdMask);
            if (materialId == 0)
                continue;

            occupiedPointCount++;
            var remappedMaterialId = RemapConvertedTeardownMaterialId(materialId);
            if (remappedMaterialId == materialId)
                continue;

            WritePackedMaterialId(saveData.cubeByteData, byteOffset, remappedMaterialId, VoxelDataV2IdMask);
            changedPointCount++;
        }

        return true;
    }

    internal static byte RemapConvertedTeardownMaterialId(byte convertedMaterialId)
    {
        switch (convertedMaterialId)
        {
            case 1:
                return MaterialIdGlass;
            case 2:
            case 3:
                return MaterialIdGrass;
            case 4:
            case 5:
                return MaterialIdDirt;
            case 8:
            case 9:
                return MaterialIdWood;
            case 10:
            case 11:
                return MaterialIdConcrete;
            case 12:
            case 13:
            case 14:
            case 15:
                return MaterialIdStone;
            case 16:
            case 17:
                return MaterialIdWeakMetal;
            case 20:
            case 21:
                return MaterialIdPlastic;
            default:
                return convertedMaterialId;
        }
    }

    private static Color32 TintVoxelDataV2Color(ushort packedColor, Color32 tint)
    {
        var source = UnpackVoxelDataV2Color(packedColor);
        return new Color32(
            MultiplyColorByte(source.r, tint.r),
            MultiplyColorByte(source.g, tint.g),
            MultiplyColorByte(source.b, tint.b),
            source.a);
    }

    private static byte MultiplyColorByte(byte left, byte right)
    {
        return (byte)Mathf.Clamp(Mathf.RoundToInt(left * (right / 255f)), 0, 255);
    }

    private static byte ToColorByte(float value)
    {
        return (byte)Mathf.Clamp(
            Mathf.RoundToInt(value <= 1f ? value * 255f : value),
            0,
            255);
    }

    private static byte ResolveTeardownMaterialId(string materialName, byte fallback)
    {
        materialName = (materialName ?? "").Trim().ToLowerInvariant();
        switch (materialName)
        {
            case "wood":
                return MaterialIdWood;
            case "grass":
            case "foliage":
                return MaterialIdGrass;
            case "plastic":
                return MaterialIdPlastic;
            case "dirt":
                return MaterialIdDirt;
            case "rock":
            case "stone":
            case "masonry":
            case "mansonry":
            case "brick":
                return MaterialIdStone;
            case "concrete":
            case "plaster":
                return MaterialIdConcrete;
            case "metal":
            case "weakmetal":
            case "weak metal":
                return MaterialIdWeakMetal;
            case "glass":
                return MaterialIdGlass;
            default:
                return fallback;
        }
    }

    private static byte ResolveTeardownMaterialIdFromElement(XElement element, byte fallback)
    {
        var explicitMaterial = GetAttribute(element, "material", "");
        if (!string.IsNullOrWhiteSpace(explicitMaterial))
            return ResolveTeardownMaterialId(explicitMaterial, fallback);

        var sourceText = string.Join(
                " ",
                GetAttribute(element, "template", ""),
                GetAttribute(element, "brush", ""),
                GetAttribute(element, "file", ""),
                GetAttribute(element, "object", ""),
                GetAttribute(element, "name", ""))
            .ToLowerInvariant();

        if (ContainsAny(sourceText, "glass", "window"))
            return MaterialIdGlass;
        if (ContainsAny(sourceText, "grass", "foliage", "bush", "plant", "vine", "leaf", "hedge"))
            return MaterialIdGrass;
        if (ContainsAny(sourceText, "wood", "hardwood", "plank", "log"))
            return MaterialIdWood;
        if (ContainsAny(sourceText, "dirt", "soil", "sand", "mud"))
            return MaterialIdDirt;
        if (ContainsAny(sourceText, "brick", "stone", "rock", "masonry", "mansonry"))
            return MaterialIdStone;
        if (ContainsAny(sourceText, "metal", "steel", "iron", "drainage"))
            return MaterialIdWeakMetal;
        if (ContainsAny(sourceText, "plastic", "rubber"))
            return MaterialIdPlastic;
        if (ContainsAny(sourceText, "concrete", "cement", "plaster", "tile"))
            return MaterialIdConcrete;

        return fallback;
    }

    private static byte ResolveTeardownMaterialIdFromText(string sourceText, byte fallback)
    {
        sourceText = (sourceText ?? "").ToLowerInvariant();

        if (ContainsAny(sourceText, "glass", "window"))
            return MaterialIdGlass;
        if (ContainsAny(sourceText, "grass", "foliage", "bush", "plant", "vine", "leaf", "hedge"))
            return MaterialIdGrass;
        if (ContainsAny(sourceText, "wood", "hardwood", "plank", "log"))
            return MaterialIdWood;
        if (ContainsAny(sourceText, "dirt", "soil", "sand", "mud"))
            return MaterialIdDirt;
        if (ContainsAny(sourceText, "brick", "stone", "rock", "masonry", "mansonry"))
            return MaterialIdStone;
        if (ContainsAny(sourceText, "metal", "steel", "iron", "drainage"))
            return MaterialIdWeakMetal;
        if (ContainsAny(sourceText, "plastic", "rubber"))
            return MaterialIdPlastic;
        if (ContainsAny(sourceText, "concrete", "cement", "plaster", "tile"))
            return MaterialIdConcrete;

        return fallback;
    }

    private static bool ContainsAny(string value, params string[] tokens)
    {
        if (string.IsNullOrEmpty(value))
            return false;

        return tokens.Any(token => value.IndexOf(token, StringComparison.OrdinalIgnoreCase) >= 0);
    }

    private static Color32 GetDefaultVoxelColor(byte materialId)
    {
        switch (materialId)
        {
            case MaterialIdWood:
                return new Color32(112, 73, 42, 255);
            case MaterialIdGrass:
                return new Color32(80, 118, 48, 255);
            case MaterialIdPlastic:
                return new Color32(210, 210, 210, 255);
            case MaterialIdDirt:
                return new Color32(96, 72, 48, 255);
            case MaterialIdStone:
                return new Color32(118, 116, 108, 255);
            case MaterialIdConcrete:
                return new Color32(150, 150, 144, 255);
            case MaterialIdWeakMetal:
                return new Color32(42, 42, 42, 255);
            case MaterialIdGlass:
                return new Color32(180, 215, 235, 150);
            default:
                return new Color32(160, 160, 160, 255);
        }
    }
}
#endif
