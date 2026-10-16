#if UNITY_EDITOR
using System;
using System.Xml.Linq;
using UnityEngine;

// Coordinate conversion, pivot/origin offsets, and object placement scale.
public partial class TeardownSceneModImporterWindow
{
    private static Vector3 AbsRoundedAxis(Vector3 value)
    {
        return new Vector3(
            Mathf.Abs(Mathf.Round(value.x)),
            Mathf.Abs(Mathf.Round(value.y)),
            Mathf.Abs(Mathf.Round(value.z)));
    }

    private static PivotOffsetInfo GetTeardownToVoxelOriginOffset(
        VoxelBoundsInfo voxelBounds,
        Quaternion xmlRotation,
        Quaternion sourceRotation,
        Vector3 scale,
        bool isNestedXmlChild)
    {
        var localRotation = xmlRotation * sourceRotation;
        // The .vox scene rotation defines the model's authored orientation. Find its
        // bottom centre in that frame, then rotate that pivot with the XML placement.
        // Rotating the raw model's bottom instead misplaces models stored on their side.
        var sourcePivot = GetRotatedTeardownToVoxelOriginOffsetVoxelUnits(voxelBounds, sourceRotation);
        var localOffsetVoxelUnits = Quaternion.Inverse(sourceRotation) * sourcePivot;
        return new PivotOffsetInfo(
            localRotation * Vector3.Scale(localOffsetVoxelUnits, scale),
            localOffsetVoxelUnits);
    }

    private static bool IsIdentityRotation(Quaternion rotation)
    {
        return Mathf.Abs(Quaternion.Dot(rotation, Quaternion.identity)) > 0.9999f;
    }

    private static Vector3 GetRotatedTeardownToVoxelOriginOffsetVoxelUnits(VoxelBoundsInfo voxelBounds, Quaternion rotation)
    {
        if (!voxelBounds.HasVolumeSize)
            return Vector3.zero;

        var occupiedMin = voxelBounds.HasOccupiedBounds ? voxelBounds.OccupiedMin : Vector3Int.zero;
        var size = (Vector3)voxelBounds.PlacementSize;
        // Voxel points are cell centres; the exterior faces lie half a voxel away.
        var centre = rotation * ((Vector3)occupiedMin + (size - Vector3.one) * 0.5f);
        var halfSize = size * 0.5f;
        var rotatedHalfHeight = Mathf.Abs((rotation * Vector3.right).y) * halfSize.x +
                                Mathf.Abs((rotation * Vector3.up).y) * halfSize.y +
                                Mathf.Abs((rotation * Vector3.forward).y) * halfSize.z;
        return new Vector3(centre.x, centre.y - rotatedHalfHeight, centre.z);
    }

    private static Vector3 ResolveSourceScale(Vector3 sourceScale, float fallbackScale)
    {
        if (sourceScale.x > 0.0001f && sourceScale.y > 0.0001f && sourceScale.z > 0.0001f &&
            !Approximately(sourceScale, Vector3.one))
            return sourceScale;

        return Vector3.one * fallbackScale;
    }

    private static Vector3 GetSourcePlacementSize(VoxelBoundsInfo voxelBounds)
    {
        if (!voxelBounds.HasVolumeSize)
            return Vector3.one;

        var placement = voxelBounds.PlacementSize;
        return new Vector3(
            Mathf.Max(1, placement.x),
            Mathf.Max(1, placement.y),
            Mathf.Max(1, placement.z));
    }

    private static void ApplyXmlTransform(
        Transform transform,
        XElement element,
        float scaleMultiplier = 1f,
        float positionMultiplier = 1f)
    {
        transform.localPosition = ParseTeardownPosition(element, "pos", Vector3.zero) * positionMultiplier;
        transform.localRotation = ParseTeardownRotation(element, "rot");
        transform.localScale = ParseScale(GetAttribute(element, "scale", "1")) * scaleMultiplier;
    }

    private static PivotOffsetInfo ApplyVoxXmlTransform(
        Transform transform,
        XElement element,
        Quaternion sourceRotation,
        Vector3 sourceScale,
        VoxelBoundsInfo voxelBounds,
        bool isNestedXmlChild)
    {
        var xmlPosition = ParseTeardownPosition(element, "pos", Vector3.zero);
        var xmlRotation = ParseTeardownRotation(element, "rot");
        var localRotation = xmlRotation * sourceRotation;
        var localScale = Vector3.Scale(ParseScale(GetAttribute(element, "scale", "1")), sourceScale);

        var pivotOffset = GetTeardownToVoxelOriginOffset(voxelBounds, xmlRotation, sourceRotation, localScale, isNestedXmlChild);
        transform.localPosition = xmlPosition - pivotOffset.WorldUnits;
        transform.localRotation = localRotation;
        transform.localScale = localScale;
        return pivotOffset;
    }

    private static PivotOffsetInfo ApplyVoxBoxXmlTransform(
        Transform transform,
        XElement element,
        Quaternion sourceRotation,
        Vector3 sourceScale,
        Vector3 requestedSizeVoxels,
        float elementScale)
    {
        var xmlPosition = ParseTeardownPosition(element, "pos", Vector3.zero);
        var xmlRotation = ParseTeardownRotation(element, "rot");
        var localRotation = xmlRotation * sourceRotation;
        var localScale = Vector3.Scale(ParseScale(GetAttribute(element, "scale", "1")), sourceScale);

        var xmlOriginLocalUnits = GetVoxBoxXmlOriginLocalUnits(requestedSizeVoxels, sourceScale, elementScale);
        var xmlOriginWorldOffset = localRotation * Vector3.Scale(xmlOriginLocalUnits, localScale);
        var xmlOriginOffset = new PivotOffsetInfo(xmlOriginWorldOffset, xmlOriginLocalUnits);

        transform.localPosition = xmlPosition - xmlOriginOffset.WorldUnits;
        transform.localRotation = localRotation;
        transform.localScale = localScale;
        return xmlOriginOffset;
    }

    private static Vector3 GetVoxBoxXmlOriginLocalUnits(
        Vector3 requestedSizeVoxels,
        Vector3 sourceScale,
        float elementScale)
    {
        elementScale = Mathf.Max(0.001f, elementScale);
        var localDepthUnits = SafeDivide(
            Mathf.Max(1f, requestedSizeVoxels.z) * elementScale,
            Mathf.Max(0.001f, sourceScale.z));

        // Voxel mesh faces start half a voxel before the first point. Teardown voxbox
        // XML pos is the authored corner; local +Z stores Teardown -Z after brush baking.
        return new Vector3(-0.5f, -0.5f, Mathf.Max(1f, localDepthUnits) - 0.5f);
    }

    private static Vector3 ParseTeardownPosition(XElement element, string attributeName, Vector3 fallback)
    {
        return TeardownToUnityPosition(ParseVector3(GetAttribute(element, attributeName, ""), fallback));
    }

    private static Quaternion ParseTeardownRotation(XElement element, string attributeName)
    {
        var teardownEuler = ParseVector3(GetAttribute(element, attributeName, "0 0 0"), Vector3.zero);
        // Teardown QuatEuler uses the NASA Y-Z-X convention, unlike Unity's Y-X-Z.
        // https://teardowngame.com/modding/api.html#QuatEuler
        var rotation = Quaternion.AngleAxis(teardownEuler.y, Vector3.up) *
                       Quaternion.AngleAxis(teardownEuler.z, Vector3.forward) *
                       Quaternion.AngleAxis(teardownEuler.x, Vector3.right);
        return TeardownToUnityRotation(rotation);
    }

    private static Vector3 TeardownToUnityPosition(Vector3 value)
    {
        return new Vector3(value.x, value.y, -value.z);
    }

    private static Vector3 TeardownToUnityDirection(Vector3 value)
    {
        return new Vector3(value.x, value.y, -value.z);
    }

    private static Quaternion TeardownToUnityRotation(Quaternion value)
    {
        return new Quaternion(-value.x, -value.y, value.z, value.w);
    }

    private static Vector3 InverseScale(Vector3 scale)
    {
        return new Vector3(
            SafeInverse(scale.x),
            SafeInverse(scale.y),
            SafeInverse(scale.z));
    }

    private static float SafeInverse(float value)
    {
        return Mathf.Abs(value) > 0.0001f ? 1f / value : 1f;
    }

    private static float SafeDivide(float numerator, float denominator)
    {
        return Mathf.Abs(denominator) > 0.0001f ? numerator / denominator : numerator;
    }

    private static bool Approximately(Vector3 left, Vector3 right)
    {
        return Mathf.Approximately(left.x, right.x) &&
               Mathf.Approximately(left.y, right.y) &&
               Mathf.Approximately(left.z, right.z);
    }

    private struct PivotOffsetInfo
    {
        public readonly Vector3 WorldUnits;
        public readonly Vector3 ElementLocalVoxelUnits;

        public PivotOffsetInfo(Vector3 worldUnits, Vector3 elementLocalVoxelUnits)
        {
            WorldUnits = worldUnits;
            ElementLocalVoxelUnits = elementLocalVoxelUnits;
        }
    }
}
#endif
