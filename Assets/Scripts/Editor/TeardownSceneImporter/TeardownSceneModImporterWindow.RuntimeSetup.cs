#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Linq;
using System.Xml.Linq;
using UnityEditor;
using UnityEngine;
using VoxelPlayground.Mod;
using Object = UnityEngine.Object;

// Runtime components, rigidbodies, voxel proxies, layers, and unyielding areas.
public partial class TeardownSceneModImporterWindow
{
    private const int VoxelProxyTypeSceneStatic = 0;
    private const int VoxelProxyTypeSceneDynamic = 1;
    private const int VoxelProxyTypeSceneStrongConnected = 2;
    private const int VoxelProxyTypeSceneWeakConnected = 3;
    private const float GeneratedRuntimeMass = 1f;
    private const string UnyieldingAreaName = "UnyieldingArea";
    private const float UnyieldingAreaHorizontalPadding = 2f;
    private const float UnyieldingAreaHeight = 2f;

    private static readonly Dictionary<string, Type> RuntimeMonoBehaviourTypeByName = new Dictionary<string, Type>(StringComparer.Ordinal);
    private static readonly HashSet<string> MissingRuntimeMonoBehaviourWarnings = new HashSet<string>(StringComparer.Ordinal);

    internal static GeneratedVoxelRuntimeKind InferTeardownVoxelRuntimeKind(XElement element)
    {
        if (element == null)
            return GeneratedVoxelRuntimeKind.SceneStrongConnected;

        if (HasTeardownTagInSelfOrAncestors(element, "unbreakable"))
            return GeneratedVoxelRuntimeKind.SceneStatic;

        if (HasDirectJointDefinition(element))
            return GeneratedVoxelRuntimeKind.SceneWeakConnected;

        if (GetBoolAttribute(element, "prop") == true || IsInsideDynamicTeardownBody(element))
            return GeneratedVoxelRuntimeKind.SceneDynamic;

        return GeneratedVoxelRuntimeKind.SceneStrongConnected;
    }

    private static void ConfigureGeneratedVoxelRuntime(
        GameObject target,
        GeneratedVoxelRuntimeKind kind,
        ImportContext context,
        VoxelVolumeSaveDataV2Surrogate saveData)
    {
        if (target != null && target.GetComponent<VoxelObjectProxy>() != null)
            context.HoleTargets[target] = new HoleTarget(target, context.CarvingBody, kind);
        ConfigureGeneratedVoxelRuntime(
            target,
            kind,
            context.Options.SetRuntimeLayers,
            context.Report,
            saveData);
    }

    internal static void ConfigureGeneratedVoxelRuntime(
        GameObject target,
        GeneratedVoxelRuntimeKind kind,
        bool setRuntimeLayers,
        ImportReport report,
        VoxelVolumeSaveDataV2Surrogate saveData)
    {
        if (target == null)
            return;

        report = report ?? new ImportReport();

        if (setRuntimeLayers)
            target.layer = GetLayer(IsStaticVoxelRuntimeKind(kind) ? "Building" : "Item", target.layer);

        var proxy = target.GetComponent<VoxelObjectProxy>();
        if (proxy != null)
        {
            SetVoxelProxyType(
                proxy,
                GetVoxelProxyTypeForRuntimeKind(kind));
            EditorUtility.SetDirty(proxy);
        }

        ConfigureRigidbodyProxy(
            target,
            GeneratedRuntimeMass,
            true,
            IsStaticVoxelRuntimeKind(kind),
            report);

        if (IsStaticVoxelRuntimeKind(kind))
        {
            RemoveRuntimeComponent(target, "EntityBuildingElement", report);
            RemoveRuntimeComponent(target, "EntityDestructibleItem", report);
            RemoveUnyieldingArea(target);
            EnsureRuntimeComponent(target, "EntityBuilding", report);
        }
        else if (kind == GeneratedVoxelRuntimeKind.SceneDynamic)
        {
            RemoveRuntimeComponent(target, "EntityBuildingElement", report);
            RemoveRuntimeComponent(target, "EntityDestructibleItem", report);
            RemoveUnyieldingArea(target);
            EnsureRuntimeComponent(target, "EntityBuilding", report);
        }
        else if (kind == GeneratedVoxelRuntimeKind.SceneStrongConnected ||
                 kind == GeneratedVoxelRuntimeKind.SceneWeakConnected)
        {
            RemoveRuntimeComponent(target, "EntityBuilding", report);
            RemoveRuntimeComponent(target, "EntityBuildingElement", report);
            EnsureRuntimeComponent(target, "EntityDestructibleItem", report);
            if (UsesUnyieldingArea(kind))
                AddOrUpdateUnyieldingArea(target, saveData, report);
            else
                RemoveUnyieldingArea(target);
        }
        else
        {
            RemoveRuntimeComponent(target, "EntityBuilding", report);
            RemoveRuntimeComponent(target, "EntityDestructibleItem", report);
            EnsureRuntimeComponent(target, "EntityBuildingElement", report);
            if (UsesUnyieldingArea(kind))
                AddOrUpdateUnyieldingArea(target, saveData, report);
            else
                RemoveUnyieldingArea(target);
        }

        EditorUtility.SetDirty(target);
    }

    private static bool IsStaticVoxelRuntimeKind(GeneratedVoxelRuntimeKind kind)
    {
        return kind == GeneratedVoxelRuntimeKind.HeightmapTerrain ||
               kind == GeneratedVoxelRuntimeKind.SceneStatic;
    }

    private static bool UsesUnyieldingArea(GeneratedVoxelRuntimeKind kind)
    {
        return kind == GeneratedVoxelRuntimeKind.ProceduralBuildingElement ||
               kind == GeneratedVoxelRuntimeKind.SceneStrongConnected;
    }

    private static int GetVoxelProxyTypeForRuntimeKind(GeneratedVoxelRuntimeKind kind)
    {
        switch (kind)
        {
            case GeneratedVoxelRuntimeKind.HeightmapTerrain:
            case GeneratedVoxelRuntimeKind.SceneStatic:
                return VoxelProxyTypeSceneStatic;
            case GeneratedVoxelRuntimeKind.SceneDynamic:
                return VoxelProxyTypeSceneDynamic;
            case GeneratedVoxelRuntimeKind.ProceduralBuildingElement:
            case GeneratedVoxelRuntimeKind.SceneStrongConnected:
                return VoxelProxyTypeSceneStrongConnected;
            case GeneratedVoxelRuntimeKind.SceneWeakConnected:
                return VoxelProxyTypeSceneWeakConnected;
            default:
                return VoxelProxyTypeSceneStrongConnected;
        }
    }

    private static void ConfigureRigidbodyProxy(
        GameObject target,
        float mass,
        bool useGravity,
        bool isKinematic,
        ImportReport report)
    {
        var component = EnsureRuntimeComponent(target, "RigidbodyProxy", report);
        if (component == null)
            return;

        var so = new SerializedObject(component);
        SetSerializedFloat(so, "mass", Mathf.Max(0.001f, mass));
        SetSerializedBool(so, "useGravity", useGravity);
        SetSerializedBool(so, "isKinematic", isKinematic);
        so.ApplyModifiedPropertiesWithoutUndo();
        EditorUtility.SetDirty(component);
    }

    private static Component EnsureRuntimeComponent(GameObject target, string typeName, ImportReport report)
    {
        if (target == null || string.IsNullOrWhiteSpace(typeName))
            return null;

        var type = FindRuntimeMonoBehaviourType(typeName, report);
        if (type == null)
            return null;

        var existing = target.GetComponents<Component>()
            .FirstOrDefault(component => component != null && type.IsAssignableFrom(component.GetType()));
        if (existing != null)
            return existing;

        try
        {
            var component = target.AddComponent(type);
            EditorUtility.SetDirty(component);
            return component;
        }
        catch (Exception e)
        {
            report.AddWarning("Failed to add runtime component '" + typeName + "' to '" + target.name + "': " + e.Message);
            return null;
        }
    }

    private static Component FindRuntimeComponent(GameObject target, string typeName, ImportReport report)
    {
        if (target == null || string.IsNullOrWhiteSpace(typeName))
            return null;

        var type = FindRuntimeMonoBehaviourType(typeName, report);
        if (type == null)
            return null;

        return target.GetComponents<Component>()
            .FirstOrDefault(component => component != null && type.IsAssignableFrom(component.GetType()));
    }

    private static void RemoveRuntimeComponent(GameObject target, string typeName, ImportReport report)
    {
        if (target == null || string.IsNullOrWhiteSpace(typeName))
            return;

        var type = FindRuntimeMonoBehaviourType(typeName, report);
        if (type == null)
            return;

        foreach (var component in target.GetComponents<Component>()
                     .Where(component => component != null && type.IsAssignableFrom(component.GetType()))
                     .ToArray())
        {
            Object.DestroyImmediate(component);
        }
    }

    private static Type FindRuntimeMonoBehaviourType(string typeName, ImportReport report)
    {
        if (RuntimeMonoBehaviourTypeByName.TryGetValue(typeName, out var cachedType))
            return cachedType;

        var type = TypeCache.GetTypesDerivedFrom<MonoBehaviour>()
            .FirstOrDefault(candidate =>
                !candidate.IsAbstract &&
                !candidate.IsGenericTypeDefinition &&
                string.Equals(candidate.Name, typeName, StringComparison.Ordinal));
        RuntimeMonoBehaviourTypeByName[typeName] = type;

        if (type == null && MissingRuntimeMonoBehaviourWarnings.Add(typeName))
            report.AddWarning("Could not find loaded runtime component type '" + typeName + "'.");

        return type;
    }

    private static void SetVoxelProxyType(VoxelObjectProxy proxy, int proxyType)
    {
        var so = new SerializedObject(proxy);
        var prop = so.FindProperty("proxyType");
        if (prop != null)
        {
            if (prop.propertyType == SerializedPropertyType.Enum)
                prop.enumValueIndex = proxyType;
            else
                prop.intValue = proxyType;
        }
        so.ApplyModifiedPropertiesWithoutUndo();
    }

    private static void AddOrUpdateUnyieldingArea(
        GameObject target,
        VoxelVolumeSaveDataV2Surrogate saveData,
        ImportReport report)
    {
        if (!TryResolveUnyieldingAreaPose(target, saveData, out var localPosition, out var colliderSize))
            colliderSize = new Vector3(10f, UnyieldingAreaHeight, 10f);

        var areaTransform = target.transform.Find(UnyieldingAreaName);
        GameObject areaObject;
        if (areaTransform == null)
        {
            areaObject = new GameObject(UnyieldingAreaName);
            areaObject.transform.SetParent(target.transform, false);
        }
        else
        {
            areaObject = areaTransform.gameObject;
        }

        areaObject.layer = 0;
        areaObject.tag = "Untagged";
        areaObject.transform.localPosition = localPosition;
        areaObject.transform.localRotation = Quaternion.identity;
        areaObject.transform.localScale = Vector3.one;

        EnsureRuntimeComponent(areaObject, UnyieldingAreaName, report);

        var collider = areaObject.GetComponent<BoxCollider>();
        if (collider == null)
            collider = areaObject.AddComponent<BoxCollider>();
        collider.isTrigger = false;
        collider.center = Vector3.zero;
        collider.size = colliderSize;

        EditorUtility.SetDirty(collider);
        EditorUtility.SetDirty(areaObject.transform);
        EditorUtility.SetDirty(areaObject);
    }

    private static void RemoveUnyieldingArea(GameObject target)
    {
        var areaTransform = target == null ? null : target.transform.Find(UnyieldingAreaName);
        if (areaTransform != null)
            Object.DestroyImmediate(areaTransform.gameObject);
    }

    private static bool TryResolveUnyieldingAreaPose(
        GameObject target,
        VoxelVolumeSaveDataV2Surrogate saveData,
        out Vector3 localPosition,
        out Vector3 colliderSize)
    {
        if (TryGetBottomLayerFootprint(target, saveData, out var footprint))
        {
            localPosition = new Vector3(footprint.CenterX, footprint.BottomY, footprint.CenterZ);
            colliderSize = new Vector3(
                Mathf.Max(1f, footprint.SizeX + UnyieldingAreaHorizontalPadding),
                UnyieldingAreaHeight,
                Mathf.Max(1f, footprint.SizeZ + UnyieldingAreaHorizontalPadding));
            return true;
        }

        localPosition = Vector3.zero;
        colliderSize = Vector3.zero;
        return false;
    }

    private static bool IsInsideDynamicTeardownBody(XElement element)
    {
        return element != null &&
               element.Ancestors()
                   .Any(ancestor => ancestor.Name.LocalName == "body" &&
                                    GetBoolAttribute(ancestor, "dynamic") == true);
    }

    private static int GetLayer(string layerName, int fallback)
    {
        var layer = LayerMask.NameToLayer(layerName);
        return layer >= 0 ? layer : fallback;
    }

    private static void SetSerializedObject(SerializedObject so, string propertyPath, Object value)
    {
        var prop = so.FindProperty(propertyPath);
        if (prop != null)
            prop.objectReferenceValue = value;
    }

    private static void SetSerializedBool(SerializedObject so, string propertyPath, bool value)
    {
        var prop = so.FindProperty(propertyPath);
        if (prop != null)
            prop.boolValue = value;
    }

    private static void SetSerializedFloat(SerializedObject so, string propertyPath, float value)
    {
        var prop = so.FindProperty(propertyPath);
        if (prop != null)
            prop.floatValue = value;
    }

    internal enum GeneratedVoxelRuntimeKind
    {
        HeightmapTerrain,
        ProceduralBuildingElement,
        SceneStatic,
        SceneDynamic,
        SceneStrongConnected,
        SceneWeakConnected
    }
}
#endif
