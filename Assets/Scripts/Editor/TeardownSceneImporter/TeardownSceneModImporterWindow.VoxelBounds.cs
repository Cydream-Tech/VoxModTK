#if UNITY_EDITOR
using System;
using UnityEngine;
using VoxelPlayground.Mod;

// Volume bounds, occupied bounds, and bottom-layer footprints.
public partial class TeardownSceneModImporterWindow
{
    private static bool TryGetBottomLayerFootprint(
        GameObject target,
        VoxelVolumeSaveDataV2Surrogate saveData,
        out BottomLayerFootprint footprint)
    {
        if (TryGetBottomLayerFootprintFromSaveData(saveData, out footprint))
            return true;

        var proxy = target == null ? null : target.GetComponent<VoxelObjectProxy>();
        if (proxy == null || proxy.voxelFile == null)
            return false;

        try
        {
            return TryGetBottomLayerFootprintFromSaveData(DeserializeVoxelSaveData(proxy.voxelFile.bytes), out footprint);
        }
        catch
        {
            footprint = BottomLayerFootprint.Empty;
            return false;
        }
    }

    private static bool TryGetBottomLayerFootprintFromSaveData(object saveData, out BottomLayerFootprint footprint)
    {
        if (saveData is VoxelVolumeSaveDataV2Surrogate saveDataV2)
        {
            var volumeSize = GetVolumeSize(saveDataV2);
            if (TryGetBottomLayerFootprintFromPointData(
                    saveDataV2.cubeByteData,
                    volumeSize,
                    VoxelDataV2PointStride,
                    VoxelDataV2IdByteOffset,
                    VoxelDataV2IdMask,
                    out footprint))
                return true;

            return TryGetFootprintFromVolumeSize(volumeSize, out footprint);
        }

        if (saveData is VoxelVolumeSaveDataSurrogate saveDataV1)
        {
            var volumeSize = new Vector3Int(
                saveDataV1.chunkCountX * saveDataV1.cubeCountPerAxisInAChunk,
                saveDataV1.chunkCountY * saveDataV1.cubeCountPerAxisInAChunk,
                saveDataV1.chunkCountZ * saveDataV1.cubeCountPerAxisInAChunk);

            if (TryGetBottomLayerFootprintFromPointData(
                    saveDataV1.cubeByteData,
                    volumeSize,
                    16,
                    4,
                    0xFFu,
                    out footprint))
                return true;

            return TryGetFootprintFromVolumeSize(volumeSize, out footprint);
        }

        footprint = BottomLayerFootprint.Empty;
        return false;
    }

    private static bool TryGetBottomLayerFootprintFromPointData(
        byte[] data,
        Vector3Int volumeSize,
        int pointStride,
        int idByteOffset,
        uint idMask,
        out BottomLayerFootprint footprint)
    {
        footprint = BottomLayerFootprint.Empty;
        if (!CanReadRawPointData(data, volumeSize, pointStride))
            return false;

        var minY = int.MaxValue;
        var minX = int.MaxValue;
        var maxX = int.MinValue;
        var minZ = int.MaxValue;
        var maxZ = int.MinValue;
        var xyStride = volumeSize.x * volumeSize.y;
        var pointCount = (long)volumeSize.x * volumeSize.y * volumeSize.z;

        for (var index = 0L; index < pointCount; index++)
        {
            var byteOffset = (int)(index * pointStride) + idByteOffset;
            if (byteOffset + sizeof(uint) > data.Length)
                return false;

            if ((BitConverter.ToUInt32(data, byteOffset) & idMask) == 0u)
                continue;

            var z = (int)(index / xyStride);
            var rem = (int)(index % xyStride);
            var y = rem / volumeSize.x;
            var x = rem % volumeSize.x;

            if (y < minY)
            {
                minY = y;
                minX = maxX = x;
                minZ = maxZ = z;
            }
            else if (y == minY)
            {
                minX = Mathf.Min(minX, x);
                maxX = Mathf.Max(maxX, x);
                minZ = Mathf.Min(minZ, z);
                maxZ = Mathf.Max(maxZ, z);
            }
        }

        if (minY == int.MaxValue)
            return false;

        footprint = new BottomLayerFootprint(minX, maxX, minY, minZ, maxZ);
        return true;
    }

    private static bool TryGetFootprintFromVolumeSize(Vector3Int volumeSize, out BottomLayerFootprint footprint)
    {
        if (!HasPositiveSize(volumeSize))
        {
            footprint = BottomLayerFootprint.Empty;
            return false;
        }

        footprint = new BottomLayerFootprint(0, volumeSize.x - 1, 0, 0, volumeSize.z - 1);
        return true;
    }

    private static VoxelBoundsInfo GetVoxelBounds(GameObject sourceObject, ImportContext context)
    {
        if (sourceObject == null)
            return VoxelBoundsInfo.Empty;

        var voxelProxy = sourceObject.GetComponent<VoxelObjectProxy>();
        if (voxelProxy == null || voxelProxy.voxelFile == null)
            return VoxelBoundsInfo.Empty;

        return context.TryGetVoxelBounds(voxelProxy.voxelFile, out var voxelBounds)
            ? voxelBounds
            : VoxelBoundsInfo.Empty;
    }

    private static bool TryGetVoxelBoundsFromSaveData(object saveData, out VoxelBoundsInfo voxelBounds)
    {
        if (saveData is VoxelVolumeSaveDataV2Surrogate saveDataV2)
        {
            var volumeSize = new Vector3Int(
                saveDataV2.chunkCount.x * saveDataV2.cubeCountPerAxisInAChunk.x,
                saveDataV2.chunkCount.y * saveDataV2.cubeCountPerAxisInAChunk.y,
                saveDataV2.chunkCount.z * saveDataV2.cubeCountPerAxisInAChunk.z);
            if (!HasPositiveSize(volumeSize))
            {
                voxelBounds = VoxelBoundsInfo.Empty;
                return false;
            }

            if (TryGetOccupiedBoundsFromChunkBounds(saveDataV2, volumeSize, saveDataV2.cubeByteData, out var occupiedMin, out var occupiedMax) ||
                TryGetOccupiedBoundsFromPointData(
                    saveDataV2.cubeByteData,
                    volumeSize,
                    8,
                    4,
                    0x1Fu,
                    out occupiedMin,
                    out occupiedMax))
            {
                voxelBounds = new VoxelBoundsInfo(volumeSize, occupiedMin, occupiedMax, true);
                return true;
            }

            voxelBounds = new VoxelBoundsInfo(volumeSize, Vector3Int.zero, Vector3Int.zero, false);
            return true;
        }

        if (saveData is VoxelVolumeSaveDataSurrogate saveDataV1)
        {
            var volumeSize = new Vector3Int(
                saveDataV1.chunkCountX * saveDataV1.cubeCountPerAxisInAChunk,
                saveDataV1.chunkCountY * saveDataV1.cubeCountPerAxisInAChunk,
                saveDataV1.chunkCountZ * saveDataV1.cubeCountPerAxisInAChunk);
            if (!HasPositiveSize(volumeSize))
            {
                voxelBounds = VoxelBoundsInfo.Empty;
                return false;
            }

            if (TryGetOccupiedBoundsFromPointData(
                    saveDataV1.cubeByteData,
                    volumeSize,
                    16,
                    4,
                    0xFFu,
                    out var occupiedMin,
                    out var occupiedMax))
            {
                voxelBounds = new VoxelBoundsInfo(volumeSize, occupiedMin, occupiedMax, true);
                return true;
            }

            voxelBounds = new VoxelBoundsInfo(volumeSize, Vector3Int.zero, Vector3Int.zero, false);
            return true;
        }

        voxelBounds = VoxelBoundsInfo.Empty;
        return false;
    }

    private static bool TryGetOccupiedBoundsFromPointData(
        byte[] data,
        Vector3Int volumeSize,
        int pointStride,
        int idByteOffset,
        uint idMask,
        out Vector3Int occupiedMin,
        out Vector3Int occupiedMax)
    {
        occupiedMin = new Vector3Int(int.MaxValue, int.MaxValue, int.MaxValue);
        occupiedMax = new Vector3Int(int.MinValue, int.MinValue, int.MinValue);

        if (data == null || data.Length == 0 || !HasPositiveSize(volumeSize))
            return false;

        var dataSizeX = volumeSize.x;
        var dataSizeY = volumeSize.y;
        var dataSizeZ = volumeSize.z;
        var pointCount = (long)dataSizeX * dataSizeY * dataSizeZ;
        var expectedByteCount = pointCount * pointStride;
        if (pointCount <= 0 || pointCount > int.MaxValue || expectedByteCount > data.Length)
            return false;

        var xyStride = dataSizeX * dataSizeY;
        var found = false;
        for (var index = 0; index < pointCount; index++)
        {
            var byteOffset = (int)index * pointStride + idByteOffset;
            if (byteOffset + sizeof(uint) > data.Length)
                return false;

            if ((BitConverter.ToUInt32(data, byteOffset) & idMask) == 0u)
                continue;

            var z = (int)(index / xyStride);
            var rem = (int)(index % xyStride);
            var y = rem / dataSizeX;
            var x = rem % dataSizeX;

            if (x >= volumeSize.x || y >= volumeSize.y || z >= volumeSize.z)
                continue;

            var position = new Vector3Int(x, y, z);
            occupiedMin = Vector3Int.Min(occupiedMin, position);
            occupiedMax = Vector3Int.Max(occupiedMax, position);
            found = true;
        }

        return found;
    }

    private static bool TryGetOccupiedBoundsFromChunkBounds(
        VoxelVolumeSaveDataV2Surrogate saveData,
        Vector3Int volumeSize,
        byte[] pointData,
        out Vector3Int occupiedMin,
        out Vector3Int occupiedMax)
    {
        occupiedMin = new Vector3Int(int.MaxValue, int.MaxValue, int.MaxValue);
        occupiedMax = new Vector3Int(int.MinValue, int.MinValue, int.MinValue);

        if (saveData.chunkMins == null || saveData.chunkMaxs == null || !HasPositiveSize(volumeSize))
            return false;

        var chunkCount = ToVector3Int(saveData.chunkCount);
        var chunkSize = ToVector3Int(saveData.cubeCountPerAxisInAChunk);
        if (!HasPositiveSize(chunkCount) || !HasPositiveSize(chunkSize))
            return false;

        var chunkTotal = chunkCount.x * chunkCount.y * chunkCount.z;
        if (saveData.chunkMins.Length < chunkTotal || saveData.chunkMaxs.Length < chunkTotal)
            return false;

        var canValidateSinglePointChunks = CanReadRawPointData(pointData, volumeSize, 8);
        var found = false;
        for (var z = 0; z < chunkCount.z; z++)
        {
            for (var y = 0; y < chunkCount.y; y++)
            {
                for (var x = 0; x < chunkCount.x; x++)
                {
                    var chunkIndex = z * chunkCount.x * chunkCount.y + y * chunkCount.x + x;
                    var localMin = ToVector3Int(saveData.chunkMins[chunkIndex]);
                    var localMax = ToVector3Int(saveData.chunkMaxs[chunkIndex]);
                    if (!HasValidChunkBounds(localMin, localMax, chunkSize))
                        continue;

                    var chunkOrigin = Vector3Int.Scale(new Vector3Int(x, y, z), chunkSize);
                    var globalMin = ClampVoxelIndex(chunkOrigin + localMin, volumeSize);
                    var globalMax = ClampVoxelIndex(chunkOrigin + localMax, volumeSize);
                    if (canValidateSinglePointChunks &&
                        localMin == localMax &&
                        !IsPointOccupied(pointData, volumeSize, globalMin, 8, 4, 0x1Fu))
                        continue;

                    occupiedMin = Vector3Int.Min(occupiedMin, globalMin);
                    occupiedMax = Vector3Int.Max(occupiedMax, globalMax);
                    found = true;
                }
            }
        }

        return found;
    }

    private struct VoxelBoundsInfo
    {
        public static readonly VoxelBoundsInfo Empty = new VoxelBoundsInfo(Vector3Int.zero, Vector3Int.zero, Vector3Int.zero, false);

        public readonly Vector3Int VolumeSize;
        public readonly Vector3Int OccupiedMin;
        public readonly Vector3Int OccupiedMax;
        public readonly bool HasOccupiedBounds;

        public VoxelBoundsInfo(Vector3Int volumeSize, Vector3Int occupiedMin, Vector3Int occupiedMax, bool hasOccupiedBounds)
        {
            VolumeSize = volumeSize;
            OccupiedMin = occupiedMin;
            OccupiedMax = occupiedMax;
            HasOccupiedBounds = hasOccupiedBounds;
        }

        public bool HasVolumeSize
        {
            get { return VolumeSize.x > 0 && VolumeSize.y > 0 && VolumeSize.z > 0; }
        }

        public Vector3Int PlacementSize
        {
            get
            {
                return HasOccupiedBounds
                    ? OccupiedMax - OccupiedMin + new Vector3Int(1, 1, 1)
                    : VolumeSize;
            }
        }
    }

    private struct BottomLayerFootprint
    {
        public static readonly BottomLayerFootprint Empty = new BottomLayerFootprint(0, -1, 0, 0, -1);

        public readonly int MinX;
        public readonly int MaxX;
        public readonly int BottomY;
        public readonly int MinZ;
        public readonly int MaxZ;

        public BottomLayerFootprint(int minX, int maxX, int bottomY, int minZ, int maxZ)
        {
            MinX = minX;
            MaxX = maxX;
            BottomY = bottomY;
            MinZ = minZ;
            MaxZ = maxZ;
        }

        public float CenterX => MinX + SizeX * 0.5f;
        public float CenterZ => MinZ + SizeZ * 0.5f;
        public float SizeX => MaxX - MinX + 1f;
        public float SizeZ => MaxZ - MinZ + 1f;
    }
}
#endif
