#if UNITY_EDITOR
using System;
using System.Linq;
using System.Runtime.CompilerServices;
using UnityEditor;
using UnityEngine;

[assembly: InternalsVisibleTo("VoxModTK.Editor.Tests")]

// Window UI and menus. Feature implementations are in TeardownSceneImporter/.
public partial class TeardownSceneModImporterWindow : EditorWindow
{
    private const string SampleXmlPath = "Assets/Mod/com.random.minecraft-village/source/Minecraft Village/MinecraftVillageSandbox.xml";

    [SerializeField] private TextAsset xmlAsset;
    [SerializeField] private string outputPrefabPath = "";
    [SerializeField] private string teardownModRootPath = "";
    [SerializeField] private string teardownBuiltInRootPath = DefaultTeardownBuiltInRootPath;
    [SerializeField] private string dependencyDataFolderPath = "";
    [SerializeField] private string dependencyPrefabFolderPath = "";
    [SerializeField] private bool updateManifest = true;
    [SerializeField] private bool convertVoxDependencies = true;
    [SerializeField] private bool remapTeardownMaterialIds = true;
    [SerializeField] private bool generateHeightmapVoxscripts = true;
    [SerializeField] private bool overwriteExistingPrefab = true;
    [SerializeField] private bool overwriteExistingDependencies = true;
    [SerializeField] private bool setRuntimeLayers = true;
    [SerializeField] private bool rebasePrefabRoots = true;
    [SerializeField] private float elementScale = DefaultElementScale;
    [SerializeField] private float brushVoxBoxVoxelSize = DefaultBrushVoxBoxVoxelSize;
    [SerializeField] private int heightmapMaxSamples = DefaultHeightmapMaxSamples;

    private Vector2 scrollPosition;

    private ImportReport lastReport;

    [MenuItem("Vox Mod Tools/Teardown Scene Mod Importer", priority = 105)]
    public static void ShowWindow()
    {
        var window = GetWindow<TeardownSceneModImporterWindow>("Teardown Scene Importer");
        window.minSize = new Vector2(520, 380);
        window.TryUseSelection();
    }

    [MenuItem("Assets/Create/VoxelPlayground/Import Teardown Scene Mod", true)]
    private static bool ValidateImportSelectedXml()
    {
        return Selection.objects
            .Select(AssetDatabase.GetAssetPath)
            .Any(IsXmlAssetPath);
    }

    [MenuItem("Assets/Create/VoxelPlayground/Import Teardown Scene Mod")]
    private static void ImportSelectedXml()
    {
        foreach (var path in Selection.objects.Select(AssetDatabase.GetAssetPath).Where(IsXmlAssetPath))
            ImportXmlScene(path, CreateDefaultOptions(path));
    }

    // [MenuItem("Vox Mod Tools/Teardown Scene Mod Importer/Import Minecraft Village Sandbox")]
    // public static void ImportMinecraftVillageSandboxSample()
    // {
    //     var options = CreateDefaultOptions(SampleXmlPath);
    //     options.OverwriteExistingDependencies = true;
    //     ImportXmlScene(SampleXmlPath, options);
    // }

    private void OnEnable()
    {
        if (xmlAsset == null)
            TryUseSelection();
        else
            RefreshDefaultPaths(AssetDatabase.GetAssetPath(xmlAsset), false);
    }

    private void OnSelectionChange()
    {
        if (TryUseSelection())
            Repaint();
    }

    private void OnGUI()
    {
        EditorGUILayout.LabelField("Teardown Scene Mod Importer", EditorStyles.boldLabel);
        EditorGUILayout.Space();

        EditorGUI.BeginChangeCheck();
        xmlAsset = (TextAsset)EditorGUILayout.ObjectField("Scene XML", xmlAsset, typeof(TextAsset), false);
        if (EditorGUI.EndChangeCheck())
        {
            var path = xmlAsset == null ? "" : AssetDatabase.GetAssetPath(xmlAsset);
            RefreshDefaultPaths(path, true);
        }

        using (new EditorGUI.DisabledScope(xmlAsset == null))
        {
            EditorGUILayout.BeginHorizontal();
            outputPrefabPath = EditorGUILayout.TextField("Output Prefab", outputPrefabPath);
            if (GUILayout.Button("Default", GUILayout.Width(72)))
                outputPrefabPath = GetDefaultOutputPrefabPath(AssetDatabase.GetAssetPath(xmlAsset));
            EditorGUILayout.EndHorizontal();

            EditorGUILayout.BeginHorizontal();
            teardownModRootPath = EditorGUILayout.TextField("Teardown MOD Root", teardownModRootPath);
            if (GUILayout.Button("Default", GUILayout.Width(72)))
                teardownModRootPath = InferTeardownModRoot(AssetDatabase.GetAssetPath(xmlAsset), FindModRoot(AssetDatabase.GetAssetPath(xmlAsset)));
            EditorGUILayout.EndHorizontal();

            EditorGUILayout.BeginHorizontal();
            teardownBuiltInRootPath = EditorGUILayout.TextField("Teardown Built-in Root", teardownBuiltInRootPath);
            if (GUILayout.Button("Default", GUILayout.Width(72)))
                teardownBuiltInRootPath = DefaultTeardownBuiltInRootPath;
            EditorGUILayout.EndHorizontal();

            dependencyDataFolderPath = EditorGUILayout.TextField("Dependency Data Folder", dependencyDataFolderPath);
            dependencyPrefabFolderPath = EditorGUILayout.TextField("Dependency Prefab Folder", dependencyPrefabFolderPath);
        }

        updateManifest = EditorGUILayout.Toggle("Update Manifest Scenes", updateManifest);
        convertVoxDependencies = EditorGUILayout.Toggle("Convert Vox Dependencies", convertVoxDependencies);
        using (new EditorGUI.DisabledScope(!convertVoxDependencies))
            remapTeardownMaterialIds = EditorGUILayout.Toggle("Remap Teardown Materials", remapTeardownMaterialIds);
        generateHeightmapVoxscripts = EditorGUILayout.Toggle("Generate Heightmap Voxscripts", generateHeightmapVoxscripts);
        using (new EditorGUI.DisabledScope(!generateHeightmapVoxscripts))
            heightmapMaxSamples = EditorGUILayout.IntField("Heightmap Max Samples", Mathf.Max(1, heightmapMaxSamples));
        overwriteExistingPrefab = EditorGUILayout.Toggle("Overwrite Scene Prefab", overwriteExistingPrefab);
        overwriteExistingDependencies = EditorGUILayout.Toggle("Rebuild Vox/VoxBox Dependencies", overwriteExistingDependencies);
        setRuntimeLayers = EditorGUILayout.Toggle("Set Runtime Layers", setRuntimeLayers);
        rebasePrefabRoots = EditorGUILayout.Toggle("Rebase Prefab Roots", rebasePrefabRoots);
        elementScale = EditorGUILayout.FloatField("Element Scale", elementScale);
        brushVoxBoxVoxelSize = EditorGUILayout.FloatField("Brush VoxBox Voxel Size", brushVoxBoxVoxelSize);

        EditorGUILayout.Space();

        var xmlPath = xmlAsset == null ? "" : AssetDatabase.GetAssetPath(xmlAsset);
        var canImport = IsXmlAssetPath(xmlPath) && !string.IsNullOrWhiteSpace(outputPrefabPath);
        using (new EditorGUI.DisabledScope(!canImport))
        {
            if (GUILayout.Button("Import Teardown Scene", GUILayout.Height(32)))
            {
                lastReport = ImportXmlScene(xmlPath, new ImportOptions
                {
                    OutputPrefabPath = outputPrefabPath,
                    TeardownModRootPath = teardownModRootPath,
                    TeardownBuiltInRootPath = teardownBuiltInRootPath,
                    DependencyDataFolderPath = dependencyDataFolderPath,
                    DependencyPrefabFolderPath = dependencyPrefabFolderPath,
                    UpdateManifest = updateManifest,
                    ConvertVoxDependencies = convertVoxDependencies,
                    RemapTeardownMaterialIds = remapTeardownMaterialIds,
                    GenerateHeightmapVoxscripts = generateHeightmapVoxscripts,
                    OverwriteExistingPrefab = overwriteExistingPrefab,
                    OverwriteExistingDependencies = overwriteExistingDependencies,
                    SetRuntimeLayers = setRuntimeLayers,
                    RebasePrefabRoots = rebasePrefabRoots,
                    ElementScale = Mathf.Max(0.001f, elementScale),
                    BrushVoxBoxVoxelSize = Mathf.Max(0.001f, brushVoxBoxVoxelSize),
                    HeightmapMaxSamples = Mathf.Max(1, heightmapMaxSamples)
                });
            }
        }

        if (!canImport)
            EditorGUILayout.HelpBox("Select a Teardown scene XML asset under Assets and choose an output prefab path.", MessageType.Info);

        DrawReport();
    }

    private bool TryUseSelection()
    {
        var selectedPath = Selection.objects
            .Select(AssetDatabase.GetAssetPath)
            .FirstOrDefault(IsXmlAssetPath);

        if (string.IsNullOrWhiteSpace(selectedPath))
            return false;

        var selectedXml = AssetDatabase.LoadAssetAtPath<TextAsset>(selectedPath);
        if (selectedXml == null)
            return false;

        xmlAsset = selectedXml;
        RefreshDefaultPaths(selectedPath, true);
        return true;
    }

    private void RefreshDefaultPaths(string xmlPath, bool overwriteFields)
    {
        if (!IsXmlAssetPath(xmlPath))
            return;

        if (overwriteFields || string.IsNullOrWhiteSpace(outputPrefabPath))
            outputPrefabPath = GetDefaultOutputPrefabPath(xmlPath);

        var modRoot = FindModRoot(xmlPath);
        if (overwriteFields || string.IsNullOrWhiteSpace(teardownModRootPath))
            teardownModRootPath = InferTeardownModRoot(xmlPath, modRoot);
        if (string.IsNullOrWhiteSpace(teardownBuiltInRootPath))
            teardownBuiltInRootPath = DefaultTeardownBuiltInRootPath;
        if (overwriteFields || string.IsNullOrWhiteSpace(dependencyDataFolderPath))
            dependencyDataFolderPath = GetDefaultDependencyDataFolderPath(xmlPath);
        if (overwriteFields || string.IsNullOrWhiteSpace(dependencyPrefabFolderPath))
            dependencyPrefabFolderPath = GetDefaultDependencyPrefabFolderPath(xmlPath);
    }

    private void DrawReport()
    {
        if (lastReport == null)
            return;

        EditorGUILayout.Space();
        EditorGUILayout.LabelField("Last Import", EditorStyles.boldLabel);
        scrollPosition = EditorGUILayout.BeginScrollView(scrollPosition, GUILayout.MinHeight(100));
        EditorGUILayout.SelectableLabel(lastReport.ToLogString(), EditorStyles.wordWrappedLabel);
        foreach (var warning in lastReport.Warnings)
            EditorGUILayout.HelpBox(warning, MessageType.Warning);
        foreach (var missing in lastReport.MissingFiles)
            EditorGUILayout.HelpBox("Missing file: " + missing, MessageType.Warning);
        foreach (var missing in lastReport.MissingObjects)
            EditorGUILayout.HelpBox("Missing source object: " + missing, MessageType.Warning);
        EditorGUILayout.EndScrollView();
    }
}
#endif
