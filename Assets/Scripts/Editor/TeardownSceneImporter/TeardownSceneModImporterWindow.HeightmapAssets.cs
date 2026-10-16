#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using UnityEditor;
using UnityEngine;
using VoxelPlayground.Mod;
using Object = UnityEngine.Object;

// Ground-script definitions, texture loading, and generated heightmap tile assets.
public partial class TeardownSceneModImporterWindow
{
    private const string DerivedHeightmapFolderName = "Heightmap";
    private const string BuiltInGroundVoxScriptPath = "BUILT-IN/voxscript/ground.lua";
    private const int DefaultHeightmapMaxSamples = 512;
    private const int DefaultHeightmapTileSize = 128;
    private const int DefaultBuiltInGroundHeightScale = 255;

    private static bool TryGetHeightmapVoxScriptDefinition(
        XElement element,
        ImportContext context,
        string currentXmlPath,
        out HeightmapVoxScriptDefinition definition)
    {
        definition = null;

        var scriptRef = GetAttribute(element, "file", "");
        var isBuiltInGroundScript = IsBuiltInGroundVoxScriptReference(scriptRef);
        var scriptPath = isBuiltInGroundScript
            ? NormalizeBuiltInGroundVoxScriptPath(scriptRef)
            : ResolveAssetReference(
                scriptRef,
                currentXmlPath,
                context.Options.TeardownModRootPath,
                context.Options.TeardownBuiltInRootPath,
                ".lua");

        var scriptText = "";
        if (!isBuiltInGroundScript)
        {
            if (string.IsNullOrWhiteSpace(scriptPath) || !File.Exists(ToAbsolutePath(scriptPath)))
            {
                context.Report.AddMissingFile(string.IsNullOrWhiteSpace(scriptPath) ? scriptRef : scriptPath);
                return false;
            }

            try
            {
                scriptText = File.ReadAllText(ToAbsolutePath(scriptPath));
            }
            catch (Exception e)
            {
                context.Report.AddWarning("Failed to read voxscript '" + scriptPath + "': " + e.Message);
                return false;
            }

            if (!Regex.IsMatch(scriptText, @"\bLoadImage\s*\(", RegexOptions.IgnoreCase) ||
                !Regex.IsMatch(scriptText, @"\bHeightmap\s*\(", RegexOptions.IgnoreCase))
                return false;
        }

        var parameters = element.Elements().FirstOrDefault(child => child.Name.LocalName == "parameters");
        var imageRef = parameters == null ? "" : GetAttribute(parameters, "file", "");
        if (string.IsNullOrWhiteSpace(imageRef) && !isBuiltInGroundScript)
            imageRef = TryReadStringDefaultFromScript(scriptText, "file", "testground.png");

        if (string.IsNullOrWhiteSpace(imageRef))
        {
            context.Report.AddWarning("Skipped heightmap voxscript because it has no heightmap texture parameter: " + scriptRef);
            return false;
        }

        var imagePath = ResolveTextureAssetReference(
            imageRef,
            currentXmlPath,
            context.Options.TeardownModRootPath,
            context.Options.TeardownBuiltInRootPath);
        if (string.IsNullOrWhiteSpace(imagePath) || !File.Exists(ToAbsolutePath(imagePath)))
        {
            context.Report.AddMissingFile(string.IsNullOrWhiteSpace(imagePath) ? imageRef : imagePath);
            return false;
        }

        var grassImagePath = "";
        var grassRef = parameters == null ? "" : GetAttribute(parameters, "grass", "");
        if (!string.IsNullOrWhiteSpace(grassRef))
        {
            grassImagePath = ResolveTextureAssetReference(
                grassRef,
                currentXmlPath,
                context.Options.TeardownModRootPath,
                context.Options.TeardownBuiltInRootPath);
            if (string.IsNullOrWhiteSpace(grassImagePath) || !File.Exists(ToAbsolutePath(grassImagePath)))
            {
                context.Report.AddMissingFile(string.IsNullOrWhiteSpace(grassImagePath) ? grassRef : grassImagePath);
                grassImagePath = "";
            }
        }

        var defaultHeightScale = isBuiltInGroundScript
            ? DefaultBuiltInGroundHeightScale
            : TryReadIntDefaultFromScript(scriptText, "scale", 64);
        var defaultTileSize = isBuiltInGroundScript
            ? DefaultHeightmapTileSize
            : TryReadIntDefaultFromScript(scriptText, "tilesize", DefaultHeightmapTileSize);
        var heightScale = parameters == null
            ? defaultHeightScale
            : ParseInt(GetAttribute(parameters, "scale", ""), defaultHeightScale);
        var tileSize = parameters == null
            ? defaultTileSize
            : ParseInt(GetAttribute(parameters, "tilesize", ""), defaultTileSize);

        var name = GetAttribute(element, "name", "");
        if (string.IsNullOrWhiteSpace(name))
            name = Path.GetFileNameWithoutExtension(imagePath) + "_Heightmap";

        definition = new HeightmapVoxScriptDefinition
        {
            Name = name,
            ScriptPath = scriptPath,
            ImagePath = imagePath,
            GrassImagePath = grassImagePath,
            HeightScale = Mathf.Clamp(heightScale, 1, 256),
            TileSize = Mathf.Clamp(tileSize, 1, DefaultHeightmapTileSize),
            MaxSamples = Mathf.Max(1, context.Options.HeightmapMaxSamples)
        };
        return true;
    }

    internal static bool IsBuiltInGroundVoxScriptReference(string reference)
    {
        var normalized = NormalizeAssetPath(reference).TrimStart('/');
        if (string.IsNullOrWhiteSpace(normalized))
            return false;

        if (string.IsNullOrWhiteSpace(Path.GetExtension(normalized)))
            normalized += ".lua";

        return string.Equals(normalized, BuiltInGroundVoxScriptPath, StringComparison.OrdinalIgnoreCase);
    }

    private static string NormalizeBuiltInGroundVoxScriptPath(string reference)
    {
        return IsBuiltInGroundVoxScriptReference(reference)
            ? BuiltInGroundVoxScriptPath
            : NormalizeAssetPath(reference);
    }

    private static List<HeightmapTileAsset> CreateOrLoadHeightmapTileAssets(
        HeightmapVoxScriptDefinition definition,
        ImportContext context)
    {
        var textureData = LoadHeightmapTextureData(definition, context.Report);
        if (textureData.Pixels == null || textureData.Pixels.Length == 0)
            return new List<HeightmapTileAsset>();

        if (textureData.OutputSize.x != textureData.SourceSize.x ||
            textureData.OutputSize.y != textureData.SourceSize.y)
        {
            context.Report.AddWarning(string.Format(
                CultureInfo.InvariantCulture,
                "Heightmap '{0}' was downsampled from {1}x{2} to {3}x{4}. Increase Heightmap Max Samples for a denser voxel terrain.",
                definition.ImagePath,
                textureData.SourceSize.x,
                textureData.SourceSize.y,
                textureData.OutputSize.x,
                textureData.OutputSize.y));
        }

        var tileAssets = new List<HeightmapTileAsset>();
        for (var tileZ = 0; tileZ < textureData.OutputSize.y; tileZ += definition.TileSize)
        {
            for (var tileX = 0; tileX < textureData.OutputSize.x; tileX += definition.TileSize)
            {
                var tileSpec = new HeightmapTileSpec
                {
                    Origin = new Vector2Int(tileX, tileZ),
                    Size = new Vector2Int(
                        Mathf.Min(definition.TileSize, textureData.OutputSize.x - tileX),
                        Mathf.Min(definition.TileSize, textureData.OutputSize.y - tileZ))
                };

                var dataPath = GetDerivedHeightmapTileAssetPath(
                    context.Options.DependencyDataFolderPath,
                    context,
                    definition,
                    textureData,
                    tileSpec,
                    ".txt");
                var prefabPath = GetDerivedHeightmapTileAssetPath(
                    context.Options.DependencyPrefabFolderPath,
                    context,
                    definition,
                    textureData,
                    tileSpec,
                    ".prefab");

                if (!context.Options.OverwriteExistingDependencies)
                {
                    var existingPrefab = AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath);
                    if (existingPrefab != null)
                    {
                        context.Report.ReusedHeightmapDependencyCount++;
                        tileAssets.Add(new HeightmapTileAsset
                        {
                            Name = Path.GetFileNameWithoutExtension(prefabPath),
                            Prefab = existingPrefab,
                            TileOrigin = tileSpec.Origin,
                            TileSize = tileSpec.Size,
                            VoxelScale = textureData.VoxelScale
                        });
                        continue;
                    }
                }

                try
                {
                    var tileAsset = CreateHeightmapTileAsset(
                        definition,
                        textureData,
                        tileSpec,
                        dataPath,
                        prefabPath,
                        context);
                    if (tileAsset.Prefab != null)
                        tileAssets.Add(tileAsset);
                }
                catch (Exception e)
                {
                    context.Report.AddWarning("Failed to generate heightmap tile '" + prefabPath + "': " + e.Message);
                }
            }
        }

        return tileAssets;
    }

    private static HeightmapTextureData LoadHeightmapTextureData(HeightmapVoxScriptDefinition definition, ImportReport report)
    {
        if (!TryLoadTexturePixels(definition.ImagePath, report, "heightmap", out var pixels, out var sourceSize))
            return new HeightmapTextureData();

        Color32[] grassPixels = null;
        var grassSize = Vector2Int.zero;
        if (!string.IsNullOrWhiteSpace(definition.GrassImagePath) &&
            TryLoadTexturePixels(definition.GrassImagePath, report, "heightmap grass map", out var loadedGrassPixels, out var loadedGrassSize))
        {
            grassPixels = loadedGrassPixels;
            grassSize = loadedGrassSize;
            if (grassSize != sourceSize)
            {
                report.AddWarning(string.Format(
                    CultureInfo.InvariantCulture,
                    "Heightmap grass map '{0}' size {1}x{2} does not match heightmap size {3}x{4}; it will be resampled.",
                    definition.GrassImagePath,
                    grassSize.x,
                    grassSize.y,
                    sourceSize.x,
                    sourceSize.y));
            }
        }

        var outputSize = CalculateHeightmapOutputSize(sourceSize, definition.MaxSamples);
        var voxelScale = CalculateHeightmapVoxelScale(sourceSize, outputSize);
        return new HeightmapTextureData
        {
            Pixels = pixels,
            SourceSize = sourceSize,
            GrassPixels = grassPixels,
            GrassSize = grassSize,
            OutputSize = outputSize,
            VoxelScale = voxelScale,
            EffectiveHeightScale = CalculateHeightmapEffectiveHeightScale(definition.HeightScale, voxelScale)
        };
    }

    private static bool TryLoadTexturePixels(
        string imagePath,
        ImportReport report,
        string label,
        out Color32[] pixels,
        out Vector2Int size)
    {
        pixels = null;
        size = Vector2Int.zero;
        Texture2D texture = null;
        try
        {
            var bytes = File.ReadAllBytes(ToAbsolutePath(imagePath));
            texture = new Texture2D(2, 2, TextureFormat.RGBA32, false, true);
            if (!ImageConversion.LoadImage(texture, bytes, false))
                throw new InvalidOperationException("Unity could not decode the texture.");

            pixels = texture.GetPixels32();
            size = new Vector2Int(texture.width, texture.height);
            return true;
        }
        catch (Exception e)
        {
            report.AddWarning("Failed to load " + label + " texture '" + imagePath + "': " + e.Message);
            return false;
        }
        finally
        {
            if (texture != null)
                Object.DestroyImmediate(texture);
        }
    }

    private static HeightmapTileAsset CreateHeightmapTileAsset(
        HeightmapVoxScriptDefinition definition,
        HeightmapTextureData textureData,
        HeightmapTileSpec tileSpec,
        string dataPath,
        string prefabPath,
        ImportContext context)
    {
        var saveData = CreateHeightmapSaveDataFromPixels(
            textureData.Pixels,
            textureData.SourceSize,
            textureData.GrassPixels,
            textureData.GrassSize,
            textureData.OutputSize,
            tileSpec.Origin,
            tileSpec.Size,
            textureData.EffectiveHeightScale,
            DefaultHeightmapChunkSize);

        EnsureAssetFolder(Path.GetDirectoryName(dataPath));
        EnsureAssetFolder(Path.GetDirectoryName(prefabPath));

        File.WriteAllBytes(ToAbsolutePath(dataPath), SerializeRuntimeVoxelSaveDataV2(saveData));
        AssetDatabase.ImportAsset(dataPath, ImportAssetOptions.ForceUpdate);

        var voxelFile = AssetDatabase.LoadAssetAtPath<TextAsset>(dataPath);
        if (voxelFile == null)
        {
            AssetDatabase.Refresh();
            voxelFile = AssetDatabase.LoadAssetAtPath<TextAsset>(dataPath);
        }

        if (voxelFile == null)
            throw new InvalidOperationException("Generated voxel data did not import: " + dataPath);

        GameObject prefabRoot = null;
        try
        {
            prefabRoot = new GameObject(Path.GetFileNameWithoutExtension(prefabPath));
            if (context.Options.SetRuntimeLayers)
                prefabRoot.layer = GetLayer("Building", prefabRoot.layer);

            var proxy = prefabRoot.AddComponent<VoxelObjectProxy>();
            proxy.voxelFile = voxelFile;
            proxy.originalSolidBlockCount = saveData.solidBlockCount;
            EditorUtility.SetDirty(proxy);
            ConfigureGeneratedVoxelRuntime(prefabRoot, GeneratedVoxelRuntimeKind.HeightmapTerrain, context, saveData);

            var savedPrefab = PrefabUtility.SaveAsPrefabAsset(prefabRoot, prefabPath);
            if (savedPrefab == null)
                throw new InvalidOperationException("Unity did not return a prefab after saving " + prefabPath);

            context.Report.GeneratedHeightmapDependencyCount++;
            return new HeightmapTileAsset
            {
                Name = prefabRoot.name,
                Prefab = savedPrefab,
                TileOrigin = tileSpec.Origin,
                TileSize = tileSpec.Size,
                VoxelScale = textureData.VoxelScale
            };
        }
        finally
        {
            if (prefabRoot != null)
                Object.DestroyImmediate(prefabRoot);
        }
    }

    private static string GetDerivedHeightmapTileAssetPath(
        string rootFolder,
        ImportContext context,
        HeightmapVoxScriptDefinition definition,
        HeightmapTextureData textureData,
        HeightmapTileSpec tileSpec,
        string extension)
    {
        var relativeImagePath = NormalizeAssetPath(Path.ChangeExtension(context.GetTeardownRelativePath(definition.ImagePath), null));
        if (string.IsNullOrWhiteSpace(relativeImagePath))
            relativeImagePath = SanitizeAssetFileName(Path.GetFileNameWithoutExtension(definition.ImagePath));

        var relativeImageFolder = NormalizeAssetPath(Path.GetDirectoryName(relativeImagePath) ?? "");
        var imageName = SanitizeAssetFileName(Path.GetFileName(relativeImagePath));
        var variantFolder = imageName +
                            "_h" + definition.HeightScale.ToString(CultureInfo.InvariantCulture) +
                            "_" + textureData.OutputSize.x.ToString(CultureInfo.InvariantCulture) +
                            "x" + textureData.OutputSize.y.ToString(CultureInfo.InvariantCulture) +
                            "_" + VoxelChunkLayoutVersion;
        if (textureData.VoxelScale > 1.0001f)
        {
            variantFolder +=
                "_vs" + FormatFloatForAssetPath(textureData.VoxelScale) +
                "_vh" + textureData.EffectiveHeightScale.ToString(CultureInfo.InvariantCulture);
        }
        if (!string.IsNullOrWhiteSpace(definition.GrassImagePath))
            variantFolder += "_g" + SanitizeAssetFileName(Path.GetFileNameWithoutExtension(definition.GrassImagePath));
        var parentFolder = CombineAssetPath(
            CombineAssetPath(CombineAssetPath(rootFolder, DerivedHeightmapFolderName), relativeImageFolder),
            variantFolder);
        var fileName = "tile_" +
                       tileSpec.Origin.x.ToString(CultureInfo.InvariantCulture) +
                       "_" +
                       tileSpec.Origin.y.ToString(CultureInfo.InvariantCulture) +
                       "_" +
                       tileSpec.Size.x.ToString(CultureInfo.InvariantCulture) +
                       "x" +
                       tileSpec.Size.y.ToString(CultureInfo.InvariantCulture) +
                       extension;
        return CombineAssetPath(parentFolder, fileName);
    }

    private sealed class HeightmapVoxScriptDefinition
    {
        public string Name;
        public string ScriptPath;
        public string ImagePath;
        public string GrassImagePath;
        public int HeightScale;
        public int TileSize;
        public int MaxSamples;

        public string CacheKey
        {
            get
            {
                return NormalizeAssetPath(ScriptPath) + "::" +
                       NormalizeAssetPath(ImagePath) + "::" +
                       NormalizeAssetPath(GrassImagePath) + "::" +
                       HeightScale.ToString(CultureInfo.InvariantCulture) + "::" +
                       TileSize.ToString(CultureInfo.InvariantCulture) + "::" +
                       MaxSamples.ToString(CultureInfo.InvariantCulture);
            }
        }
    }

    private struct HeightmapTextureData
    {
        public Color32[] Pixels;
        public Vector2Int SourceSize;
        public Color32[] GrassPixels;
        public Vector2Int GrassSize;
        public Vector2Int OutputSize;
        public float VoxelScale;
        public int EffectiveHeightScale;
    }

    private struct HeightmapTileSpec
    {
        public Vector2Int Origin;
        public Vector2Int Size;
    }

    private sealed class HeightmapTileAsset
    {
        public string Name;
        public GameObject Prefab;
        public Vector2Int TileOrigin;
        public Vector2Int TileSize;
        public float VoxelScale;
    }
}
#endif
