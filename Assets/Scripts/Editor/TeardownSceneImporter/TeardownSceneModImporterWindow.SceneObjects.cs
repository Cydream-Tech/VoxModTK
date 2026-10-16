#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Xml.Linq;
using UnityEngine;
using Object = UnityEngine.Object;

// Voxel and voxscript instances, lights, spawn points, and locations.
public partial class TeardownSceneModImporterWindow
{
    private static void BuildVox(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath,
        bool isNestedXmlChild)
    {
        // "name" labels the scene instance; only "object" selects a model in the .vox file.
        var explicitObjectName = GetAttribute(element, "object", "");
        var objectName = string.IsNullOrWhiteSpace(explicitObjectName) ? "Vox" : explicitObjectName;
        var displayObjectName = GetAttribute(element, "name", "");
        if (string.IsNullOrWhiteSpace(displayObjectName))
            displayObjectName = objectName;
        var sourceFile = GetAttribute(element, "file", "");
        var sourceObject = context.ResolveSourceObject(sourceFile, currentXmlPath, objectName);

        var paletteHoles = context.ResolvePaletteHoleMask(sourceFile, currentXmlPath, sourceObject);
        var isPureHole = !paletteHoles.HasSolidVoxels;
        var instance = isPureHole
            ? new GameObject(SanitizeObjectName(displayObjectName))
            : CreateSourceInstance(sourceObject, displayObjectName, sourceFile, context);
        var voxelBounds = GetVoxelBounds(sourceObject, context);
        var sourceRotation = sourceObject == null ? Quaternion.identity : sourceObject.transform.localRotation;
        var sourceScale = ResolveSourceScale(sourceObject == null ? Vector3.one : sourceObject.transform.localScale, context.Options.ElementScaleOrDefault());
        var runtimeKind = InferTeardownVoxelRuntimeKind(element);

        instance.transform.SetParent(parent, false);
        var pivotOffset = ApplyVoxXmlTransform(instance.transform, element, sourceRotation, sourceScale, voxelBounds, isNestedXmlChild);
        var elementLocalScale = instance.transform.localScale;

        if (context.Options.SetRuntimeLayers)
            instance.layer = GetLayer("Item", instance.layer);
        if (paletteHoles.Voxels.Count > 0)
        {
            context.Report.PaletteHoleShapeCount++;
            context.Report.PaletteHoleVoxelCount += paletteHoles.Voxels.Count;
            context.SceneHoles.Add(new SceneHole(instance.transform, context.CarvingBody, paletteHoles.Voxels));
        }
        var hasVoxelRuntime = sourceObject != null && !isPureHole;
        if (hasVoxelRuntime)
            ConfigureGeneratedVoxelRuntime(instance, runtimeKind, context, StripPaletteHoleVoxels(instance, paletteHoles, context));

        context.Report.VoxCount++;
        BuildVoxChildren(element, instance.transform, context, currentXmlPath, sourceRotation, pivotOffset, elementLocalScale, runtimeKind, hasVoxelRuntime);
    }

    private static void BuildVoxBox(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath,
        bool isNestedXmlChild)
    {
        if (IsTeardownHoleBrushReference(GetAttribute(element, "brush", "")))
        {
            BuildHoleVoxBox(element, parent, context, currentXmlPath, isNestedXmlChild);
            return;
        }

        var explicitObjectName = GetAttribute(element, "object", "");
        var displayObjectName = GetAttribute(element, "name", "");
        var objectName = string.IsNullOrWhiteSpace(explicitObjectName) ? "VoxBox" : explicitObjectName;
        if (string.IsNullOrWhiteSpace(displayObjectName))
            displayObjectName = objectName;
        var sourceFile = GetAttribute(element, "brush", "");
        var requestedSize = MaxVector3Int(Vector3Int.one, ParseVector3Int(GetAttribute(element, "size", "1 1 1"), Vector3Int.one));
        var brushOffset = ParseVector3Int(GetAttribute(element, "offset", "0"), Vector3Int.zero);
        var brushOverride = CreateVoxBoxBrushOverride(element, sourceFile);
        var shouldGenerateSolidBox = ShouldGenerateSolidVoxBox(sourceFile);
        var sourceObject = shouldGenerateSolidBox
            ? context.ResolveProceduralVoxelObject(CreateSolidBoxDefinition(element, displayObjectName, requestedSize))
            : context.ResolveVoxBoxSourceObject(sourceFile, currentXmlPath, objectName, requestedSize, brushOffset, brushOverride);

        var instance = CreateSourceInstance(sourceObject, displayObjectName, sourceFile, context);
        var sourceRotation = instance.transform.localRotation;
        var sourceScale = ResolveSourceScale(instance.transform.localScale, context.Options.ElementScaleOrDefault());
        var requestedSizeVoxels = new Vector3(requestedSize.x, requestedSize.y, requestedSize.z);
        var runtimeKind = InferTeardownVoxelRuntimeKind(element);

        instance.transform.SetParent(parent, false);
        var pivotOffset = ApplyVoxBoxXmlTransform(
            instance.transform,
            element,
            sourceRotation,
            sourceScale,
            requestedSizeVoxels,
            context.Options.ElementScaleOrDefault());
        var elementLocalScale = instance.transform.localScale;

        if (context.Options.SetRuntimeLayers)
            instance.layer = GetLayer("Item", instance.layer);
        if (sourceObject != null)
            ConfigureGeneratedVoxelRuntime(instance, runtimeKind, context, null);

        context.Report.VoxBoxCount++;
        BuildVoxChildren(element, instance.transform, context, currentXmlPath, sourceRotation, pivotOffset, elementLocalScale, runtimeKind, sourceObject != null);
    }

    private static void BuildVoxScript(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath)
    {
        if (context.Options.GenerateHeightmapVoxscripts &&
            TryGetHeightmapVoxScriptDefinition(element, context, currentXmlPath, out var definition))
        {
            BuildHeightmapVoxScript(element, parent, context, currentXmlPath, definition);
            return;
        }

        if (TryGetProceduralVoxScriptDefinition(element, currentXmlPath, context, out var proceduralDefinition))
        {
            BuildProceduralVoxScript(element, parent, context, currentXmlPath, proceduralDefinition);
            return;
        }

        BuildUnsupportedVoxScriptContainer(element, parent, context, currentXmlPath);
    }

    private static void BuildHeightmapVoxScript(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath,
        HeightmapVoxScriptDefinition definition)
    {
        var tileAssets = context.ResolveHeightmapTileAssets(definition);
        if (tileAssets.Count == 0)
        {
            context.Report.AddSkipped(element.Name.LocalName);
            context.Report.AddWarning("Skipped heightmap voxscript because no tiles were generated: " + definition.ImagePath);
            return;
        }

        var container = new GameObject(SanitizeObjectName(definition.Name));
        container.transform.SetParent(parent, false);
        ApplyXmlTransform(container.transform, element);
        if (context.Options.SetRuntimeLayers)
            container.layer = GetLayer("Building", parent.gameObject.layer);

        var elementScale = context.Options.ElementScaleOrDefault();
        foreach (var tileAsset in tileAssets)
        {
            var instance = Object.Instantiate(tileAsset.Prefab);
            instance.name = tileAsset.Name;
            instance.transform.SetParent(container.transform, false);
            var voxelScale = elementScale * Mathf.Max(0.001f, tileAsset.VoxelScale);
            instance.transform.localPosition = GetHeightmapTileLocalPosition(tileAsset.TileOrigin, tileAsset.TileSize, voxelScale);
            instance.transform.localRotation = Quaternion.identity;
            instance.transform.localScale = Vector3.one * voxelScale;

            if (context.Options.SetRuntimeLayers)
                instance.layer = GetLayer("Building", instance.layer);
            ConfigureGeneratedVoxelRuntime(instance, GeneratedVoxelRuntimeKind.HeightmapTerrain, context, null);
        }

        context.Report.HeightmapVoxScriptCount++;
        context.Report.HeightmapTileInstanceCount += tileAssets.Count;

        BuildVoxScriptChildren(element, container.transform, context, currentXmlPath);
    }

    private static void BuildProceduralVoxScript(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath,
        ProceduralVoxelDefinition definition)
    {
        var sourceObject = context.ResolveProceduralVoxelObject(definition);
        var instance = CreateSourceInstance(sourceObject, definition.Name, GetAttribute(element, "file", ""), context);
        var sourceRotation = instance.transform.localRotation;
        var sourceScale = ResolveSourceScale(instance.transform.localScale, context.Options.ElementScaleOrDefault());
        var runtimeKind = InferTeardownVoxelRuntimeKind(element);

        instance.transform.SetParent(parent, false);
        var pivotOffset = ApplyVoxBoxXmlTransform(
            instance.transform,
            element,
            sourceRotation,
            sourceScale,
            definition.Size,
            context.Options.ElementScaleOrDefault());
        var elementLocalScale = instance.transform.localScale;

        if (context.Options.SetRuntimeLayers)
            instance.layer = GetLayer("Item", instance.layer);
        if (sourceObject != null)
            ConfigureGeneratedVoxelRuntime(instance, runtimeKind, context, null);

        context.Report.VoxCount++;
        BuildVoxChildren(element, instance.transform, context, currentXmlPath, sourceRotation, pivotOffset, elementLocalScale, runtimeKind, sourceObject != null);
    }

    private static void BuildVoxagon(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath)
    {
        if (!TryCreateVoxagonDefinition(element, context, out var definition, out var localOffsetMeters))
        {
            context.Report.AddSkipped(element.Name.LocalName);
            BuildUnsupportedVoxScriptContainer(element, parent, context, currentXmlPath);
            return;
        }

        var containerName = GetAttribute(element, "name", definition.Name);
        var container = new GameObject(SanitizeObjectName(containerName));
        container.transform.SetParent(parent, false);
        ApplyXmlTransform(container.transform, element);
        if (context.Options.SetRuntimeLayers)
            container.layer = GetLayer("Building", parent.gameObject.layer);

        var sourceObject = context.ResolveProceduralVoxelObject(definition);
        var instance = CreateSourceInstance(sourceObject, definition.Name, GetAttribute(element, "brush", ""), context);
        instance.transform.SetParent(container.transform, false);
        instance.transform.localPosition = TeardownToUnityDirection(localOffsetMeters);
        instance.transform.localRotation = Quaternion.identity;
        instance.transform.localScale = Vector3.one * context.Options.ElementScaleOrDefault();
        if (context.Options.SetRuntimeLayers)
            instance.layer = GetLayer("Item", instance.layer);
        var runtimeKind = InferTeardownVoxelRuntimeKind(element);
        if (sourceObject != null)
            ConfigureGeneratedVoxelRuntime(instance, runtimeKind, context, null);
        BuildDirectJointAttachments(element, instance.transform, context, Quaternion.identity, Vector3.zero, instance.transform.localScale, runtimeKind, sourceObject != null);

        context.Report.VoxagonCount++;

        foreach (var child in element.Elements())
        {
            if (child.Name.LocalName == "vertex" ||
                child.Name.LocalName == "joint" ||
                child.Name.LocalName == "parameters")
                continue;

            BuildElement(child, container.transform, context, currentXmlPath);
        }
    }

    private static void BuildUnsupportedVoxScriptContainer(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath)
    {
        context.Report.AddSkipped(element.Name.LocalName);

        var scriptRef = GetAttribute(element, "file", "voxscript");
        var container = new GameObject(SanitizeObjectName(Path.GetFileNameWithoutExtension(scriptRef)));
        container.transform.SetParent(parent, false);
        ApplyXmlTransform(container.transform, element);
        if (context.Options.SetRuntimeLayers)
            container.layer = GetLayer("Building", parent.gameObject.layer);

        BuildVoxScriptChildren(element, container.transform, context, currentXmlPath);
    }

    private static void BuildVoxScriptChildren(
        XElement element,
        Transform parent,
        ImportContext context,
        string currentXmlPath)
    {
        foreach (var child in element.Elements())
        {
            if (child.Name.LocalName == "parameters")
                continue;

            BuildElement(child, parent, context, currentXmlPath);
        }
    }

    private static void BuildVoxChildren(
        XElement element,
        Transform instanceTransform,
        ImportContext context,
        string currentXmlPath,
        Quaternion sourceRotation,
        PivotOffsetInfo pivotOffset,
        Vector3 elementLocalScale,
        GeneratedVoxelRuntimeKind runtimeKind,
        bool hasVoxelRuntime)
    {
        BuildDirectJointAttachments(
            element,
            instanceTransform,
            context,
            sourceRotation,
            pivotOffset.ElementLocalVoxelUnits,
            elementLocalScale,
            runtimeKind,
            hasVoxelRuntime);

        Transform nestedXmlParent = null;
        foreach (var child in element.Elements())
        {
            if (child.Name.LocalName == "joint" || child.Name.LocalName == "parameters")
                continue;

            if (nestedXmlParent == null)
                nestedXmlParent = CreateNestedXmlParent(
                    instanceTransform,
                    context,
                    sourceRotation,
                    pivotOffset.ElementLocalVoxelUnits,
                    elementLocalScale);

            BuildElement(child, nestedXmlParent, context, currentXmlPath, true);
        }
    }

    private static GameObject CreateSourceInstance(
        GameObject sourceObject,
        string objectName,
        string sourceFile,
        ImportContext context,
        bool reportMissing = true)
    {
        GameObject instance;
        if (sourceObject == null)
        {
            instance = new GameObject("MISSING_" + SanitizeObjectName(objectName));
            if (reportMissing)
                context.Report.AddMissingObject(string.IsNullOrEmpty(sourceFile) ? objectName : sourceFile + "::" + objectName);
        }
        else
        {
            instance = Object.Instantiate(sourceObject);
            instance.name = SanitizeObjectName(GetDisplayObjectName(sourceObject, objectName));
        }

        return instance;
    }

    private static string GetDisplayObjectName(GameObject sourceObject, string objectName)
    {
        if (!string.IsNullOrWhiteSpace(objectName) && objectName != "Vox" && objectName != "VoxBox")
            return objectName;

        return sourceObject == null ? objectName : sourceObject.name;
    }

    private static void BuildLight(XElement element, Transform parent, ImportContext context)
    {
        var lightObject = new GameObject(SanitizeObjectName(GetAttribute(element, "name", "Light")));
        lightObject.transform.SetParent(parent, false);
        ApplyXmlTransform(lightObject.transform, element);

        var light = lightObject.AddComponent<Light>();
        light.type = LightType.Point;
        light.color = ParseColor(GetAttribute(element, "color", "1 1 1"));

        var size = ParseScale(GetAttribute(element, "size", GetAttribute(element, "scale", "5")));
        light.range = Mathf.Max(0.1f, Mathf.Max(size.x, Mathf.Max(size.y, size.z)) * 5f);
        light.intensity = Mathf.Max(1f, Mathf.Max(light.color.r, Mathf.Max(light.color.g, light.color.b)));

        context.Report.LightCount++;
    }

    private static void BuildSpawnPoint(XElement element, Transform parent, ImportContext context)
    {
        var spawnObject = new GameObject("ArrowSpawnPoint");
        spawnObject.transform.SetParent(parent, false);
        ApplyXmlTransform(spawnObject.transform, element);

        if (context.Options.SetRuntimeLayers)
            spawnObject.layer = parent.gameObject.layer;

        if (context.SpawnPoint == null)
            context.SpawnPoint = spawnObject.transform;

        context.Report.SpawnPointCount++;
    }

    private static void BuildLocation(XElement element, Transform parent, ImportContext context)
    {
        var name = GetAttribute(element, "name", "Location");
        var locationObject = new GameObject(SanitizeObjectName(name));
        locationObject.transform.SetParent(parent, false);
        ApplyXmlTransform(locationObject.transform, element);

        if (context.Options.SetRuntimeLayers)
            locationObject.layer = parent.gameObject.layer;

        var tags = GetAttribute(element, "tags", "");
        if (context.SpawnPoint == null &&
            (name.IndexOf("spawn", StringComparison.OrdinalIgnoreCase) >= 0 ||
             tags.IndexOf("spawn", StringComparison.OrdinalIgnoreCase) >= 0))
        {
            context.SpawnPoint = locationObject.transform;
            context.Report.SpawnPointCount++;
        }
    }
}
#endif
