#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Xml.Linq;
using UnityEditor;
using UnityEngine;
using VoxelPlayground.Mod;

// Subtractive brushes are applied after placement to overlapping shapes in their body.
public partial class TeardownSceneModImporterWindow
{
    private static void BuildHoleVoxBox(
        XElement element, Transform parent, ImportContext context, string currentXmlPath, bool isNestedXmlChild)
    {
        // Keep an XML placement frame: holes may themselves contain stairs, lights,
        // or other scene objects, and must not discard those descendants.
        var frame = new GameObject(SanitizeObjectName(GetAttribute(element, "name", "Hole")));
        frame.transform.SetParent(parent, false);
        ApplyXmlTransform(frame.transform, element);
        var size = MaxVector3Int(Vector3Int.one,
            ParseVector3Int(GetAttribute(element, "size", "1 1 1"), Vector3Int.one));
        context.SceneHoles.Add(new SceneHole(frame.transform, context.CarvingBody,
            (Vector3)size * context.Options.ElementScaleOrDefault()));
        context.Report.HoleBrushCount++;
        foreach (var child in element.Elements())
            BuildElement(child, frame.transform, context, currentXmlPath, isNestedXmlChild);
    }

    private static void ApplySceneHoles(ImportContext context)
    {
        // Cache final transforms once. No XML-order or direct-parent requirement:
        // a window can cut both its outer shell and a sibling inner lining.
        var holes = context.SceneHoles.Where(h => h.Frame != null).ToArray();
        foreach (var hole in holes)
            hole.UpdateWorldBounds();
        foreach (var target in context.HoleTargets.Values)
        {
            var instance = target.Instance;
            if (instance == null)
                continue;
            try
            {
                var bounds = GetVoxelBounds(instance, context);
                if (!bounds.HasOccupiedBounds)
                    continue;
                var localToWorld = instance.transform.localToWorldMatrix;
                var worldBounds = GetTransformedHoleBounds(localToWorld,
                    (Vector3)bounds.OccupiedMin - Vector3.one * 0.5f,
                    (Vector3)bounds.OccupiedMax + Vector3.one * 0.5f);
                var volumes = new List<HoleBrushVolume>();
                foreach (var hole in holes)
                {
                    if (hole.Body != target.Body || hole.Frame == instance.transform ||
                        !hole.WorldBounds.Intersects(worldBounds))
                        continue;
                    var voxelToHole = hole.WorldToHole * localToWorld;
                    volumes.Add(hole.Mask == null
                        ? new HoleBrushVolume(voxelToHole, hole.Size)
                        : new HoleBrushVolume(voxelToHole, hole.Mask));
                }
                if (volumes.Count == 0)
                    continue;
                var proxy = instance.GetComponent<VoxelObjectProxy>();
                var sourceData = DeserializeVoxelSaveData(proxy.voxelFile.bytes) as VoxelVolumeSaveDataV2Surrogate;
                if (sourceData == null)
                    throw new InvalidOperationException("Only V2 voxel data supports hole brushes.");
                var carvedData = CarveVoxelHoles(sourceData, volumes);
                var removedCount = sourceData.solidBlockCount - carvedData.solidBlockCount;
                if (removedCount == 0)
                    continue;
                SaveModifiedVoxelData(instance, carvedData, context);
                context.Report.RemovedVoxelCount += removedCount;
                ConfigureGeneratedVoxelRuntime(instance, target.RuntimeKind,
                    context.Options.SetRuntimeLayers, context.Report, carvedData);
            }
            catch (Exception e)
            {
                context.Report.AddWarning("Cannot carve hole brushes in '" + instance.name + "': " + e.Message);
            }
        }
        context.SceneHoles.Clear();
        context.HoleTargets.Clear();
    }

    private static Bounds GetTransformedHoleBounds(Matrix4x4 transform, Vector3 min, Vector3 max)
    {
        var bounds = new Bounds(transform.MultiplyPoint3x4(min), Vector3.zero);
        for (var i = 1; i < 8; i++)
            bounds.Encapsulate(transform.MultiplyPoint3x4(new Vector3(
                (i & 1) == 0 ? min.x : max.x, (i & 2) == 0 ? min.y : max.y, (i & 4) == 0 ? min.z : max.z)));
        bounds.Expand(0.0001f);
        return bounds;
    }

    private sealed class HoleTarget
    {
        public readonly GameObject Instance;
        public readonly object Body;
        public readonly GeneratedVoxelRuntimeKind RuntimeKind;

        public HoleTarget(GameObject instance, object body, GeneratedVoxelRuntimeKind runtimeKind)
        {
            Instance = instance;
            Body = body;
            RuntimeKind = runtimeKind;
        }
    }

    private sealed class SceneHole
    {
        public readonly Transform Frame;
        public readonly object Body;
        public readonly Vector3 Size;
        public readonly HashSet<Vector3Int> Mask;
        public Matrix4x4 WorldToHole;
        public Bounds WorldBounds;

        public SceneHole(Transform frame, object body, Vector3 size)
        {
            Frame = frame;
            Body = body;
            Size = size;
        }

        public SceneHole(Transform frame, object body, HashSet<Vector3Int> mask)
        {
            Frame = frame;
            Body = body;
            Mask = mask;
        }

        public void UpdateWorldBounds()
        {
            if (Mathf.Abs(Frame.localToWorldMatrix.determinant) < 0.0000001f)
                throw new InvalidOperationException("Hole brush has a zero scale: " + Frame.name);
            WorldToHole = Frame.worldToLocalMatrix;
            var min = new Vector3(0, 0, -Size.z);
            var max = new Vector3(Size.x, Size.y, 0);
            if (Mask != null)
            {
                min = Vector3.one * float.MaxValue;
                max = Vector3.one * float.MinValue;
                foreach (var voxel in Mask)
                {
                    min = Vector3.Min(min, voxel);
                    max = Vector3.Max(max, voxel);
                }
                min -= Vector3.one * 0.5f;
                max += Vector3.one * 0.5f;
            }
            WorldBounds = GetTransformedHoleBounds(Frame.localToWorldMatrix, min, max);
        }
    }

    private static void SaveModifiedVoxelData(GameObject instance, VoxelVolumeSaveDataV2Surrogate data, ImportContext context)
    {
        var bytes = SerializeRuntimeVoxelSaveDataV2(data);
        // Content-addressed variants also invalidate when any overlapping mask changes.
        var dataPath = CombineAssetPath(CombineAssetPath(context.Options.DependencyDataFolderPath, "Holes"),
            SanitizeAssetFileName(instance.name) + "_" + Hash128.Compute(bytes) + ".txt");
        EnsureAssetFolder(Path.GetDirectoryName(dataPath));
        var absolutePath = ToAbsolutePath(dataPath);
        if (!File.Exists(absolutePath) || !File.ReadAllBytes(absolutePath).SequenceEqual(bytes))
        {
            File.WriteAllBytes(absolutePath, bytes);
            AssetDatabase.ImportAsset(dataPath, ImportAssetOptions.ForceUpdate);
        }
        var voxelFile = AssetDatabase.LoadAssetAtPath<TextAsset>(dataPath);
        if (voxelFile == null)
            throw new InvalidOperationException("Failed to load carved voxel data: " + dataPath);
        var proxy = instance.GetComponent<VoxelObjectProxy>();
        proxy.voxelFile = voxelFile;
        proxy.originalSolidBlockCount = data.solidBlockCount;
        EditorUtility.SetDirty(proxy);
    }

    private static VoxelVolumeSaveDataV2Surrogate CarveVoxelHoles(
        VoxelVolumeSaveDataV2Surrogate source,
        List<HoleBrushVolume> holes)
    {
        var volumeSize = GetVolumeSize(source);
        if (!CanReadRawPointData(source.cubeByteData, volumeSize, VoxelDataV2PointStride))
            throw new InvalidOperationException("Parent voxel point data is smaller than expected.");

        var chunkCount = ToVector3Int(source.chunkCount);
        var chunkSize = ToVector3Int(source.cubeCountPerAxisInAChunk);
        var result = new VoxelVolumeSaveDataV2Surrogate
        {
            chunkCount = source.chunkCount,
            cubeCountPerAxisInAChunk = source.cubeCountPerAxisInAChunk,
            cubeByteData = (byte[])source.cubeByteData.Clone(),
            chunkMins = new Int3Surrogate[GetChunkTotal(chunkCount)],
            chunkMaxs = new Int3Surrogate[GetChunkTotal(chunkCount)]
        };
        for (var i = 0; i < result.chunkMins.Length; i++)
        {
            result.chunkMins[i] = ToInt3Surrogate(chunkSize);
            result.chunkMaxs[i] = ToInt3Surrogate(new Vector3Int(-1, -1, -1));
        }

        for (var z = 0; z < volumeSize.z; z++)
        for (var y = 0; y < volumeSize.y; y++)
        for (var x = 0; x < volumeSize.x; x++)
        {
            var position = new Vector3Int(x, y, z);
            var offset = GetPointByteOffset(position, volumeSize, VoxelDataV2PointStride);
            if (ReadPackedMaterialId(result.cubeByteData, offset + VoxelDataV2IdByteOffset) == 0)
                continue;

            var removed = false;
            foreach (var hole in holes)
            {
                if (!hole.Contains(position))
                    continue;
                Array.Clear(result.cubeByteData, offset, VoxelDataV2PointStride);
                removed = true;
                break;
            }
            if (removed)
                continue;

            result.solidBlockCount++;
            UpdateChunkBounds(result.chunkMins, result.chunkMaxs, chunkCount, chunkSize, position);
        }
        return result;
    }

    private struct HoleBrushVolume
    {
        private readonly Matrix4x4 voxelToHole;
        private readonly Vector3 size;
        private readonly HashSet<Vector3Int> mask;

        public HoleBrushVolume(Matrix4x4 voxelToHole, Vector3 size)
        {
            this.voxelToHole = voxelToHole;
            this.size = size;
            mask = null;
        }

        public HoleBrushVolume(Matrix4x4 voxelToHole, HashSet<Vector3Int> mask)
        {
            this.voxelToHole = voxelToHole;
            this.mask = mask;
            size = Vector3.zero;
        }

        public bool Contains(Vector3 position)
        {
            var point = voxelToHole.MultiplyPoint3x4(position);
            const float epsilon = 0.00001f;
            if (mask != null)
                return mask.Contains(new Vector3Int(
                    Mathf.FloorToInt(point.x + 0.5f + epsilon),
                    Mathf.FloorToInt(point.y + 0.5f + epsilon),
                    Mathf.FloorToInt(point.z + 0.5f + epsilon)));
            // Voxbox pos is a corner. Teardown +Z becomes Unity -Z.
            return point.x >= -epsilon && point.x < size.x - epsilon &&
                   point.y >= -epsilon && point.y < size.y - epsilon &&
                   point.z >= -size.z - epsilon && point.z < -epsilon;
        }
    }
}
#endif
