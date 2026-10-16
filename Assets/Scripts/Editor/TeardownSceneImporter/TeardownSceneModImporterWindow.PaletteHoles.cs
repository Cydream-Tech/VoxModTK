#if UNITY_EDITOR
using System.Collections.Generic;
using UnityEngine;
using VoxelPlayground.Mod;

// Palette 255 is a subtractive mask embedded in otherwise ordinary .vox models.
public partial class TeardownSceneModImporterWindow
{
    private sealed class PaletteHoleMask
    {
        public static readonly PaletteHoleMask Empty = new PaletteHoleMask(new HashSet<Vector3Int>(), true);
        public readonly HashSet<Vector3Int> Voxels;
        public readonly bool HasSolidVoxels;

        public PaletteHoleMask(HashSet<Vector3Int> voxels, bool hasSolidVoxels)
        {
            Voxels = voxels;
            HasSolidVoxels = hasSolidVoxels;
        }
    }

    private static PaletteHoleMask CreatePaletteHoleMask(VoxReader.Interfaces.IModel model, byte[] indexMap)
    {
        var holes = new HashSet<Vector3Int>();
        var rotation = model.GlobalRotation;
        var determinant =
            rotation[0, 0] * (rotation[1, 1] * rotation[2, 2] - rotation[1, 2] * rotation[2, 1]) -
            rotation[0, 1] * (rotation[1, 0] * rotation[2, 2] - rotation[1, 2] * rotation[2, 0]) +
            rotation[0, 2] * (rotation[1, 0] * rotation[2, 1] - rotation[1, 1] * rotation[2, 0]);
        foreach (var voxel in model.Voxels)
        {
            // VoxReader exposes a zero-based, IMAP-remapped index. Recover the
            // actual XYZI palette slot before testing Teardown's reserved index.
            var paletteIndex = indexMap == null ? voxel.ColorIndex + 1 : indexMap[voxel.ColorIndex];
            if (paletteIndex != 255)
                continue;
            var position = voxel.LocalPosition;
            // Match ConverterSceneVoxToPrefab.LoadVoxModel: X/Z/Y, with a baked
            // local X reflection for models whose scene transform is mirrored.
            holes.Add(new Vector3Int(determinant < 0 ? model.LocalSize.X - 1 - position.X : position.X,
                position.Z, position.Y));
        }
        return holes.Count == 0 ? PaletteHoleMask.Empty : new PaletteHoleMask(holes, holes.Count < model.Voxels.Length);
    }

    private static VoxelVolumeSaveDataV2Surrogate StripPaletteHoleVoxels(
        GameObject instance, PaletteHoleMask mask, ImportContext context)
    {
        if (mask.Voxels.Count == 0)
            return null;
        var proxy = instance.GetComponent<VoxelObjectProxy>();
        var source = DeserializeVoxelSaveData(proxy.voxelFile.bytes) as VoxelVolumeSaveDataV2Surrogate;
        if (source == null)
            throw new System.InvalidOperationException("Palette cutouts require V2 voxel data: " + instance.name);
        var stripped = CarveVoxelHoles(source,
            new List<HoleBrushVolume> { new HoleBrushVolume(Matrix4x4.identity, mask.Voxels) });
        SaveModifiedVoxelData(instance, stripped, context);
        return stripped;
    }

}
#endif
