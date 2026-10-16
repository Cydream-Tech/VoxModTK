#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Xml.Linq;
using UnityEditor;
using UnityEngine;
using VoxelPlayground.Level;
using VoxelPlayground.Mod;

// Import orchestration, option validation, scene prefab saving, and manifest updates.
public partial class TeardownSceneModImporterWindow
{
    public static ImportReport ImportXmlScene(string xmlAssetPath, ImportOptions options)
    {
        xmlAssetPath = NormalizeAssetPath(xmlAssetPath);
        if (!IsXmlAssetPath(xmlAssetPath))
            throw new ArgumentException("Expected a Unity XML asset path.", nameof(xmlAssetPath));

        options = PrepareOptions(xmlAssetPath, options);
        ValidateOptions(options);

        var modRoot = FindModRoot(xmlAssetPath);
        if (string.IsNullOrWhiteSpace(modRoot))
            throw new InvalidOperationException("Could not find a mod root for " + xmlAssetPath);

        if (!options.OverwriteExistingPrefab)
            options.OutputPrefabPath = AssetDatabase.GenerateUniqueAssetPath(options.OutputPrefabPath);

        EnsureAssetFolder(Path.GetDirectoryName(options.OutputPrefabPath));
        EnsureAssetFolder(options.DependencyDataFolderPath);
        EnsureAssetFolder(options.DependencyPrefabFolderPath);

        var report = new ImportReport
        {
            XmlPath = xmlAssetPath,
            OutputPrefabPath = options.OutputPrefabPath,
            ModRootPath = modRoot,
            TeardownModRootPath = options.TeardownModRootPath,
            TeardownBuiltInRootPath = options.TeardownBuiltInRootPath
        };

        var graph = DiscoverDependencies(xmlAssetPath, options.TeardownModRootPath, options.TeardownBuiltInRootPath, report);
        report.XmlDependencyCount = graph.XmlFiles.Count;
        report.VoxDependencyCount = graph.VoxFiles.Count;

        var context = new ImportContext(xmlAssetPath, modRoot, options, graph, report);
        ConvertVoxDependencies(context);

        AssetDatabase.Refresh();

        var document = LoadXmlDocument(xmlAssetPath);
        var rootElement = document.Root;
        if (!IsSupportedSceneImportRoot(rootElement))
            throw new InvalidOperationException("XML root must be <scene> or <prefab> for scene import: " + xmlAssetPath);

        var sceneName = string.IsNullOrWhiteSpace(options.SceneName)
            ? Path.GetFileNameWithoutExtension(xmlAssetPath)
            : options.SceneName.Trim();

        GameObject root = null;
        try
        {
            root = new GameObject(sceneName);
            if (options.SetRuntimeLayers)
                root.layer = GetLayer("Building", root.layer);

            var voxelScene = root.AddComponent<VoxelScene>();
            var importedRoot = new GameObject("RootTransform");
            importedRoot.transform.SetParent(root.transform, false);
            if (options.SetRuntimeLayers)
                importedRoot.layer = GetLayer("Building", importedRoot.layer);

            context.PushXml(xmlAssetPath);
            try
            {
                foreach (var child in GetSceneImportRootChildren(rootElement, options.RebasePrefabRoots))
                    BuildElement(child, importedRoot.transform, context, xmlAssetPath);
            }
            finally
            {
                context.PopXml(xmlAssetPath);
            }

            ApplySceneHoles(context);
            ConfigureVoxelScene(voxelScene, importedRoot.transform, context.SpawnPoint);

            var prefab = PrefabUtility.SaveAsPrefabAsset(root, options.OutputPrefabPath);
            if (prefab == null)
                throw new InvalidOperationException("Unity did not return a prefab after saving " + options.OutputPrefabPath);

            report.OutputPrefabPath = options.OutputPrefabPath;

            if (options.UpdateManifest)
            {
                UpsertManifestScene(modRoot, sceneName, prefab);
                report.ManifestUpdated = true;
            }

            EditorUtility.SetDirty(prefab);
            AssetDatabase.SaveAssets();
            AssetDatabase.Refresh();
            EditorGUIUtility.PingObject(prefab);
        }
        finally
        {
            if (root != null)
                DestroyImmediate(root);
            EditorUtility.ClearProgressBar();
        }

        Debug.Log(report.ToLogString());
        foreach (var warning in report.Warnings)
            Debug.LogWarning(warning);
        foreach (var missing in report.MissingFiles)
            Debug.LogWarning("Missing Teardown import file: " + missing);
        foreach (var missing in report.MissingObjects)
            Debug.LogWarning("Missing converted vox object: " + missing);

        return report;
    }

    private static void ConfigureVoxelScene(VoxelScene voxelScene, Transform associatedVoxelDataTrans, Transform spawnPoint)
    {
        var so = new SerializedObject(voxelScene);
        SetSerializedObject(so, "associatedVoxelDataTrans", associatedVoxelDataTrans);
        if (spawnPoint != null)
            SetSerializedObject(so, "spawnPoint", spawnPoint.gameObject);
        so.ApplyModifiedPropertiesWithoutUndo();
    }

    private static void UpsertManifestScene(string modRoot, string sceneName, GameObject prefab)
    {
        var manifest = LoadManifest(modRoot);
        if (manifest == null)
            throw new InvalidOperationException("Mod manifest not found under " + modRoot);

        var so = new SerializedObject(manifest);
        var scenes = so.FindProperty("Scenes");
        if (scenes == null || !scenes.isArray)
            throw new InvalidOperationException("Manifest Scenes array not found in " + AssetDatabase.GetAssetPath(manifest));

        var index = -1;
        for (var i = 0; i < scenes.arraySize; i++)
        {
            if (scenes.GetArrayElementAtIndex(i).FindPropertyRelative("name")?.stringValue == sceneName)
                index = i;
        }

        var created = index < 0;
        if (created)
        {
            scenes.InsertArrayElementAtIndex(scenes.arraySize);
            index = scenes.arraySize - 1;
        }

        var scene = scenes.GetArrayElementAtIndex(index);
        scene.FindPropertyRelative("name").stringValue = sceneName;
        scene.FindPropertyRelative("prefab").objectReferenceValue = prefab;

        var icon = scene.FindPropertyRelative("icon");
        if (icon != null && created)
            icon.objectReferenceValue = null;

        so.ApplyModifiedPropertiesWithoutUndo();
        EditorUtility.SetDirty(manifest);
    }

    private static ModManifestV2 LoadManifest(string modRoot)
    {
        var direct = AssetDatabase.LoadAssetAtPath<ModManifestV2>(CombineAssetPath(modRoot, "manifest.asset"));
        if (direct != null)
            return direct;

        var guid = AssetDatabase.FindAssets("t:ModManifestV2", new[] { modRoot }).FirstOrDefault();
        return string.IsNullOrWhiteSpace(guid)
            ? null
            : AssetDatabase.LoadAssetAtPath<ModManifestV2>(AssetDatabase.GUIDToAssetPath(guid));
    }

    private static ImportOptions PrepareOptions(string xmlAssetPath, ImportOptions options)
    {
        options = options ?? new ImportOptions();
        options.OutputPrefabPath = string.IsNullOrWhiteSpace(options.OutputPrefabPath)
            ? GetDefaultOutputPrefabPath(xmlAssetPath)
            : NormalizeAssetPath(options.OutputPrefabPath);
        options.TeardownModRootPath = string.IsNullOrWhiteSpace(options.TeardownModRootPath)
            ? InferTeardownModRoot(xmlAssetPath, FindModRoot(xmlAssetPath))
            : NormalizeAssetPath(options.TeardownModRootPath);
        options.TeardownBuiltInRootPath = string.IsNullOrWhiteSpace(options.TeardownBuiltInRootPath)
            ? NormalizeAssetPath(DefaultTeardownBuiltInRootPath)
            : NormalizeAssetPath(options.TeardownBuiltInRootPath);
        options.DependencyDataFolderPath = string.IsNullOrWhiteSpace(options.DependencyDataFolderPath)
            ? GetDefaultDependencyDataFolderPath(xmlAssetPath)
            : NormalizeAssetPath(options.DependencyDataFolderPath);
        options.DependencyPrefabFolderPath = string.IsNullOrWhiteSpace(options.DependencyPrefabFolderPath)
            ? GetDefaultDependencyPrefabFolderPath(xmlAssetPath)
            : NormalizeAssetPath(options.DependencyPrefabFolderPath);
        options.ElementScale = options.ElementScaleOrDefault();
        options.BrushVoxBoxVoxelSize = options.BrushVoxBoxVoxelSizeOrDefault();
        options.HeightmapMaxSamples = Mathf.Max(1, options.HeightmapMaxSamples);
        return options;
    }

    private static ImportOptions CreateDefaultOptions(string xmlAssetPath)
    {
        return PrepareOptions(xmlAssetPath, new ImportOptions());
    }

    private static void ValidateOptions(ImportOptions options)
    {
        if (!options.OutputPrefabPath.StartsWith("Assets/", StringComparison.Ordinal) ||
            !options.OutputPrefabPath.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Output path must be a prefab path under Assets.");

        if (!options.DependencyDataFolderPath.StartsWith("Assets/", StringComparison.Ordinal) ||
            !options.DependencyPrefabFolderPath.StartsWith("Assets/", StringComparison.Ordinal))
            throw new InvalidOperationException("Dependency folders must be under Assets.");

        if (!options.TeardownModRootPath.StartsWith("Assets/", StringComparison.Ordinal))
            throw new InvalidOperationException("Teardown MOD root must be under Assets.");
    }
}
#endif
