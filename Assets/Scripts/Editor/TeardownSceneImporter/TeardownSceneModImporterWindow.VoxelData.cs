#if UNITY_EDITOR
using System;
using System.IO;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Formatters.Binary;
using Unity.Mathematics;
using UnityEngine;
using VoxelPlayground.Engine;

// Voxel serialization, packed fields, volume allocation, and chunk/index utilities.
public partial class TeardownSceneModImporterWindow
{
    private const string VoxelChunkLayoutVersion = "chunks1";
    private const int VoxelDataV2PointStride = 8;
    private const int VoxelDataV2IdByteOffset = 4;
    private const uint VoxelDataV2IdMask = 0x1Fu;
    private const uint VoxelDataV2PropertyMask = 0x7u;
    private const int VoxelDataV2TemperatureBitShift = 5;
    private const int VoxelDataV2ValueBitShift = 29;
    private const uint VoxelDataV2NormalTemperature = 3u;
    private const uint VoxelDataV2FullValue = 7u;
    private const string RuntimeVoxelSaveDataV2TypeName = "VoxelPlayground.Engine.VoxelVolumeSaveDataV2, VoxEngineCore";
    private const string RuntimeInt3TypeName = "Unity.Mathematics.int3, Unity.Mathematics";

    internal static byte ReadPackedMaterialId(byte[] data, int byteOffset, uint idMask = VoxelDataV2IdMask)
    {
        if (data == null || byteOffset < 0 || byteOffset + sizeof(uint) > data.Length)
            return 0;

        return (byte)(BitConverter.ToUInt32(data, byteOffset) & idMask);
    }

    private static void WritePackedMaterialId(byte[] data, int byteOffset, byte materialId, uint idMask = VoxelDataV2IdMask)
    {
        if (data == null || byteOffset < 0 || byteOffset + sizeof(uint) > data.Length)
            throw new InvalidOperationException("Voxel point material byte offset is out of range.");

        var packed = BitConverter.ToUInt32(data, byteOffset);
        packed = (packed & ~idMask) | ((uint)materialId & idMask);
        var bytes = BitConverter.GetBytes(packed);
        Buffer.BlockCopy(bytes, 0, data, byteOffset, bytes.Length);
    }

    private static VoxelVolumeSaveDataV2Surrogate CreateVoxelSaveData(
        Vector3Int requestedSize,
        int chunkSize,
        Func<Vector3Int, ProceduralVoxelPoint> samplePoint)
    {
        requestedSize = MaxVector3Int(Vector3Int.one, requestedSize);
        GuessVoxelChunkLayout(requestedSize, out var chunkCount, out var chunkVoxelSize, chunkSize);
        var volumeSize = Vector3Int.Scale(chunkCount, chunkVoxelSize);
        var pointByteCount = GetPointDataByteCount(volumeSize, VoxelDataV2PointStride);
        if (pointByteCount > int.MaxValue)
            throw new InvalidOperationException("Generated procedural voxel data is too large: " + pointByteCount + " bytes.");

        var chunkTotal = GetChunkTotal(chunkCount);
        var chunkMins = new Int3Surrogate[chunkTotal];
        var chunkMaxs = new Int3Surrogate[chunkTotal];
        for (var i = 0; i < chunkTotal; i++)
        {
            chunkMins[i] = ToInt3Surrogate(chunkVoxelSize);
            chunkMaxs[i] = ToInt3Surrogate(new Vector3Int(-1, -1, -1));
        }

        var targetData = new byte[(int)pointByteCount];
        var solidBlockCount = 0;
        for (var z = 0; z < requestedSize.z; z++)
        {
            for (var y = 0; y < requestedSize.y; y++)
            {
                for (var x = 0; x < requestedSize.x; x++)
                {
                    var position = new Vector3Int(x, y, z);
                    var point = samplePoint(position);
                    if (!point.IsOccupied)
                        continue;

                    WriteVoxelDataV2Point(targetData, volumeSize, position, point.Color, point.MaterialId);
                    UpdateChunkBounds(chunkMins, chunkMaxs, chunkCount, chunkVoxelSize, position);
                    solidBlockCount++;
                }
            }
        }

        return new VoxelVolumeSaveDataV2Surrogate
        {
            chunkCount = ToInt3Surrogate(chunkCount),
            cubeCountPerAxisInAChunk = ToInt3Surrogate(chunkVoxelSize),
            solidBlockCount = solidBlockCount,
            chunkMins = chunkMins,
            chunkMaxs = chunkMaxs,
            cubeByteData = targetData
        };
    }

    private static void GuessVoxelChunkLayout(
        Vector3Int voxelSize,
        out Vector3Int chunkCount,
        out Vector3Int chunkVoxelSize,
        int targetChunkSize = 20)
    {
        voxelSize = MaxVector3Int(Vector3Int.one, voxelSize);
        // Match the runtime's voxel-count budget, allowing long, thin chunks instead of
        // inheriting a brush's dimensions or imposing the target size on every axis.
        VoxelVolumeLoader.GuessChunkSizeAndPerAxis(
            new int3(voxelSize.x, voxelSize.y, voxelSize.z),
            out var count,
            out var size,
            Mathf.Max(1, targetChunkSize));
        chunkCount = new Vector3Int(count.x, count.y, count.z);
        chunkVoxelSize = new Vector3Int(size.x, size.y, size.z);
    }

    internal static void WriteVoxelDataV2Point(
        byte[] targetData,
        Vector3Int volumeSize,
        Vector3Int position,
        Color32 color,
        byte materialId)
    {
        var pointOffset = GetPointByteOffset(position, volumeSize, VoxelDataV2PointStride);
        if (pointOffset + VoxelDataV2PointStride > targetData.Length)
            throw new InvalidOperationException("Voxel point write is out of range.");

        WriteVoxelDataV2Color(targetData, pointOffset, color);

        // PointDataV2 layout is: ushort color, ushort originalColor, uint properties.
        // Project converters leave originalColor empty unless restoration is explicitly needed.
        targetData[pointOffset + 2] = 0;
        targetData[pointOffset + 3] = 0;

        var packedProperties =
            ((uint)materialId & VoxelDataV2IdMask) |
            ((VoxelDataV2NormalTemperature & VoxelDataV2PropertyMask) << VoxelDataV2TemperatureBitShift) |
            (VoxelDataV2FullValue << VoxelDataV2ValueBitShift);
        Buffer.BlockCopy(BitConverter.GetBytes(packedProperties), 0, targetData, pointOffset + VoxelDataV2IdByteOffset, sizeof(uint));
    }

    private static void WriteVoxelDataV2Color(byte[] targetData, int pointOffset, Color32 color)
    {
        var packedColor = PackVoxelDataV2Color(color);
        Buffer.BlockCopy(BitConverter.GetBytes(packedColor), 0, targetData, pointOffset, sizeof(ushort));
    }

    internal static ushort PackVoxelDataV2Color(Color32 color)
    {
        var red = (uint)Mathf.RoundToInt(color.r / 255f * 31f);
        var green = (uint)Mathf.RoundToInt(color.g / 255f * 63f);
        var blue = (uint)Mathf.RoundToInt(color.b / 255f * 31f);
        return (ushort)((red << 11) | (green << 5) | blue);
    }

    private static Color32 UnpackVoxelDataV2Color(ushort packedColor)
    {
        var red = (packedColor >> 11) & 0x1F;
        var green = (packedColor >> 5) & 0x3F;
        var blue = packedColor & 0x1F;
        return new Color32(
            (byte)Mathf.RoundToInt(red / 31f * 255f),
            (byte)Mathf.RoundToInt(green / 63f * 255f),
            (byte)Mathf.RoundToInt(blue / 31f * 255f),
            255);
    }

    private static byte[] SerializeRuntimeVoxelSaveDataV2(VoxelVolumeSaveDataV2Surrogate saveData)
    {
        var saveDataType = Type.GetType(RuntimeVoxelSaveDataV2TypeName, true);
        var int3Type = Type.GetType(RuntimeInt3TypeName, true);
        var int3X = int3Type.GetField("x");
        var int3Y = int3Type.GetField("y");
        var int3Z = int3Type.GetField("z");
        var runtimeSaveData = Activator.CreateInstance(saveDataType);

        saveDataType.GetField("chunkCount").SetValue(runtimeSaveData, CreateRuntimeInt3(int3Type, int3X, int3Y, int3Z, saveData.chunkCount));
        saveDataType.GetField("cubeCountPerAxisInAChunk").SetValue(runtimeSaveData, CreateRuntimeInt3(int3Type, int3X, int3Y, int3Z, saveData.cubeCountPerAxisInAChunk));
        saveDataType.GetField("solidBlockCount").SetValue(runtimeSaveData, saveData.solidBlockCount);
        saveDataType.GetField("chunkMins").SetValue(runtimeSaveData, CreateRuntimeInt3Array(int3Type, int3X, int3Y, int3Z, saveData.chunkMins));
        saveDataType.GetField("chunkMaxs").SetValue(runtimeSaveData, CreateRuntimeInt3Array(int3Type, int3X, int3Y, int3Z, saveData.chunkMaxs));
        saveDataType.GetField("cubeByteData").SetValue(runtimeSaveData, saveData.cubeByteData);

        var formatter = new BinaryFormatter();
        using (var stream = new MemoryStream())
        {
            formatter.Serialize(stream, runtimeSaveData);
            return stream.ToArray();
        }
    }

    private static object CreateRuntimeInt3(
        Type int3Type,
        System.Reflection.FieldInfo xField,
        System.Reflection.FieldInfo yField,
        System.Reflection.FieldInfo zField,
        Int3Surrogate value)
    {
        var int3 = Activator.CreateInstance(int3Type);
        xField.SetValue(int3, value.x);
        yField.SetValue(int3, value.y);
        zField.SetValue(int3, value.z);
        return int3;
    }

    private static Array CreateRuntimeInt3Array(
        Type int3Type,
        System.Reflection.FieldInfo xField,
        System.Reflection.FieldInfo yField,
        System.Reflection.FieldInfo zField,
        Int3Surrogate[] values)
    {
        values = values ?? new Int3Surrogate[0];
        var array = Array.CreateInstance(int3Type, values.Length);
        for (var i = 0; i < values.Length; i++)
            array.SetValue(CreateRuntimeInt3(int3Type, xField, yField, zField, values[i]), i);
        return array;
    }

    private static void CopyPointData(
        byte[] sourceData,
        Vector3Int sourceVolumeSize,
        Vector3Int sourcePosition,
        byte[] targetData,
        Vector3Int targetVolumeSize,
        Vector3Int targetPosition,
        int pointStride)
    {
        var sourceOffset = GetPointByteOffset(sourcePosition, sourceVolumeSize, pointStride);
        var targetOffset = GetPointByteOffset(targetPosition, targetVolumeSize, pointStride);
        Buffer.BlockCopy(sourceData, sourceOffset, targetData, targetOffset, pointStride);
    }

    private static int GetPointByteOffset(Vector3Int position, Vector3Int volumeSize, int pointStride)
    {
        var dataSizeX = volumeSize.x;
        var dataSizeY = volumeSize.y;
        var index = ((long)position.z * dataSizeX * dataSizeY) + ((long)position.y * dataSizeX) + position.x;
        var byteOffset = index * pointStride;
        if (byteOffset < 0 || byteOffset > int.MaxValue)
            throw new InvalidOperationException("Voxel point byte offset is out of range.");
        return (int)byteOffset;
    }

    private static long GetPointDataByteCount(Vector3Int volumeSize, int pointStride)
    {
        // Existing converter output reserves a point-grid-sized buffer, while occupied voxel IDs are addressed by cube stride.
        return (long)(volumeSize.x + 1) * (volumeSize.y + 1) * (volumeSize.z + 1) * pointStride;
    }

    private static Vector3Int GetVolumeSize(VoxelVolumeSaveDataV2Surrogate saveData)
    {
        var chunkCount = ToVector3Int(saveData.chunkCount);
        var chunkSize = ToVector3Int(saveData.cubeCountPerAxisInAChunk);
        return Vector3Int.Scale(chunkCount, chunkSize);
    }

    private static int CeilDivide(int value, int divisor)
    {
        return Mathf.Max(1, (value + Mathf.Max(1, divisor) - 1) / Mathf.Max(1, divisor));
    }

    private static int GetChunkTotal(Vector3Int chunkCount)
    {
        var total = (long)chunkCount.x * chunkCount.y * chunkCount.z;
        if (total <= 0 || total > int.MaxValue)
            throw new InvalidOperationException("Voxel chunk count is out of range.");
        return (int)total;
    }

    private static int PositiveModulo(int value, int divisor)
    {
        divisor = Mathf.Max(1, divisor);
        var result = value % divisor;
        return result < 0 ? result + divisor : result;
    }

    private static void UpdateChunkBounds(
        Int3Surrogate[] chunkMins,
        Int3Surrogate[] chunkMaxs,
        Vector3Int chunkCount,
        Vector3Int chunkSize,
        Vector3Int position)
    {
        var chunkCoordinate = new Vector3Int(
            position.x / chunkSize.x,
            position.y / chunkSize.y,
            position.z / chunkSize.z);
        var chunkIndex = chunkCoordinate.z * chunkCount.x * chunkCount.y + chunkCoordinate.y * chunkCount.x + chunkCoordinate.x;
        var localPosition = new Vector3Int(
            position.x - chunkCoordinate.x * chunkSize.x,
            position.y - chunkCoordinate.y * chunkSize.y,
            position.z - chunkCoordinate.z * chunkSize.z);

        var localMin = ToVector3Int(chunkMins[chunkIndex]);
        var localMax = ToVector3Int(chunkMaxs[chunkIndex]);
        if (localMax.x < 0 || localMax.y < 0 || localMax.z < 0)
        {
            localMin = localPosition;
            localMax = localPosition;
        }
        else
        {
            localMin = Vector3Int.Min(localMin, localPosition);
            localMax = Vector3Int.Max(localMax, localPosition);
        }

        chunkMins[chunkIndex] = ToInt3Surrogate(localMin);
        chunkMaxs[chunkIndex] = ToInt3Surrogate(localMax);
    }

    private static int ClampVoxelIndex(int value, int size)
    {
        return Mathf.Clamp(value, 0, Mathf.Max(1, size) - 1);
    }

    private static Vector3Int MaxVector3Int(Vector3Int left, Vector3Int right)
    {
        return new Vector3Int(
            Mathf.Max(left.x, right.x),
            Mathf.Max(left.y, right.y),
            Mathf.Max(left.z, right.z));
    }

    private static object DeserializeVoxelSaveData(byte[] data)
    {
        var formatter = new BinaryFormatter { Binder = new VoxelSaveDataBinder() };
        using (var stream = new MemoryStream(data))
            return formatter.Deserialize(stream);
    }

    private static bool CanReadRawPointData(byte[] data, Vector3Int volumeSize, int pointStride)
    {
        if (data == null || data.Length == 0 || !HasPositiveSize(volumeSize))
            return false;

        var pointCount = (long)volumeSize.x * volumeSize.y * volumeSize.z;
        var expectedByteCount = pointCount * pointStride;
        return pointCount > 0 && pointCount <= int.MaxValue && expectedByteCount <= data.Length;
    }

    private static bool IsPointOccupied(
        byte[] data,
        Vector3Int volumeSize,
        Vector3Int position,
        int pointStride,
        int idByteOffset,
        uint idMask)
    {
        if (position.x < 0 || position.y < 0 || position.z < 0 ||
            position.x >= volumeSize.x || position.y >= volumeSize.y || position.z >= volumeSize.z)
            return false;

        var dataSizeX = volumeSize.x;
        var dataSizeY = volumeSize.y;
        var index = ((long)position.z * dataSizeX * dataSizeY) + ((long)position.y * dataSizeX) + position.x;
        var byteOffset = index * pointStride + idByteOffset;
        if (byteOffset < 0 || byteOffset + sizeof(uint) > data.Length)
            return false;

        return (BitConverter.ToUInt32(data, (int)byteOffset) & idMask) != 0u;
    }

    private static bool HasValidChunkBounds(Vector3Int min, Vector3Int max, Vector3Int chunkSize)
    {
        return min.x <= max.x && min.y <= max.y && min.z <= max.z &&
               min.x >= 0 && min.y >= 0 && min.z >= 0 &&
               max.x >= 0 && max.y >= 0 && max.z >= 0 &&
               min.x < chunkSize.x && min.y < chunkSize.y && min.z < chunkSize.z &&
               max.x < chunkSize.x && max.y < chunkSize.y && max.z < chunkSize.z;
    }

    private static Vector3Int ClampVoxelIndex(Vector3Int value, Vector3Int volumeSize)
    {
        return new Vector3Int(
            Mathf.Clamp(value.x, 0, volumeSize.x - 1),
            Mathf.Clamp(value.y, 0, volumeSize.y - 1),
            Mathf.Clamp(value.z, 0, volumeSize.z - 1));
    }

    private static bool HasPositiveSize(Vector3Int size)
    {
        return size.x > 0 && size.y > 0 && size.z > 0;
    }

    private static Vector3Int ToVector3Int(Int3Surrogate value)
    {
        return new Vector3Int(value.x, value.y, value.z);
    }

    private static Int3Surrogate ToInt3Surrogate(Vector3Int value)
    {
        return new Int3Surrogate
        {
            x = value.x,
            y = value.y,
            z = value.z
        };
    }

    private sealed class VoxelSaveDataBinder : SerializationBinder
    {
        public override Type BindToType(string assemblyName, string typeName)
        {
            if (typeName.EndsWith("VoxelVolumeSaveDataV2", StringComparison.Ordinal) ||
                typeName.Contains("ChunkBasedMarchingCubeSaveDataV2"))
                return typeof(VoxelVolumeSaveDataV2Surrogate);

            if (typeName == "Unity.Mathematics.int3" ||
                typeName.EndsWith(".int3", StringComparison.Ordinal))
                return typeof(Int3Surrogate);

            if (typeName.EndsWith("VoxelVolumeSaveData", StringComparison.Ordinal) ||
                typeName.Contains("ChunkBasedMarchingCubeSaveData"))
                return typeof(VoxelVolumeSaveDataSurrogate);

            return Type.GetType(typeName + ", " + assemblyName);
        }
    }

#pragma warning disable 0649
    [Serializable]
    internal sealed class VoxelVolumeSaveDataSurrogate
    {
        public int chunkCountX;
        public int chunkCountY;
        public int chunkCountZ;
        public int cubeCountPerAxisInAChunk;
        public byte[] cubeByteData;
    }

    [Serializable]
    internal sealed class VoxelVolumeSaveDataV2Surrogate
    {
        public Int3Surrogate chunkCount;
        public Int3Surrogate cubeCountPerAxisInAChunk;
        public int solidBlockCount;
        public Int3Surrogate[] chunkMins;
        public Int3Surrogate[] chunkMaxs;
        public byte[] cubeByteData;
    }

    [Serializable]
    internal struct Int3Surrogate
    {
        public int x;
        public int y;
        public int z;
    }
#pragma warning restore 0649
}
#endif
