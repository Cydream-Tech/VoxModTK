#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Xml.Linq;
using UnityEngine;

// XML element dispatch, containers, nested instances, and prefab-root rebasing.
public partial class TeardownSceneModImporterWindow
{
    private static void BuildElement(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath,
        bool isNestedXmlChild = false)
    {
        // Groups and voxel nesting only change placement. Bodies and props create
        // separate carving domains, even though XmlChildren flattens Unity parenting.
        var previousBody = context.CarvingBody;
        if (element.Name.LocalName == "body" || GetBoolAttribute(element, "prop") == true)
            context.CarvingBody = new object();
        try
        {
            BuildElementContents(element, parent, context, currentXmlPath, isNestedXmlChild);
        }
        finally
        {
            context.CarvingBody = previousBody;
        }
    }

    private static void BuildElementContents(
        XElement element, Transform parent, ImportContext context, string currentXmlPath, bool isNestedXmlChild)
    {
        switch (element.Name.LocalName)
        {
            case "group":
                BuildContainer(element, parent, context, currentXmlPath, "Group", false, isNestedXmlChild);
                break;
            case "body":
                BuildContainer(element, parent, context, currentXmlPath, "Body", true, isNestedXmlChild);
                break;
            case "compound":
                BuildContainer(element, parent, context, currentXmlPath, "Compound", false, isNestedXmlChild);
                break;
            case "vox":
                BuildVox(element, parent, context, currentXmlPath, isNestedXmlChild);
                break;
            case "voxbox":
                BuildVoxBox(element, parent, context, currentXmlPath, isNestedXmlChild);
                break;
            case "voxagon":
                BuildVoxagon(element, parent, context, currentXmlPath);
                break;
            case "voxscript":
                BuildVoxScript(element, parent, context, currentXmlPath);
                break;
            case "instance":
                BuildInstance(element, parent, context, currentXmlPath);
                break;
            case "light":
                BuildLight(element, parent, context);
                break;
            case "spawnpoint":
                BuildSpawnPoint(element, parent, context);
                break;
            case "location":
                BuildLocation(element, parent, context);
                break;
            case "joint":
                BuildJointPlaceholder(element, parent, context, Quaternion.identity, Vector3.zero, Vector3.one, context.Report.JointCount);
                break;
            case "boundary":
            case "environment":
            case "vertex":
            case "water":
                context.Report.AddSkipped(element.Name.LocalName);
                break;
            case "script":
                BuildScriptContainer(element, parent, context, currentXmlPath, isNestedXmlChild);
                break;
            default:
                context.Report.AddSkipped(element.Name.LocalName);
                context.Report.AddWarning("Skipped unsupported XML element: " + element.Name.LocalName);
                break;
        }
    }

    private static void BuildContainer(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath,
        string fallbackName,
        bool isBody,
        bool isNestedXmlChild)
    {
        var name = GetAttribute(element, "name", fallbackName);
        var container = new GameObject(SanitizeObjectName(name));
        container.transform.SetParent(parent, false);
        ApplyXmlTransform(container.transform, element);

        if (context.Options.SetRuntimeLayers)
            container.layer = GetLayer(isBody ? "Item" : "Building", parent.gameObject.layer);

        if (isBody)
            context.Report.BodyCount++;
        else
            context.Report.GroupCount++;

        foreach (var child in element.Elements())
            BuildElement(child, container.transform, context, currentXmlPath, isNestedXmlChild);
    }

    private static void BuildScriptContainer(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath,
        bool isNestedXmlChild)
    {
        if (!IsScriptSceneContainer(element))
        {
            context.Report.AddSkipped(element.Name.LocalName);
            return;
        }

        var container = new GameObject(SanitizeObjectName(GetScriptContainerName(element)));
        container.transform.SetParent(parent, false);
        ApplyXmlTransform(container.transform, element);

        if (context.Options.SetRuntimeLayers)
            container.layer = GetLayer("Building", parent.gameObject.layer);

        foreach (var child in element.Elements())
            BuildElement(child, container.transform, context, currentXmlPath, isNestedXmlChild);
    }

    internal static bool IsScriptSceneContainer(XElement element)
    {
        return element != null && element.Elements().Any(IsSceneChildElement);
    }

    internal static string GetScriptContainerName(XElement element)
    {
        if (element == null)
            return "Script";

        var name = GetAttribute(element, "name", "");
        if (!string.IsNullOrWhiteSpace(name))
            return name;

        var file = NormalizeAssetPath(GetAttribute(element, "file", ""));
        if (!string.IsNullOrWhiteSpace(file))
        {
            var fileName = Path.GetFileNameWithoutExtension(file);
            if (!string.IsNullOrWhiteSpace(fileName))
                return fileName;
        }

        return "Script";
    }

    private static bool IsSceneChildElement(XElement element)
    {
        if (element == null)
            return false;

        switch (element.Name.LocalName)
        {
            case "group":
            case "body":
            case "compound":
            case "vox":
            case "voxbox":
            case "voxagon":
            case "voxscript":
            case "instance":
            case "light":
            case "spawnpoint":
            case "location":
            case "joint":
                return true;
            case "script":
                return IsScriptSceneContainer(element);
            default:
                return false;
        }
    }

    private static void BuildInstance(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath)
    {
        var fileRef = GetAttribute(element, "file", "");
        var xmlPath = context.ResolveXmlPath(fileRef, currentXmlPath);
        var instanceName = GetAttribute(element, "name", Path.GetFileNameWithoutExtension(fileRef));
        if (string.IsNullOrWhiteSpace(instanceName))
            instanceName = "Instance";

        var instance = new GameObject(SanitizeObjectName(instanceName));
        instance.transform.SetParent(parent, false);
        ApplyXmlTransform(instance.transform, element);
        if (context.Options.SetRuntimeLayers)
            instance.layer = GetLayer("Building", parent.gameObject.layer);

        context.Report.InstanceCount++;

        if (string.IsNullOrWhiteSpace(xmlPath) || !File.Exists(ToAbsolutePath(xmlPath)))
        {
            context.Report.AddMissingFile(string.IsNullOrWhiteSpace(xmlPath) ? fileRef : xmlPath);
            return;
        }

        if (context.IsXmlActive(xmlPath))
        {
            context.Report.AddWarning("Skipped recursive Teardown instance: " + xmlPath);
            return;
        }

        context.PushXml(xmlPath);
        try
        {
            var document = LoadXmlDocument(xmlPath);
            var root = document.Root;
            if (root == null)
                return;

            if (root.Name.LocalName != "scene" && root.Name.LocalName != "prefab")
            {
                context.Report.AddWarning("Skipped instance with unsupported XML root '" + root.Name.LocalName + "': " + xmlPath);
                return;
            }

            var children = root.Elements().ToList();
            if (root.Name.LocalName == "prefab" &&
                context.Options.RebasePrefabRoots &&
                TryGetSinglePrefabWrapper(children, out var wrapper))
            {
                var previousBody = context.CarvingBody;
                if (wrapper.Name.LocalName == "body" || GetBoolAttribute(wrapper, "prop") == true)
                    context.CarvingBody = new object();
                try
                {
                    foreach (var child in wrapper.Elements())
                        BuildElement(child, instance.transform, context, xmlPath);
                }
                finally
                {
                    context.CarvingBody = previousBody;
                }
                return;
            }

            foreach (var child in children)
                BuildElement(child, instance.transform, context, xmlPath);
        }
        finally
        {
            context.PopXml(xmlPath);
        }
    }

    private static Transform CreateNestedXmlParent(
        Transform parent,
        ImportContext context,
        Quaternion parentSourceRotation,
        Vector3 parentPivotOffsetVoxelUnits,
        Vector3 parentLocalScale)
    {
        var nestedParent = new GameObject("XmlChildren");
        var targetParent = parent.parent == null ? parent : parent.parent;
        nestedParent.transform.SetParent(targetParent, false);

        var parentLocalRotation = parent.localRotation;
        nestedParent.transform.localPosition =
            parent.localPosition +
            parentLocalRotation * Vector3.Scale(parentPivotOffsetVoxelUnits, parentLocalScale);
        nestedParent.transform.localRotation = parentLocalRotation * Quaternion.Inverse(parentSourceRotation);
        nestedParent.transform.localScale = Vector3.one;

        if (context.Options.SetRuntimeLayers)
            nestedParent.layer = GetLayer("Building", parent.gameObject.layer);

        return nestedParent.transform;
    }

    private static bool TryGetSinglePrefabWrapper(List<XElement> children, out XElement wrapper)
    {
        wrapper = null;
        if (children == null || children.Count != 1)
            return false;

        var candidate = children[0];
        if (candidate.Name.LocalName != "group" && candidate.Name.LocalName != "body")
            return false;

        wrapper = candidate;
        return true;
    }

    internal static bool IsSupportedSceneImportRoot(XElement rootElement)
    {
        if (rootElement == null)
            return false;

        var rootName = rootElement.Name.LocalName;
        return rootName == "scene" || rootName == "prefab";
    }

    internal static List<XElement> GetSceneImportRootChildren(XElement rootElement, bool rebasePrefabRoots)
    {
        if (rootElement == null)
            return new List<XElement>();

        var children = rootElement.Elements().ToList();
        if (rootElement.Name.LocalName == "prefab" &&
            rebasePrefabRoots &&
            TryGetSinglePrefabWrapper(children, out var wrapper))
        {
            return wrapper.Elements().ToList();
        }

        return children;
    }
}
#endif
