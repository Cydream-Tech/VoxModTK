#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Xml.Linq;
using UnityEditor;
using UnityEngine;
using VoxelPlayground.ModRuntime;

// Discovering XML/vox dependencies and converting source vox assets.
public partial class TeardownSceneModImporterWindow
{
    private static void ConvertVoxDependencies(ImportContext context)
    {
        if (!context.Options.ConvertVoxDependencies)
            return;

        var voxFiles = context.Graph.VoxFiles
            .Where(path => File.Exists(ToAbsolutePath(path)))
            .OrderBy(path => path, StringComparer.OrdinalIgnoreCase)
            .ToList();

        for (var i = 0; i < voxFiles.Count; i++)
        {
            var voxAssetPath = voxFiles[i];
            var prefabPath = context.GetConvertedPrefabPath(voxAssetPath);
            if (!context.Options.OverwriteExistingDependencies &&
                AssetDatabase.LoadAssetAtPath<GameObject>(prefabPath) != null)
            {
                context.Report.ReusedVoxelDependencyCount++;
                continue;
            }

            var relativePath = context.GetTeardownRelativePath(voxAssetPath);
            var relativeFolder = NormalizeAssetPath(Path.GetDirectoryName(relativePath) ?? "");
            var dataFolder = string.IsNullOrWhiteSpace(relativeFolder)
                ? context.Options.DependencyDataFolderPath
                : CombineAssetPath(context.Options.DependencyDataFolderPath, relativeFolder);
            var prefabFolder = string.IsNullOrWhiteSpace(relativeFolder)
                ? context.Options.DependencyPrefabFolderPath
                : CombineAssetPath(context.Options.DependencyPrefabFolderPath, relativeFolder);

            EnsureAssetFolder(dataFolder);
            EnsureAssetFolder(prefabFolder);

            EditorUtility.DisplayProgressBar(
                "Importing Teardown Scene",
                "Converting " + voxAssetPath,
                voxFiles.Count == 0 ? 1f : (float)i / voxFiles.Count);

            try
            {
                var conversionStartedUtc = DateTime.UtcNow.AddSeconds(-1);
                ConverterSceneVoxToPrefab.ConvertInModTK(ConvertType.Scene, voxAssetPath, dataFolder, prefabFolder);
                context.Report.ConvertedVoxelDependencyCount++;
                if (context.Options.RemapTeardownMaterialIds)
                    RemapConvertedVoxDependencyMaterials(context, prefabPath, dataFolder, conversionStartedUtc);
            }
            catch (Exception e)
            {
                context.Report.AddWarning("Failed to convert vox dependency '" + voxAssetPath + "': " + e.Message);
            }
        }
    }

    private static DependencyGraph DiscoverDependencies(
        string xmlAssetPath,
        string teardownModRootPath,
        string teardownBuiltInRootPath,
        ImportReport report)
    {
        var graph = new DependencyGraph(teardownModRootPath);
        var pending = new Queue<string>();
        pending.Enqueue(xmlAssetPath);

        while (pending.Count > 0)
        {
            var currentXmlPath = NormalizeAssetPath(pending.Dequeue());
            if (!graph.XmlFiles.Add(currentXmlPath))
                continue;

            if (!File.Exists(ToAbsolutePath(currentXmlPath)))
            {
                report.AddMissingFile(currentXmlPath);
                continue;
            }

            XDocument document;
            try
            {
                document = LoadXmlDocument(currentXmlPath);
            }
            catch (Exception e)
            {
                report.AddWarning("Failed to parse XML dependency '" + currentXmlPath + "': " + e.Message);
                continue;
            }

            var root = document.Root;
            if (root == null)
                continue;

            foreach (var element in root.Descendants())
            {
                if (element.Name.LocalName == "instance")
                {
                    var fileRef = GetAttribute(element, "file", "");
                    var xmlPath = ResolveAssetReference(fileRef, currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, ".xml", xmlAssetPath);
                    if (string.IsNullOrWhiteSpace(xmlPath))
                        continue;

                    if (File.Exists(ToAbsolutePath(xmlPath)))
                        pending.Enqueue(xmlPath);
                    else
                        report.AddMissingFile(xmlPath);
                }
                else if (element.Name.LocalName == "vox")
                {
                    var fileRef = GetAttribute(element, "file", "");
                    var voxPath = ResolveAssetReference(fileRef, currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, ".vox", xmlAssetPath);
                    if (!string.IsNullOrWhiteSpace(voxPath))
                        graph.VoxFiles.Add(voxPath);
                    if (!string.IsNullOrWhiteSpace(voxPath) && !File.Exists(ToAbsolutePath(voxPath)))
                        report.AddMissingFile(voxPath);
                }
                else if (element.Name.LocalName == "voxbox")
                {
                    var fileRef = GetAttribute(element, "brush", "");
                    if (IsTeardownHoleBrushReference(fileRef) || ShouldGenerateSolidVoxBox(fileRef))
                        continue;

                    var voxPath = ResolveAssetReference(fileRef, currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, ".vox", xmlAssetPath);
                    if (!string.IsNullOrWhiteSpace(voxPath))
                        graph.VoxFiles.Add(voxPath);
                    if (!string.IsNullOrWhiteSpace(voxPath) && !File.Exists(ToAbsolutePath(voxPath)))
                        report.AddMissingFile(voxPath);
                }
                else if (element.Name.LocalName == "voxscript")
                {
                    AddVoxScriptParameterDependencies(element, currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, graph, report);
                }
            }
        }

        return graph;
    }

    private static void AddVoxScriptParameterDependencies(
        XElement element,
        string currentXmlPath,
        string teardownModRootPath,
        string teardownBuiltInRootPath,
        DependencyGraph graph,
        ImportReport report)
    {
        var parameters = element.Elements().FirstOrDefault(child => child.Name.LocalName == "parameters");
        if (parameters == null)
            return;

        AddVoxParameterDependency(parameters, "type", currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, graph, report);
        AddVoxParameterDependency(parameters, "corner", currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, graph, report);
        AddVoxParameterDependency(parameters, "outside", currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, graph, report);
        AddVoxParameterDependency(parameters, "inside", currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, graph, report);
        AddVoxParameterDependency(parameters, "glass", currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, graph, report);
        AddVoxParameterDependency(parameters, "hole", currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, graph, report);
    }

    private static void AddVoxParameterDependency(
        XElement parameters,
        string attributeName,
        string currentXmlPath,
        string teardownModRootPath,
        string teardownBuiltInRootPath,
        DependencyGraph graph,
        ImportReport report)
    {
        var fileRef = GetAttribute(parameters, attributeName, "");
        if (string.IsNullOrWhiteSpace(fileRef))
            return;

        var voxPath = ResolveAssetReference(fileRef, currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, ".vox");
        if (!string.IsNullOrWhiteSpace(voxPath))
            graph.VoxFiles.Add(voxPath);
        if (!string.IsNullOrWhiteSpace(voxPath) && !File.Exists(ToAbsolutePath(voxPath)))
            report.AddMissingFile(voxPath);
    }

    private sealed class DependencyGraph
    {
        public readonly string TeardownModRootPath;
        public readonly HashSet<string> XmlFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        public readonly HashSet<string> VoxFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        public DependencyGraph(string teardownModRootPath)
        {
            TeardownModRootPath = NormalizeAssetPath(teardownModRootPath);
        }
    }
}
#endif
