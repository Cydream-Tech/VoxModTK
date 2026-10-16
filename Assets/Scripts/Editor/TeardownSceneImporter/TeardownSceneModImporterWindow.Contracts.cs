#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using UnityEngine;

// Import options, default scales, and the public import report.
public partial class TeardownSceneModImporterWindow
{
    private const float DefaultElementScale = 0.1f;
    private const float DefaultBrushVoxBoxVoxelSize = 0.25f;

    [Serializable]
    public class ImportOptions
    {
        public string OutputPrefabPath;
        public string TeardownModRootPath;
        public string TeardownBuiltInRootPath;
        public string DependencyDataFolderPath;
        public string DependencyPrefabFolderPath;
        public string SceneName;
        public bool UpdateManifest = true;
        public bool ConvertVoxDependencies = true;
        public bool RemapTeardownMaterialIds = true;
        public bool GenerateHeightmapVoxscripts = true;
        public bool OverwriteExistingPrefab = true;
        public bool OverwriteExistingDependencies = true;
        public bool SetRuntimeLayers = true;
        public bool RebasePrefabRoots = true;
        public float ElementScale = DefaultElementScale;
        public float BrushVoxBoxVoxelSize = DefaultBrushVoxBoxVoxelSize;
        public int HeightmapMaxSamples = DefaultHeightmapMaxSamples;

        public float ElementScaleOrDefault()
        {
            return ElementScale <= 0f ? DefaultElementScale : ElementScale;
        }

        public float BrushVoxBoxVoxelSizeOrDefault()
        {
            return Mathf.Max(
                ElementScaleOrDefault(),
                BrushVoxBoxVoxelSize <= 0f ? DefaultBrushVoxBoxVoxelSize : BrushVoxBoxVoxelSize);
        }
    }

    [Serializable]
    public class ImportReport
    {
        public string XmlPath = "";
        public string OutputPrefabPath = "";
        public string ModRootPath = "";
        public string TeardownModRootPath = "";
        public string TeardownBuiltInRootPath = "";
        public int XmlDependencyCount;
        public int VoxDependencyCount;
        public int ConvertedVoxelDependencyCount;
        public int ReusedVoxelDependencyCount;
        public int RemappedVoxelDataFileCount;
        public int RemappedVoxelPointCount;
        public int GeneratedVoxBoxDependencyCount;
        public int ReusedVoxBoxDependencyCount;
        public int GeneratedHeightmapDependencyCount;
        public int ReusedHeightmapDependencyCount;
        public int HeightmapVoxScriptCount;
        public int HeightmapTileInstanceCount;
        public int GroupCount;
        public int BodyCount;
        public int InstanceCount;
        public int VoxCount;
        public int VoxBoxCount;
        public int HoleBrushCount;
        public int PaletteHoleShapeCount;
        public int PaletteHoleVoxelCount;
        public int RemovedVoxelCount;
        public int VoxagonCount;
        public int LightCount;
        public int SpawnPointCount;
        public int JointCount;
        public bool ManifestUpdated;
        public readonly List<string> MissingFiles = new List<string>();
        public readonly List<string> MissingObjects = new List<string>();
        public readonly List<string> Warnings = new List<string>();
        public readonly Dictionary<string, int> SkippedElements = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);

        public void AddMissingFile(string value)
        {
            if (!string.IsNullOrWhiteSpace(value) && !MissingFiles.Contains(value))
                MissingFiles.Add(value);
        }

        public void AddMissingObject(string value)
        {
            if (!string.IsNullOrWhiteSpace(value) && !MissingObjects.Contains(value))
                MissingObjects.Add(value);
        }

        public void AddWarning(string value)
        {
            if (!string.IsNullOrWhiteSpace(value) && !Warnings.Contains(value))
                Warnings.Add(value);
        }

        public void AddSkipped(string elementName)
        {
            if (string.IsNullOrWhiteSpace(elementName))
                return;

            SkippedElements.TryGetValue(elementName, out var count);
            SkippedElements[elementName] = count + 1;
        }

        public string ToLogString()
        {
            var skipped = SkippedElements.Count == 0
                ? "none"
                : string.Join(", ", SkippedElements.OrderBy(kvp => kvp.Key).Select(kvp => kvp.Key + "=" + kvp.Value));

            return string.Format(
                CultureInfo.InvariantCulture,
                "Imported {0} -> {1}\nXML dependencies: {2}, vox dependencies: {3}, converted vox: {4}, reused vox: {5}, remapped voxel data: {6} files/{7} points, baked voxbox: {8}, reused baked voxbox: {9}, generated heightmap: {10}, reused heightmap: {11}\nGroups: {12}, bodies: {13}, instances: {14}, vox: {15}, voxbox: {16}, voxagon: {17}, heightmap voxscripts: {18}, heightmap tiles: {19}, lights: {20}, spawnpoints: {21}, joints: {22}\nManifest updated: {23}, missing files: {24}, missing objects: {25}, skipped: {26}",
                XmlPath,
                OutputPrefabPath,
                XmlDependencyCount,
                VoxDependencyCount,
                ConvertedVoxelDependencyCount,
                ReusedVoxelDependencyCount,
                RemappedVoxelDataFileCount,
                RemappedVoxelPointCount,
                GeneratedVoxBoxDependencyCount,
                ReusedVoxBoxDependencyCount,
                GeneratedHeightmapDependencyCount,
                ReusedHeightmapDependencyCount,
                GroupCount,
                BodyCount,
                InstanceCount,
                VoxCount,
                VoxBoxCount,
                VoxagonCount,
                HeightmapVoxScriptCount,
                HeightmapTileInstanceCount,
                LightCount,
                SpawnPointCount,
                JointCount,
                ManifestUpdated,
                MissingFiles.Count,
                MissingObjects.Count,
                skipped) + string.Format(CultureInfo.InvariantCulture,
                "\nHole brushes: {0}, palette cutout shapes: {1} ({2} mask voxels), removed scene voxels: {3}",
                HoleBrushCount, PaletteHoleShapeCount, PaletteHoleVoxelCount, RemovedVoxelCount);
        }
    }
}
#endif
