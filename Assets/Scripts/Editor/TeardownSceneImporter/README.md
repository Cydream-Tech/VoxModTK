# Teardown scene importer

`TeardownSceneModImporterWindow` is one partial class in the `VoxModEditor` editor
assembly. The original [window file](../TeardownSceneModImporterWindow.cs) owns
the serialized UI fields, menus, selection handling, and report display. This
folder contains the import implementation, organized by responsibility.

## Where to make a change

All C# files in this folder use the prefix `TeardownSceneModImporterWindow.`.

| Feature file | Responsibility and useful entry points |
| --- | --- |
| [Import.cs](TeardownSceneModImporterWindow.Import.cs) | Import workflow, option preparation/validation, scene prefab saving, manifest updates. Start at `ImportXmlScene`. |
| [Contracts.cs](TeardownSceneModImporterWindow.Contracts.cs) | Public nested `ImportOptions` and `ImportReport`, option defaults, report formatting. |
| [Context.cs](TeardownSceneModImporterWindow.Context.cs) | Per-import state, XML recursion tracking, source-prefab/object lookup, caches, and derived asset naming. |
| [Dependencies.cs](TeardownSceneModImporterWindow.Dependencies.cs) | XML/vox dependency discovery and conversion. `DiscoverDependencies`, `ConvertVoxDependencies`. |
| [AssetPaths.cs](TeardownSceneModImporterWindow.AssetPaths.cs) | MOD/built-in/texture references, built-in asset copying, output folders, path and filename helpers. |
| [SceneHierarchy.cs](TeardownSceneModImporterWindow.SceneHierarchy.cs) | XML element dispatch, groups/bodies/script containers, nested instances, prefab-root rebasing. Start at `BuildElement`. |
| [SceneObjects.cs](TeardownSceneModImporterWindow.SceneObjects.cs) | Instantiating vox, voxbox, voxscript, and voxagon objects; lights, spawn points, and locations. |
| [Transforms.cs](TeardownSceneModImporterWindow.Transforms.cs) | Teardown-to-Unity handedness, positions/rotations, pivot and origin offsets, placement scale. |
| [RuntimeSetup.cs](TeardownSceneModImporterWindow.RuntimeSetup.cs) | Runtime-kind inference, components, layers, rigidbodies, voxel proxies, and unyielding-area setup. |
| [Joints.cs](TeardownSceneModImporterWindow.Joints.cs) | Joint discovery, placeholders, attachment points, weak connections, and default joint data. |
| [VoxBox.cs](TeardownSceneModImporterWindow.VoxBox.cs) | Brush overrides, sampling/resizing/rotation, bake resolution, and derived voxbox assets. |
| [Holes.cs](TeardownSceneModImporterWindow.Holes.cs) | Deferred spatial subtraction for explicit hole brushes and palette masks, body scopes, and instance data variants. Start at `ApplySceneHoles`. |
| [PaletteHoles.cs](TeardownSceneModImporterWindow.PaletteHoles.cs) | Original palette slot 255 masks, IMAP/mirror handling, and removal of mask voxels from rendered models. |
| [ProceduralDefinitions.cs](TeardownSceneModImporterWindow.ProceduralDefinitions.cs) | Procedural script parameters and definitions for boxes, walls, frames, and polygons. |
| [ProceduralGeometry.cs](TeardownSceneModImporterWindow.ProceduralGeometry.cs) | Procedural voxel generation, polygon geometry, and saving/loading generated prefab/data assets. |
| [HeightmapAssets.cs](TeardownSceneModImporterWindow.HeightmapAssets.cs) | Ground-script parameters, texture loading, tile asset generation, paths, and heightmap-specific data types. |
| [HeightmapVoxels.cs](TeardownSceneModImporterWindow.HeightmapVoxels.cs) | Heightmap sampling, resolution/height scaling, voxel colors/materials, and tile placement. |
| [VoxelData.cs](TeardownSceneModImporterWindow.VoxelData.cs) | Binary serialization and surrogates, packed material/color/point fields, volume allocation, chunk/index utilities. |
| [VoxelBounds.cs](TeardownSceneModImporterWindow.VoxelBounds.cs) | Reading volume/occupied bounds and bottom-layer footprints used by placement and unyielding areas. |
| [Materials.cs](TeardownSceneModImporterWindow.Materials.cs) | Teardown material IDs, converted-data remapping, material-name inference, colors, and tinting. |
| [XmlParsing.cs](TeardownSceneModImporterWindow.XmlParsing.cs) | XML loading, attributes/tags, numbers/vectors/colors, and reading parameter defaults from script text. |

## Following an import

1. The window or an external caller invokes `ImportXmlScene` in `Import.cs`.
2. The importer prepares options, discovers dependencies, creates `ImportContext`,
   and converts source vox assets.
3. `BuildElement` in `SceneHierarchy.cs` walks XML and dispatches object builders
   in `SceneObjects.cs` or joint handling in `Joints.cs`.
4. Builders resolve source/generated assets through `ImportContext`, apply
   transforms, configure runtime components, and attach joints as needed.
5. `ApplySceneHoles` subtracts overlapping hole volumes after placement. Groups
   and voxel nesting share a carving body; explicit bodies and props start their
   own. A cutout can therefore reach sibling container layers while leaving a
   separate movable door intact. Source voxel assets and placement pivots are preserved.
6. `Import.cs` saves the scene prefab, updates the manifest when enabled, cleans
   up temporary scene objects, and returns the report.

For a misplaced object, start with `Transforms.cs` and `VoxelBounds.cs`. For a
missing object, start with `AssetPaths.cs`, `Dependencies.cs`, and `Context.cs`.
For wrong terrain colors, start with `HeightmapVoxels.cs`; for converted vox
material IDs, start with `Materials.cs` and the packing helpers in `VoxelData.cs`.

## Keeping the split maintainable

- Keep feature-specific constants and nested types beside their implementation.
- Keep shared helpers in the file that owns their behavior; avoid a generic
  `Utils.cs` or `Misc.cs`.
- Aim for files below about 600 lines. Split by responsibility when a feature
  grows, and update this index.
- Partial files share private members; they are organizational boundaries within
  one type. Keep new UI state in the original window file and per-import state in
  `ImportContext`.
- Preserve the original window script GUID, serialized field names, nested public
  type identities, and `ImportXmlScene` API when reorganizing code.
- Keep every part in `VoxModEditor`; do not introduce a separate assembly definition
  in this folder. Declare the `EditorWindow` base and assembly-level test access
  attribute only in the original window file.
