#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;
using VoxelPlayground.Mod;

// Per-import state, source-object resolution, caches, and derived asset naming.
public partial class TeardownSceneModImporterWindow
{
    internal static IReadOnlyList<string> GetSourceObjectLookupNameCandidates(string objectName)
    {
        var candidates = new List<string>();
        AddLookupNameCandidate(candidates, objectName);
        AddLookupNameCandidate(candidates, SanitizeAssetFileName(objectName));
        AddLookupNameCandidate(candidates, NormalizeTeardownObjectNameForConvertedPrefab(objectName));
        return candidates;
    }

    private static string NormalizeTeardownObjectNameForConvertedPrefab(string objectName)
    {
        if (string.IsNullOrWhiteSpace(objectName))
            return "";

        var invalid = new HashSet<char>(Path.GetInvalidFileNameChars());
        invalid.Add(':');
        invalid.Add('/');
        invalid.Add('\\');

        var chars = objectName
            .Trim()
            .Select(c => invalid.Contains(c) || char.IsWhiteSpace(c) ? '_' : c)
            .ToArray();
        var result = new string(chars).Trim('_');
        return string.IsNullOrWhiteSpace(result) ? "" : result;
    }

    private static void AddLookupNameCandidate(List<string> candidates, string candidate)
    {
        if (string.IsNullOrWhiteSpace(candidate))
            return;

        candidate = candidate.Trim();
        if (!candidates.Contains(candidate, StringComparer.OrdinalIgnoreCase))
            candidates.Add(candidate);
    }

    private sealed class ImportContext
    {
        private readonly HashSet<string> activeXmlFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, GameObject> sourcePrefabByVoxPath = new Dictionary<string, GameObject>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, GameObject> sourceObjectByKey = new Dictionary<string, GameObject>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, GameObject> derivedVoxBoxObjectByKey = new Dictionary<string, GameObject>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, GameObject> proceduralVoxelObjectByKey = new Dictionary<string, GameObject>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, List<HeightmapTileAsset>> heightmapTileAssetsByKey = new Dictionary<string, List<HeightmapTileAsset>>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<TextAsset, VoxelBoundsInfo> voxelBoundsByAsset = new Dictionary<TextAsset, VoxelBoundsInfo>();
        private readonly Dictionary<string, Dictionary<string, PaletteHoleMask>> paletteHolesByVoxPath =
            new Dictionary<string, Dictionary<string, PaletteHoleMask>>(StringComparer.OrdinalIgnoreCase);

        public ImportContext(string xmlPath, string modRootPath, ImportOptions options, DependencyGraph graph, ImportReport report)
        {
            XmlPath = xmlPath;
            ModRootPath = modRootPath;
            Options = options;
            Graph = graph;
            Report = report;
        }

        public string XmlPath { get; }
        public string ModRootPath { get; }
        public ImportOptions Options { get; }
        public DependencyGraph Graph { get; }
        public ImportReport Report { get; }
        public Transform SpawnPoint { get; set; }
        public object CarvingBody { get; set; } = new object();
        public readonly List<SceneHole> SceneHoles = new List<SceneHole>();
        public readonly Dictionary<GameObject, HoleTarget> HoleTargets = new Dictionary<GameObject, HoleTarget>();

        public void PushXml(string xmlPath)
        {
            activeXmlFiles.Add(NormalizeAssetPath(xmlPath));
        }

        public void PopXml(string xmlPath)
        {
            activeXmlFiles.Remove(NormalizeAssetPath(xmlPath));
        }

        public bool IsXmlActive(string xmlPath)
        {
            return activeXmlFiles.Contains(NormalizeAssetPath(xmlPath));
        }

        public List<HeightmapTileAsset> ResolveHeightmapTileAssets(HeightmapVoxScriptDefinition definition)
        {
            var key = definition.CacheKey;
            if (heightmapTileAssetsByKey.TryGetValue(key, out var cached))
                return cached;

            var generated = CreateOrLoadHeightmapTileAssets(definition, this);
            heightmapTileAssetsByKey[key] = generated;
            return generated;
        }

        public GameObject ResolveProceduralVoxelObject(ProceduralVoxelDefinition definition)
        {
            if (definition == null)
                return null;

            var key = definition.CacheKey;
            if (proceduralVoxelObjectByKey.TryGetValue(key, out var cached))
                return cached;

            var generated = CreateOrLoadProceduralVoxelSourceObject(definition, this);
            proceduralVoxelObjectByKey[key] = generated;
            return generated;
        }

        public string ResolveXmlPath(string fileRef, string currentXmlPath)
        {
            return ResolveAssetReference(
                fileRef,
                currentXmlPath,
                Options.TeardownModRootPath,
                Options.TeardownBuiltInRootPath,
                ".xml", XmlPath);
        }

        public string ResolveVoxPath(string fileRef, string currentXmlPath)
        {
            return ResolveAssetReference(
                fileRef,
                currentXmlPath,
                Options.TeardownModRootPath,
                Options.TeardownBuiltInRootPath,
                ".vox", XmlPath);
        }

        public PaletteHoleMask ResolvePaletteHoleMask(string fileRef, string currentXmlPath, GameObject sourceObject)
        {
            if (sourceObject == null)
                return PaletteHoleMask.Empty;
            var voxPath = ResolveVoxPath(fileRef, currentXmlPath);
            if (!paletteHolesByVoxPath.TryGetValue(voxPath, out var masks))
            {
                masks = new Dictionary<string, PaletteHoleMask>(StringComparer.OrdinalIgnoreCase);
                paletteHolesByVoxPath[voxPath] = masks;
                try
                {
                    var file = VoxReader.VoxReader.Read(ToAbsolutePath(voxPath));
                    var indexMap = file.Chunks.FirstOrDefault(c => c.Type == VoxReader.ChunkType.IndexMap)?.Content;
                    var unnamedIndex = 0;
                    for (var i = 0; i < file.Models.Length; i++)
                    {
                        var model = file.Models[i];
                        // Match names produced by ConverterSceneVoxToPrefab, including duplicates.
                        var name = (model.Name ?? "").Replace(" ", "_").Replace(":", "_");
                        if (name.Length == 0)
                            name = "unnamed_" + unnamedIndex++;
                        if (masks.ContainsKey(name))
                            name += "_" + i;
                        masks[name] = CreatePaletteHoleMask(model, indexMap);
                    }
                }
                catch (Exception e)
                {
                    Report.AddWarning("Cannot read Teardown palette cutouts from '" + voxPath + "': " + e.Message);
                }
            }
            foreach (var name in GetSourceObjectLookupNameCandidates(sourceObject.name))
                if (masks.TryGetValue(name, out var mask))
                    return mask;
            return PaletteHoleMask.Empty;
        }

        public GameObject ResolveAnySourceObject(string fileRef, string currentXmlPath)
        {
            var voxPath = ResolveVoxPath(fileRef, currentXmlPath);
            if (string.IsNullOrWhiteSpace(voxPath))
                return null;

            var sourcePrefab = ResolveSourcePrefab(voxPath);
            if (sourcePrefab == null)
                return null;

            var fileBase = Path.GetFileNameWithoutExtension(voxPath);
            var named = sourcePrefab.GetComponentsInChildren<Transform>(true)
                .FirstOrDefault(t => t != sourcePrefab.transform &&
                                     string.Equals(t.name, fileBase, StringComparison.OrdinalIgnoreCase));
            if (named != null)
                return named.gameObject;

            var proxy = sourcePrefab.GetComponentsInChildren<VoxelObjectProxy>(true).FirstOrDefault();
            return proxy != null ? proxy.gameObject : sourcePrefab;
        }

        public string GetTeardownRelativePath(string assetPath)
        {
            assetPath = NormalizeAssetPath(assetPath);
            var root = NormalizeAssetPath(Options.TeardownModRootPath).TrimEnd('/') + "/";
            if (assetPath.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                return assetPath.Substring(root.Length);

            return Path.GetFileName(assetPath);
        }

        public string GetConvertedPrefabPath(string voxAssetPath)
        {
            var relativePath = Path.ChangeExtension(GetTeardownRelativePath(voxAssetPath), ".prefab");
            return CombineAssetPath(Options.DependencyPrefabFolderPath, relativePath);
        }

        public GameObject ResolveSourceObject(string fileRef, string currentXmlPath, string objectName)
        {
            var voxPath = ResolveVoxPath(fileRef, currentXmlPath);
            if (string.IsNullOrWhiteSpace(voxPath) || string.IsNullOrWhiteSpace(objectName))
                return null;

            var key = voxPath + "::" + objectName;
            if (sourceObjectByKey.TryGetValue(key, out var cached))
                return cached;

            var sourcePrefab = ResolveSourcePrefab(voxPath);
            if (sourcePrefab == null)
                return null;

            var nameCandidates = GetSourceObjectLookupNameCandidates(objectName);
            var sourceObject = FindChildObjectByName(sourcePrefab, nameCandidates);

            if (sourceObject == null && nameCandidates.Any(name => string.Equals(sourcePrefab.name, name, StringComparison.OrdinalIgnoreCase)))
                sourceObject = sourcePrefab;

            if (sourceObject == null && IsGenericTeardownObjectName(objectName))
                sourceObject = ResolveDefaultSourceObject(sourcePrefab, voxPath);

            if (sourceObject == null)
                Report.AddMissingObject(voxPath + "::" + objectName);

            sourceObjectByKey[key] = sourceObject;
            return sourceObject;
        }

        private static GameObject FindChildObjectByName(GameObject sourcePrefab, IReadOnlyList<string> nameCandidates)
        {
            if (sourcePrefab == null || nameCandidates == null || nameCandidates.Count == 0)
                return null;

            var transforms = sourcePrefab.GetComponentsInChildren<Transform>(true);
            foreach (var name in nameCandidates)
            {
                var match = transforms.FirstOrDefault(t => t != sourcePrefab.transform &&
                                                           string.Equals(t.name, name, StringComparison.OrdinalIgnoreCase));
                if (match != null)
                    return match.gameObject;
            }

            return null;
        }

        public GameObject ResolveVoxBoxSourceObject(
            string fileRef,
            string currentXmlPath,
            string objectName,
            Vector3Int requestedSize,
            Vector3Int brushOffset,
            VoxelBrushOverride brushOverride)
        {
            var voxPath = ResolveVoxPath(fileRef, currentXmlPath);
            if (string.IsNullOrWhiteSpace(voxPath) || string.IsNullOrWhiteSpace(objectName))
                return null;

            var sourceObject = ResolveSourceObject(fileRef, currentXmlPath, objectName);
            if (sourceObject == null)
                return null;

            var bakeResolution = GetBrushVoxBoxBakeResolution(
                requestedSize,
                Options.ElementScaleOrDefault(),
                Options.BrushVoxBoxVoxelSizeOrDefault());
            var key = GetDerivedVoxBoxKey(voxPath, objectName, bakeResolution, brushOffset, brushOverride);
            if (derivedVoxBoxObjectByKey.TryGetValue(key, out var cached))
                return cached;

            var derived = CreateOrLoadDerivedVoxBoxSourceObject(
                sourceObject,
                voxPath,
                objectName,
                requestedSize,
                brushOffset,
                brushOverride,
                this);
            derivedVoxBoxObjectByKey[key] = derived;
            return derived;
        }

        public string GetDerivedVoxBoxPrefabPath(
            string voxAssetPath,
            string objectName,
            VoxBoxBakeResolution bakeResolution,
            Vector3Int brushOffset,
            VoxelBrushOverride brushOverride)
        {
            return GetDerivedVoxBoxAssetPath(
                Options.DependencyPrefabFolderPath,
                voxAssetPath,
                objectName,
                bakeResolution,
                brushOffset,
                brushOverride,
                ".prefab");
        }

        public string GetDerivedVoxBoxDataPath(
            string voxAssetPath,
            string objectName,
            VoxBoxBakeResolution bakeResolution,
            Vector3Int brushOffset,
            VoxelBrushOverride brushOverride)
        {
            return GetDerivedVoxBoxAssetPath(
                Options.DependencyDataFolderPath,
                voxAssetPath,
                objectName,
                bakeResolution,
                brushOffset,
                brushOverride,
                ".txt");
        }

        public string GetProceduralVoxelPrefabPath(ProceduralVoxelDefinition definition)
        {
            return GetProceduralVoxelAssetPath(Options.DependencyPrefabFolderPath, definition, ".prefab");
        }

        public string GetProceduralVoxelDataPath(ProceduralVoxelDefinition definition)
        {
            return GetProceduralVoxelAssetPath(Options.DependencyDataFolderPath, definition, ".txt");
        }

        private static string GetProceduralVoxelAssetPath(
            string rootFolder,
            ProceduralVoxelDefinition definition,
            string extension)
        {
            var parentFolder = CombineAssetPath(
                CombineAssetPath(CombineAssetPath(rootFolder, DerivedVoxBoxFolderName), DerivedProceduralFolderName),
                definition.Category);
            return CombineAssetPath(parentFolder, definition.AssetName + "_" + VoxelChunkLayoutVersion + extension);
        }

        private string GetDerivedVoxBoxAssetPath(
            string rootFolder,
            string voxAssetPath,
            string objectName,
            VoxBoxBakeResolution bakeResolution,
            Vector3Int brushOffset,
            VoxelBrushOverride brushOverride,
            string extension)
        {
            var relativeSourcePath = NormalizeAssetPath(Path.ChangeExtension(GetTeardownRelativePath(voxAssetPath), null));
            if (string.IsNullOrWhiteSpace(relativeSourcePath))
                relativeSourcePath = SanitizeAssetFileName(Path.GetFileNameWithoutExtension(voxAssetPath));

            var objectFolder = SanitizeAssetFileName(objectName);
            var fileName = GetDerivedVoxBoxVariantName(objectName, bakeResolution, brushOffset, brushOverride) + extension;
            var sourceFolder = CombineAssetPath(CombineAssetPath(rootFolder, DerivedVoxBoxFolderName), relativeSourcePath);
            return CombineAssetPath(CombineAssetPath(sourceFolder, objectFolder), fileName);
        }

        private static string GetDerivedVoxBoxKey(
            string voxAssetPath,
            string objectName,
            VoxBoxBakeResolution bakeResolution,
            Vector3Int brushOffset,
            VoxelBrushOverride brushOverride)
        {
            return NormalizeAssetPath(voxAssetPath) + "::" +
                   objectName + "::" +
                   FormatVector3Int(bakeResolution.RequestedSize) + "::" +
                   FormatVector3Int(bakeResolution.BakedSize) + "::" +
                   FormatFloatForAssetPath(bakeResolution.VoxelSize) + "::" +
                   FormatVector3Int(brushOffset) + "::" +
                   VoxBoxBakeVersion + "::" +
                   brushOverride.ToCacheKey();
        }

        private static string GetDerivedVoxBoxVariantName(
            string objectName,
            VoxBoxBakeResolution bakeResolution,
            Vector3Int brushOffset,
            VoxelBrushOverride brushOverride)
        {
            var variantName = SanitizeAssetFileName(objectName) +
                              "_" + FormatVector3Int(bakeResolution.RequestedSize) +
                              "_baked_" + FormatVector3Int(bakeResolution.BakedSize) +
                              "_voxelsize_" + FormatFloatForAssetPath(bakeResolution.VoxelSize) +
                              "_offset_" + FormatVector3Int(brushOffset) +
                              "_" + VoxBoxBakeVersion;
            var overrideKey = brushOverride.ToCacheKey();
            return string.IsNullOrWhiteSpace(overrideKey)
                ? variantName
                : variantName + "_" + overrideKey;
        }

        public bool TryGetVoxelBounds(TextAsset voxelFile, out VoxelBoundsInfo voxelBounds)
        {
            if (voxelFile == null)
            {
                voxelBounds = VoxelBoundsInfo.Empty;
                return false;
            }

            if (voxelBoundsByAsset.TryGetValue(voxelFile, out voxelBounds))
                return voxelBounds.HasVolumeSize;

            try
            {
                var saveData = DeserializeVoxelSaveData(voxelFile.bytes);
                if (TryGetVoxelBoundsFromSaveData(saveData, out voxelBounds))
                {
                    voxelBoundsByAsset[voxelFile] = voxelBounds;
                    return true;
                }
            }
            catch (Exception e)
            {
                var path = AssetDatabase.GetAssetPath(voxelFile);
                Report.AddWarning("Could not read voxel size from '" + path + "': " + e.Message);
            }

            voxelBounds = VoxelBoundsInfo.Empty;
            voxelBoundsByAsset[voxelFile] = voxelBounds;
            return false;
        }

        private GameObject ResolveSourcePrefab(string voxPath)
        {
            voxPath = NormalizeAssetPath(voxPath);
            if (sourcePrefabByVoxPath.TryGetValue(voxPath, out var cached))
                return cached;

            var prefabPath = GetConvertedPrefabPath(voxPath);
            var sourcePrefab = AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath);
            if (sourcePrefab == null)
            {
                var fileBase = Path.GetFileNameWithoutExtension(voxPath);
                var guids = AssetDatabase.FindAssets(fileBase + " t:prefab", new[] { Options.DependencyPrefabFolderPath, ModRootPath });
                foreach (var guid in guids)
                {
                    var path = AssetDatabase.GUIDToAssetPath(guid);
                    if (!Path.GetFileNameWithoutExtension(path).Equals(fileBase, StringComparison.OrdinalIgnoreCase))
                        continue;

                    sourcePrefab = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                    if (sourcePrefab != null)
                        break;
                }
            }

            if (sourcePrefab == null)
                Report.AddWarning("No converted prefab found for Teardown vox dependency '" + voxPath + "'. Expected " + prefabPath);

            sourcePrefabByVoxPath[voxPath] = sourcePrefab;
            return sourcePrefab;
        }

        private static bool IsGenericTeardownObjectName(string objectName)
        {
            return string.Equals(objectName, "Vox", StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(objectName, "VoxBox", StringComparison.OrdinalIgnoreCase);
        }

        private static GameObject ResolveDefaultSourceObject(GameObject sourcePrefab, string voxPath)
        {
            if (sourcePrefab == null)
                return null;

            var fileBase = Path.GetFileNameWithoutExtension(voxPath);
            var named = sourcePrefab.GetComponentsInChildren<Transform>(true)
                .FirstOrDefault(t => t != sourcePrefab.transform &&
                                     string.Equals(t.name, fileBase, StringComparison.OrdinalIgnoreCase));
            if (named != null)
                return named.gameObject;

            var firstProxy = sourcePrefab.GetComponentsInChildren<VoxelObjectProxy>(true).FirstOrDefault();
            return firstProxy != null ? firstProxy.gameObject : sourcePrefab;
        }
    }
}
#endif
