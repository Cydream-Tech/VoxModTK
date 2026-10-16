#if UNITY_EDITOR
using System;
using UnityEngine;

// Heightmap sampling, voxel generation, scaling, colors, and tile placement.
public partial class TeardownSceneModImporterWindow
{
    private const int DefaultHeightmapChunkSize = 16;

    internal static Vector2Int CalculateHeightmapOutputSize(Vector2Int sourceSize, int maxSamples)
    {
        if (sourceSize.x <= 0 || sourceSize.y <= 0)
            return Vector2Int.zero;

        maxSamples = Mathf.Max(1, maxSamples);
        var longestAxis = Mathf.Max(sourceSize.x, sourceSize.y);
        if (longestAxis <= maxSamples)
            return sourceSize;

        var scale = maxSamples / (float)longestAxis;
        return new Vector2Int(
            Mathf.Max(1, Mathf.RoundToInt(sourceSize.x * scale)),
            Mathf.Max(1, Mathf.RoundToInt(sourceSize.y * scale)));
    }

    internal static float CalculateHeightmapVoxelScale(Vector2Int sourceSize, Vector2Int outputSize)
    {
        if (sourceSize.x <= 0 || sourceSize.y <= 0 || outputSize.x <= 0 || outputSize.y <= 0)
            return 1f;

        var xScale = sourceSize.x / (float)outputSize.x;
        var yScale = sourceSize.y / (float)outputSize.y;
        return Mathf.Max(1f, xScale, yScale);
    }

    internal static int CalculateHeightmapEffectiveHeightScale(int heightScale, float voxelScale)
    {
        heightScale = Mathf.Max(1, heightScale);
        voxelScale = Mathf.Max(1f, voxelScale);
        return Mathf.Max(1, Mathf.CeilToInt(heightScale / voxelScale));
    }

    internal static VoxelVolumeSaveDataV2Surrogate CreateHeightmapSaveDataFromPixels(
        Color32[] sourcePixels,
        Vector2Int sourceSize,
        Vector2Int outputSize,
        Vector2Int tileOrigin,
        Vector2Int tileSize,
        int heightScale,
        int chunkSize)
    {
        return CreateHeightmapSaveDataFromPixels(
            sourcePixels,
            sourceSize,
            null,
            Vector2Int.zero,
            outputSize,
            tileOrigin,
            tileSize,
            heightScale,
            chunkSize);
    }

    internal static VoxelVolumeSaveDataV2Surrogate CreateHeightmapSaveDataFromPixels(
        Color32[] sourcePixels,
        Vector2Int sourceSize,
        Color32[] grassPixels,
        Vector2Int grassSize,
        Vector2Int outputSize,
        Vector2Int tileOrigin,
        Vector2Int tileSize,
        int heightScale,
        int chunkSize)
    {
        if (sourcePixels == null)
            throw new ArgumentNullException(nameof(sourcePixels));
        if (sourceSize.x <= 0 || sourceSize.y <= 0 || sourcePixels.Length < sourceSize.x * sourceSize.y)
            throw new ArgumentException("Source pixels do not match source dimensions.", nameof(sourcePixels));
        if (grassPixels != null && grassPixels.Length > 0 &&
            (grassSize.x <= 0 || grassSize.y <= 0 || grassPixels.Length < grassSize.x * grassSize.y))
            throw new ArgumentException("Grass pixels do not match grass dimensions.", nameof(grassPixels));
        if (outputSize.x <= 0 || outputSize.y <= 0 || tileSize.x <= 0 || tileSize.y <= 0)
            throw new ArgumentException("Heightmap output and tile sizes must be positive.");

        heightScale = Mathf.Max(1, heightScale);
        var hasGrassMap = grassPixels != null && grassPixels.Length > 0 && grassSize.x > 0 && grassSize.y > 0;

        var requestedSize = new Vector3Int(tileSize.x, heightScale, tileSize.y);
        GuessVoxelChunkLayout(requestedSize, out var chunkCount, out var chunkVoxelSize, chunkSize);
        var volumeSize = Vector3Int.Scale(chunkCount, chunkVoxelSize);
        var pointByteCount = GetPointDataByteCount(volumeSize, VoxelDataV2PointStride);
        if (pointByteCount > int.MaxValue)
            throw new InvalidOperationException("Generated heightmap voxel data is too large: " + pointByteCount + " bytes.");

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
        for (var z = 0; z < tileSize.y; z++)
        {
            var outputZ = tileOrigin.y + tileSize.y - 1 - z;
            var sourceZ = MapHeightmapOutputToSourceRow(outputZ, outputSize.y, sourceSize.y);
            for (var x = 0; x < tileSize.x; x++)
            {
                var outputX = tileOrigin.x + x;
                var sourceX = MapHeightmapOutputToSourceCoordinate(outputX, outputSize.x, sourceSize.x);
                var pixel = sourcePixels[sourceZ * sourceSize.x + sourceX];
                var grassAmount = hasGrassMap
                    ? GetGrassAmount(SampleHeightmapPixel(grassPixels, grassSize, outputX, outputZ, outputSize), true)
                    : GetGrassAmount(pixel, false);
                var columnHeight = Mathf.Clamp(Mathf.CeilToInt(pixel.r / 255f * heightScale), 0, heightScale);
                if (columnHeight <= 0)
                    continue;

                for (var y = 0; y < columnHeight; y++)
                {
                    var position = new Vector3Int(x, y, z);
                    WriteVoxelDataV2Point(
                        targetData,
                        volumeSize,
                        position,
                        ChooseHeightmapVoxelColor(pixel, grassAmount, y, columnHeight),
                        ChooseHeightmapMaterialId(pixel, grassAmount, y, columnHeight));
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

    internal static Vector3 GetHeightmapTileLocalPosition(Vector2Int tileOrigin, Vector2Int tileSize, float voxelScale)
    {
        tileSize = new Vector2Int(Mathf.Max(1, tileSize.x), Mathf.Max(1, tileSize.y));
        voxelScale = Mathf.Max(0.001f, voxelScale);
        return new Vector3(
            tileOrigin.x * voxelScale,
            0f,
            -(tileOrigin.y + tileSize.y - 1) * voxelScale);
    }

    private static int MapHeightmapOutputToSourceCoordinate(int outputCoordinate, int outputSize, int sourceSize)
    {
        if (outputSize <= 1 || sourceSize <= 1)
            return 0;

        var normalized = (outputCoordinate + 0.5f) / outputSize;
        return Mathf.Clamp(Mathf.FloorToInt(normalized * sourceSize), 0, sourceSize - 1);
    }

    private static int MapHeightmapOutputToSourceRow(int outputCoordinate, int outputSize, int sourceSize)
    {
        return sourceSize - 1 - MapHeightmapOutputToSourceCoordinate(outputCoordinate, outputSize, sourceSize);
    }

    private static Color32 SampleHeightmapPixel(Color32[] pixels, Vector2Int sourceSize, int outputX, int outputZ, Vector2Int outputSize)
    {
        var sourceX = MapHeightmapOutputToSourceCoordinate(outputX, outputSize.x, sourceSize.x);
        var sourceZ = MapHeightmapOutputToSourceRow(outputZ, outputSize.y, sourceSize.y);
        return pixels[sourceZ * sourceSize.x + sourceX];
    }

    private static byte GetGrassAmount(Color32 pixel, bool isGrassMap)
    {
        return isGrassMap
            ? (byte)Mathf.Max(pixel.r, pixel.g, pixel.b)
            : pixel.g;
    }

    private static byte ChooseHeightmapMaterialId(Color32 pixel, byte grassAmount, int y, int columnHeight)
    {
        if (y >= columnHeight - 1)
        {
            if (IsEncodedRoadPixel(pixel))
                return MaterialIdConcrete;

            return grassAmount >= 32 ? MaterialIdGrass : MaterialIdDirt;
        }

        return y < columnHeight - 3 ? MaterialIdStone : MaterialIdDirt;
    }

    private static Color32 ChooseHeightmapVoxelColor(Color32 pixel, byte grassAmount, int y, int columnHeight)
    {
        if (y >= columnHeight - 1)
        {
            if (IsEncodedRoadPixel(pixel))
                return new Color32(105, 105, 100, 255);

            var height01 = pixel.r / 255f;
            if (grassAmount >= 32)
            {
                var grass01 = grassAmount / 255f;
                return new Color32(
                    (byte)Mathf.RoundToInt(Mathf.Lerp(62f, 96f, height01)),
                    (byte)Mathf.RoundToInt(Mathf.Lerp(92f, 146f, grass01)),
                    (byte)Mathf.RoundToInt(Mathf.Lerp(42f, 64f, height01)),
                    255);
            }

            return new Color32(
                (byte)Mathf.RoundToInt(Mathf.Lerp(84f, 132f, height01)),
                (byte)Mathf.RoundToInt(Mathf.Lerp(62f, 94f, height01)),
                (byte)Mathf.RoundToInt(Mathf.Lerp(42f, 54f, height01)),
                255);
        }

        var shade = y < columnHeight - 3 ? 0.55f : 0.75f;
        var baseColor = y < columnHeight - 3
            ? GetDefaultVoxelColor(MaterialIdStone)
            : GetDefaultVoxelColor(MaterialIdDirt);
        return new Color32(
            (byte)Mathf.Clamp(Mathf.RoundToInt(baseColor.r * shade), 1, 255),
            (byte)Mathf.Clamp(Mathf.RoundToInt(baseColor.g * shade), 1, 255),
            (byte)Mathf.Clamp(Mathf.RoundToInt(baseColor.b * shade), 1, 255),
            255);
    }

    private static bool IsEncodedRoadPixel(Color32 pixel)
    {
        return pixel.b >= 120 && pixel.g <= 90 && pixel.r >= 40;
    }
}
#endif
