#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Linq;
using System.Xml.Linq;
using UnityEditor;
using UnityEngine;
using VoxelPlayground.Entity;
using VoxelPlayground.Mod;
using Object = UnityEngine.Object;

// Joint discovery, placeholders, attachment points, and connection setup.
public partial class TeardownSceneModImporterWindow
{
    private const float DefaultAttachmentPointScale = 0.5f;
    private const string DefaultJointDataPath = "Assets/ScriptableObjects/Joint/BuildingJoint5.asset";
    private const int AttachmentDirectionCount = 12;

    private static void BuildDirectJointAttachments(
        XElement element,
        Transform instanceTransform,
        ImportContext context,
        Quaternion sourceRotation,
        Vector3 elementLocalPivotOffsetVoxelUnits,
        Vector3 elementLocalScale,
        GeneratedVoxelRuntimeKind runtimeKind,
        bool hasVoxelRuntime)
    {
        var attachmentPoints = new List<Component>();
        var jointIndex = 0;
        foreach (var joint in EnumerateDirectJointDefinitions(element))
        {
            if (runtimeKind == GeneratedVoxelRuntimeKind.SceneWeakConnected && hasVoxelRuntime)
            {
                var attachmentPoint = CreateAttachmentPoint(
                    joint,
                    instanceTransform,
                    context,
                    sourceRotation,
                    elementLocalPivotOffsetVoxelUnits,
                    elementLocalScale,
                    jointIndex);
                if (attachmentPoint != null)
                    attachmentPoints.Add(attachmentPoint);
            }
            else
            {
                BuildJointPlaceholder(
                    joint,
                    instanceTransform,
                    context,
                    sourceRotation,
                    elementLocalPivotOffsetVoxelUnits,
                    elementLocalScale,
                    jointIndex);
            }

            jointIndex++;
        }

        if (attachmentPoints.Count > 0)
            ConfigureWeakConnectedAttachmentPoints(
                instanceTransform.gameObject,
                attachmentPoints,
                LoadDefaultJointData(),
                context.Report);
    }

    private static AttachmentPoint CreateAttachmentPoint(
        XElement jointElement,
        Transform parent,
        ImportContext context,
        Quaternion parentSourceRotation,
        Vector3 parentPivotOffsetVoxelUnits,
        Vector3 parentLocalScale,
        int index)
    {
        var attachmentObject = new GameObject(GetAttachmentPointName(jointElement, parent, index));
        attachmentObject.transform.SetParent(parent, false);

        var sourceFrameRotation = Quaternion.Inverse(parentSourceRotation);
        attachmentObject.transform.localPosition =
            Vector3.Scale(sourceFrameRotation * ParseTeardownPosition(jointElement, "pos", Vector3.zero), InverseScale(parentLocalScale)) +
            parentPivotOffsetVoxelUnits;
        attachmentObject.transform.localRotation = sourceFrameRotation * ParseTeardownRotation(jointElement, "rot");
        attachmentObject.transform.localScale = Vector3.one * DefaultAttachmentPointScale;

        if (context.Options.SetRuntimeLayers)
            attachmentObject.layer = GetLayer("Attachable", 18);

        var attachmentPoint = attachmentObject.AddComponent<AttachmentPoint>();
        var boxCollider = attachmentObject.AddComponent<BoxCollider>();
        boxCollider.isTrigger = true;
        boxCollider.size = Vector3.one;
        boxCollider.center = Vector3.zero;

        var so = new SerializedObject(attachmentPoint);
        SetSerializedBool(so, "activeSearch", true);
        SetSerializedBool(so, "showGiz", true);
        var dirs = so.FindProperty("enabledDirs");
        if (dirs != null && dirs.isArray)
        {
            dirs.arraySize = AttachmentDirectionCount;
            for (var i = 0; i < dirs.arraySize; i++)
                dirs.GetArrayElementAtIndex(i).boolValue = true;
        }

        so.ApplyModifiedPropertiesWithoutUndo();
        EditorUtility.SetDirty(boxCollider);
        EditorUtility.SetDirty(attachmentObject.transform);
        EditorUtility.SetDirty(attachmentObject);

        context.Report.JointCount++;
        return attachmentPoint;
    }

    private static string GetAttachmentPointName(XElement jointElement, Transform parent, int index)
    {
        var name = GetAttribute(jointElement, "name", "");
        if (string.IsNullOrWhiteSpace(name))
            name = GetAttribute(jointElement, "tags", "");
        if (string.IsNullOrWhiteSpace(name))
            name = parent == null ? "Joint" : parent.name;

        return "AttachmentPoint " + SanitizeObjectName(name) + " " + index;
    }

    private static void BuildJointPlaceholder(
        XElement jointElement,
        Transform parent,
        ImportContext context,
        Quaternion parentSourceRotation,
        Vector3 parentPivotOffsetVoxelUnits,
        Vector3 parentLocalScale,
        int index)
    {
        var jointObject = new GameObject("Joint " + index);
        jointObject.transform.SetParent(parent, false);

        var sourceFrameRotation = Quaternion.Inverse(parentSourceRotation);
        jointObject.transform.localPosition =
            Vector3.Scale(sourceFrameRotation * ParseTeardownPosition(jointElement, "pos", Vector3.zero), InverseScale(parentLocalScale)) +
            parentPivotOffsetVoxelUnits;
        jointObject.transform.localRotation = sourceFrameRotation * ParseTeardownRotation(jointElement, "rot");
        jointObject.transform.localScale = Vector3.one * context.Options.ElementScaleOrDefault();

        context.Report.JointCount++;
    }

    internal static void ConfigureWeakConnectedAttachmentPoints(
        GameObject target,
        IReadOnlyList<Component> attachmentPoints,
        Object jointData,
        ImportReport report)
    {
        if (target == null)
            return;

        report = report ?? new ImportReport();
        var entity = FindRuntimeComponent(target, "EntityDestructibleItem", report);
        if (entity == null)
        {
            report.AddWarning("Cannot configure Teardown joint attachments on '" + target.name + "' because it has no EntityDestructibleItem.");
            return;
        }

        ConfigureEntityAttachmentPoints(entity, attachmentPoints, jointData);
    }

    private static void ConfigureEntityAttachmentPoints(
        Component entity,
        IReadOnlyList<Component> attachmentPoints,
        Object jointData)
    {
        if (entity == null)
            return;

        var validAttachmentPoints = attachmentPoints == null
            ? new List<Component>()
            : attachmentPoints.Where(point => point != null).ToList();

        var so = new SerializedObject(entity);
        var attachPoints = so.FindProperty("attachObj.attachPoints");
        if (attachPoints != null && attachPoints.isArray)
        {
            attachPoints.arraySize = validAttachmentPoints.Count;
            for (var i = 0; i < validAttachmentPoints.Count; i++)
                attachPoints.GetArrayElementAtIndex(i).objectReferenceValue = validAttachmentPoints[i];
        }

        SetSerializedObject(so, "attachObj.attachmentHelper.jointData", jointData);
        SetSerializedObject(so, "jointData", jointData);
        SetSerializedObject(so, "JointData", jointData);
        SetSerializedBool(so, "showAttachmentPointGizmos", validAttachmentPoints.Count > 0);
        so.ApplyModifiedPropertiesWithoutUndo();
        EditorUtility.SetDirty(entity);

        foreach (var attachmentPoint in validAttachmentPoints)
        {
            var pointSo = new SerializedObject(attachmentPoint);
            SetSerializedObject(pointSo, "entityAttachmentItem", entity);
            SetSerializedBool(pointSo, "activeSearch", true);
            SetSerializedBool(pointSo, "showGiz", true);
            pointSo.ApplyModifiedPropertiesWithoutUndo();
            EditorUtility.SetDirty(attachmentPoint);
        }
    }

    private static bool HasDirectJointDefinition(XElement element)
    {
        if (element == null)
            return false;

        foreach (var child in element.Elements())
        {
            if (child.Name.LocalName == "joint")
                return true;

            if (child.Name.LocalName == "parameters" &&
                child.Elements().Any(grandchild => grandchild.Name.LocalName == "joint"))
                return true;
        }

        return false;
    }

    private static IEnumerable<XElement> EnumerateDirectJointDefinitions(XElement element)
    {
        if (element == null)
            yield break;

        foreach (var child in element.Elements())
        {
            if (child.Name.LocalName == "joint")
            {
                yield return child;
                continue;
            }

            if (child.Name.LocalName != "parameters")
                continue;

            foreach (var joint in child.Elements().Where(grandchild => grandchild.Name.LocalName == "joint"))
                yield return joint;
        }
    }

    private static JointInfoData LoadDefaultJointData()
    {
        return AssetDatabase.LoadAssetAtPath<JointInfoData>(DefaultJointDataPath);
    }
}
#endif
